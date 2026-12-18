import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonFileStateStore } from '../src/storage/json-file-state-store.js';
import { Harness, seededRandom } from './support/harness.js';

const ANA = 'ana@example.com';

/**
 * The full delivery loop over real HTTP: API -> webhook -> simulated phone ->
 * ack -> API. Each test checks the two promises of the challenge: the
 * confirmation eventually gets through, and the guest sees it exactly once.
 */
describe('Delivery flow (e2e)', () => {
  let harness: Harness;

  afterEach(async () => {
    await harness?.close();
  });

  it('delivers and acknowledges on the first try when the phone is online', async () => {
    harness = await Harness.start();
    await harness.book('R123', ANA);
    const code = await harness.codeFor('R123');

    expect(await harness.deliverRound()).toBe(1);

    const device = await harness.device(ANA);
    expect(device.inbox).toEqual([
      expect.objectContaining({
        confirmationCode: code,
        reservationId: 'R123',
        timesReceived: 1,
      }),
    ]);
    expect((await harness.lookup(code)).delivery).toMatchObject({
      status: 'ACKNOWLEDGED',
      attempts: 1,
    });

    // Acknowledged deliveries are never sent again.
    expect(await harness.deliverRound()).toBe(0);
  });

  it('keeps retrying while the phone is offline, then delivers once it is back', async () => {
    harness = await Harness.start();
    await harness.setDevice(ANA, { online: false });
    await harness.book('R123', ANA);
    const code = await harness.codeFor('R123');

    for (let i = 0; i < 3; i++) await harness.deliverRound();

    expect((await harness.lookup(code)).delivery).toMatchObject({
      status: 'PENDING',
      attempts: 3,
    });
    expect((await harness.device(ANA)).inbox).toEqual([]);

    await harness.setDevice(ANA, { online: true });
    await harness.deliverRound();

    expect((await harness.lookup(code)).delivery).toMatchObject({
      status: 'ACKNOWLEDGED',
      attempts: 4,
    });
    expect((await harness.device(ANA)).inbox).toHaveLength(1);
  });

  it('re-sends when acks are lost, and the guest still sees it only once', async () => {
    harness = await Harness.start();
    await harness.setDevice(ANA, { ackLossRate: 1 });
    await harness.book('R123', ANA);
    const code = await harness.codeFor('R123');

    await harness.deliverRound();
    await harness.deliverRound();
    expect((await harness.lookup(code)).delivery.status).toBe('SENT');

    await harness.setDevice(ANA, { ackLossRate: 0 });
    await harness.deliverRound();

    expect((await harness.lookup(code)).delivery).toMatchObject({
      status: 'ACKNOWLEDGED',
      attempts: 3,
    });
    const device = await harness.device(ANA);
    expect(device.inbox).toHaveLength(1);
    expect(device.inbox[0].timesReceived).toBe(3);
    expect(device.stats).toMatchObject({ duplicatesIgnored: 2, acksSent: 1 });
  });

  it('delivers every confirmation exactly once to many guests on unreliable networks', async () => {
    harness = await Harness.start();
    harness.devices.random = seededRandom(42);
    harness.devices.defaults = {
      online: true,
      dropRate: 0.5,
      ackLossRate: 0.5,
    };

    const guests = Array.from(
      { length: 20 },
      (_, i) => `guest${i}@example.com`,
    );
    await Promise.all(guests.map((guest, i) => harness.book(`R${i}`, guest)));

    let rounds = 0;
    while ((await harness.deliverRound()) > 0) {
      if (++rounds > 50) throw new Error('deliveries did not converge');
    }

    for (const [i, guest] of guests.entries()) {
      const code = await harness.codeFor(`R${i}`);
      expect((await harness.lookup(code)).delivery.status).toBe('ACKNOWLEDGED');
      const device = await harness.device(guest);
      expect(device.inbox.map((e: any) => e.confirmationCode)).toEqual([code]);
    }
  });

  it('resumes pending deliveries after a server restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'restart-'));
    const fileStore = async () => {
      const store = new JsonFileStateStore(join(dir, 'state.json'));
      await store.init();
      return store;
    };
    try {
      harness = await Harness.start({ store: fileStore });
      await harness.setDevice(ANA, { online: false });
      await harness.book('R123', ANA);
      const code = await harness.codeFor('R123');
      await harness.deliverRound();
      await harness.close();

      // A new process: same data file, fresh memory, phone back online.
      harness = await Harness.start({ store: fileStore });
      expect((await harness.lookup(code)).delivery).toMatchObject({
        status: 'PENDING',
        attempts: 1,
      });

      // The new process's fake clock restarts at real time, behind the retry
      // time the first one stored; let the downtime pass.
      harness.clock.advance(10 * harness.config.maxDelayMs);
      await harness.deliverRound();

      expect((await harness.lookup(code)).delivery).toMatchObject({
        status: 'ACKNOWLEDGED',
        attempts: 2,
      });
    } finally {
      await harness.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('delivers on its own with the real background worker and real time', async () => {
    harness = await Harness.start({
      realClock: true,
      config: {
        workerEnabled: true,
        pollIntervalMs: 20,
        baseDelayMs: 200,
        maxDelayMs: 400,
        sendTimeoutMs: 80,
      },
    });
    await harness.setDevice(ANA, { online: false });
    await harness.book('R123', ANA);
    const code = await harness.codeFor('R123');

    await vi.waitFor(
      async () =>
        expect(
          (await harness.lookup(code)).delivery.attempts,
        ).toBeGreaterThanOrEqual(2),
      { timeout: 3_000, interval: 50 },
    );
    await harness.setDevice(ANA, { online: true });

    await vi.waitFor(
      async () =>
        expect((await harness.lookup(code)).delivery.status).toBe(
          'ACKNOWLEDGED',
        ),
      { timeout: 3_000, interval: 50 },
    );
    expect((await harness.device(ANA)).inbox).toHaveLength(1);
  });
});
