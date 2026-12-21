import { Harness, seededRandom } from './support/harness.js';

const GUEST = 'ana@example.com';
const PHONE = '+34600111222';
const WORK_EMAIL = 'ana.work@example.com';

/**
 * Change 1: bookings are delivered by push to the guest's device by default,
 * and the guest may switch to SMS or email (or back) before acknowledging.
 * The code must then go to the new contact only, and the guest must still
 * never receive the same confirmation twice.
 */
describe('Contact change (e2e)', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await Harness.start();
  });

  afterEach(async () => {
    await harness.close();
  });

  /** The guest's device for "push", else the SMS or email inbox at `to`. */
  function view(guest: string, to: string): Promise<any> {
    return to === 'push' ? harness.device(guest) : harness.inbox(to);
  }

  /** How many times a device or inbox has received anything (0 if never). */
  async function received(guest: string, to: string): Promise<number> {
    return (await view(guest, to)).stats?.messagesReceived ?? 0;
  }

  it('sends to the new contact only once the guest switches from push to SMS', async () => {
    await harness.setDevice(GUEST, { online: false });
    await harness.book('R123', GUEST);
    const code = await harness.codeFor('R123');
    await harness.deliverRound();
    await harness.deliverRound();

    expect((await harness.changeContact('R123', PHONE)).status).toBe(200);
    // The device comes back online: it must not get anything any more.
    await harness.setDevice(GUEST, { online: true });
    for (let i = 0; i < 3; i++) await harness.deliverRound();

    expect(await received(GUEST, 'push')).toBe(0);
    expect((await harness.inbox(PHONE)).inbox).toEqual([
      expect.objectContaining({ confirmationCode: code, timesReceived: 1 }),
    ]);
    expect(await harness.lookup(code)).toMatchObject({
      guest: GUEST,
      contact: { channel: 'sms', address: PHONE },
      delivery: { status: 'ACKNOWLEDGED', attempts: 1 },
    });
    expect(
      (await harness.deliveriesFor('R123')).map((d) => [
        d.contact.channel,
        d.status,
      ]),
    ).toEqual([
      ['push', 'SUPERSEDED'],
      ['sms', 'ACKNOWLEDGED'],
    ]);
  });

  it('stops re-sending to the device when it got the code but its ack was lost', async () => {
    await harness.setDevice(GUEST, { ackLossRate: 1 });
    await harness.book('R123', GUEST);
    await harness.deliverRound();
    expect(await received(GUEST, 'push')).toBe(1);

    await harness.changeContact('R123', WORK_EMAIL);
    for (let i = 0; i < 3; i++) await harness.deliverRound();

    // Without the change, every round would have re-sent to the device.
    expect(await received(GUEST, 'push')).toBe(1);
    expect((await harness.inbox(WORK_EMAIL)).inbox).toHaveLength(1);
    const code = await harness.codeFor('R123');
    expect((await harness.lookup(code)).delivery.status).toBe('ACKNOWLEDGED');
  });

  it('shows the confirmation once when the guest switches to SMS and back to push', async () => {
    await harness.setDevice(GUEST, { ackLossRate: 1 });
    await harness.setInbox(PHONE, { online: false });
    await harness.book('R123', GUEST);
    await harness.deliverRound(); // the device has it; its ack is lost

    await harness.changeContact('R123', PHONE);
    await harness.deliverRound(); // the phone is unreachable
    expect((await harness.changeContact('R123', 'push')).status).toBe(200);
    await harness.setDevice(GUEST, { ackLossRate: 0 });
    await harness.deliverRound();

    const device = await harness.device(GUEST);
    expect(device.inbox).toHaveLength(1);
    expect(device.inbox[0].timesReceived).toBe(2);
    expect(device.stats.duplicatesIgnored).toBe(1);
    expect(await received(GUEST, PHONE)).toBe(0);
    const code = await harness.codeFor('R123');
    expect(await harness.lookup(code)).toMatchObject({
      contact: { channel: 'push', address: GUEST },
      delivery: { status: 'ACKNOWLEDGED' },
    });
  });

  it("keeps the guest's device apart from a mailbox with the same address", async () => {
    await harness.setDevice(GUEST, { online: false });
    await harness.book('R123', GUEST);
    await harness.deliverRound();

    await harness.changeContact('R123', GUEST); // by email, to the same address
    await harness.deliverRound();

    expect(await received(GUEST, 'push')).toBe(0);
    expect((await harness.inbox(GUEST)).inbox).toHaveLength(1);
  });

  it('refuses a change once the guest has acknowledged, and ignores a repeated one', async () => {
    await harness.book('R123', GUEST);

    const same = await harness.changeContact('R123', 'push');
    expect(same.status).toBe(200);
    expect(await harness.deliveriesFor('R123')).toHaveLength(1);

    await harness.deliverRound();
    const late = await harness.changeContact('R123', PHONE);
    expect(late.status).toBe(409);
    expect(await harness.deliveriesFor('R123')).toHaveLength(1);
  });

  it('works between SMS and email too, when the booking starts on one of them', async () => {
    await harness.setInbox(WORK_EMAIL, { online: false });
    await harness.book('R123', GUEST, WORK_EMAIL);
    await harness.deliverRound();

    await harness.changeContact('R123', PHONE);
    await harness.deliverRound();

    expect(await received(GUEST, WORK_EMAIL)).toBe(0);
    expect(await received(GUEST, 'push')).toBe(0);
    expect((await harness.inbox(PHONE)).inbox).toHaveLength(1);
  });

  it('delivers once to each final contact when many guests change contact on unreliable networks', async () => {
    harness.devices.random = seededRandom(7);
    harness.devices.defaults = {
      online: true,
      dropRate: 0.5,
      ackLossRate: 0.5,
    };
    const guests = Array.from({ length: 20 }, (_, i) => ({
      reservation: `R${i}`,
      guest: `guest${i}@example.com`,
      // Half the guests ask to move off push after the first round: to SMS
      // or to email.
      wants: [
        null,
        `+3460000${String(i).padStart(4, '0')}`,
        null,
        `mail${i}@example.com`,
      ][i % 4],
      final: 'push',
    }));
    for (const g of guests) await harness.book(g.reservation, g.guest);

    await harness.deliverRound();
    const receivedAtChange = new Map<string, number>();
    let changed = 0;
    for (const g of guests.filter((g) => g.wants)) {
      receivedAtChange.set(g.guest, await received(g.guest, 'push'));
      const response = await harness.changeContact(g.reservation, g.wants!);
      // 409: this guest already acknowledged on the device, so push stays final.
      expect([200, 409]).toContain(response.status);
      if (response.status === 200) {
        g.final = g.wants!;
        changed++;
      }
    }
    expect(changed).toBeGreaterThan(0);

    let rounds = 0;
    while ((await harness.deliverRound()) > 0) {
      if (++rounds > 50) throw new Error('deliveries did not converge');
    }

    for (const g of guests) {
      const code = await harness.codeFor(g.reservation);
      expect((await harness.lookup(code)).delivery.status).toBe('ACKNOWLEDGED');
      const inbox = (await view(g.guest, g.final)).inbox;
      expect(inbox.map((e: any) => e.confirmationCode)).toEqual([code]);
      if (g.final !== 'push') {
        // Not one more message to the device after the change.
        expect(await received(g.guest, 'push')).toBe(
          receivedAtChange.get(g.guest),
        );
      }
    }
  });
});
