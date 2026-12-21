import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfirmationMessage } from '../deliveries/delivery-channel.js';
import { GuestDeviceSimulator } from './guest-device.simulator.js';

const GUEST = 'ana@example.com';
const PHONE = '+34600111222';

function message(attempt = 1, deliveryId = 'd-1'): ConfirmationMessage {
  return {
    deliveryId,
    confirmationCode: 'a2b34',
    reservationId: 'R123',
    guest: GUEST,
    contact: { channel: 'push', address: GUEST },
    attempt,
    ackUrl: `http://api.test/deliveries/${deliveryId}/ack`,
    ackToken: 'secret',
  };
}

describe('GuestDeviceSimulator', () => {
  let simulator: GuestDeviceSimulator;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    simulator = new GuestDeviceSimulator();
    simulator.defaults = { online: true, dropRate: 0, ackLossRate: 0 };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Waits for background acks to finish. */
  const flushAcks = () => simulator.whenIdle();

  it('stores a new confirmation and acks it with the token', async () => {
    expect(simulator.receive('push', message())).toEqual({ duplicate: false });
    await flushAcks();

    const device = simulator.getDevice('push', GUEST)!;
    expect(device.inbox).toEqual([
      expect.objectContaining({
        deliveryId: 'd-1',
        confirmationCode: 'a2b34',
        timesReceived: 1,
      }),
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://api.test/deliveries/d-1/ack',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ ackToken: 'secret' }),
      }),
    );
    expect(device.stats).toMatchObject({ messagesReceived: 1, acksSent: 1 });
  });

  it('shows a re-sent confirmation once, but acks it again', async () => {
    simulator.receive('push', message(1));
    expect(simulator.receive('push', message(2))).toEqual({ duplicate: true });
    await flushAcks();

    const device = simulator.getDevice('push', GUEST)!;
    expect(device.inbox).toHaveLength(1);
    expect(device.inbox[0].timesReceived).toBe(2);
    expect(device.stats).toMatchObject({ duplicatesIgnored: 1, acksSent: 2 });
  });

  it('is unreachable while offline: 503, nothing stored, no ack', async () => {
    simulator.configure('push', GUEST, { online: false });

    expect(() => simulator.receive('push', message())).toThrow(
      ServiceUnavailableException,
    );
    await flushAcks();

    const device = simulator.getDevice('push', GUEST)!;
    expect(device.inbox).toEqual([]);
    expect(device.stats.messagesDropped).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops incoming messages at the configured rate', () => {
    simulator.configure('push', GUEST, { dropRate: 0.5 });

    simulator.random = () => 0.4; // below the rate: dropped
    expect(() => simulator.receive('push', message())).toThrow(
      ServiceUnavailableException,
    );

    simulator.random = () => 0.6; // above the rate: delivered
    expect(simulator.receive('push', message())).toEqual({ duplicate: false });
  });

  it('can lose the ack after receiving the message', async () => {
    simulator.configure('push', GUEST, { ackLossRate: 1 });

    simulator.receive('push', message());
    await flushAcks();

    const device = simulator.getDevice('push', GUEST)!;
    expect(device.inbox).toHaveLength(1);
    expect(device.stats).toMatchObject({ acksLost: 1, acksSent: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('counts an ack the server rejects as failed', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));

    simulator.receive('push', message());
    await flushAcks();

    expect(simulator.getDevice('push', GUEST)!.stats).toMatchObject({
      acksSent: 0,
      acksFailed: 1,
    });
  });

  it('lets a guest be configured before any message arrives', () => {
    const device = simulator.configure('push', GUEST, { online: false });

    expect(device.settings).toEqual({
      online: false,
      dropRate: 0,
      ackLossRate: 0,
    });
    expect(simulator.listDevices(['push'])).toHaveLength(1);
  });

  it('shows a confirmation once even when it arrives with a new delivery id', async () => {
    // The guest switched to SMS and back to push: a new delivery, the same code.
    simulator.receive('push', message(1, 'd-1'));
    expect(simulator.receive('push', message(1, 'd-2'))).toEqual({
      duplicate: true,
    });
    await flushAcks();

    const device = simulator.getDevice('push', GUEST)!;
    expect(device.inbox).toEqual([
      expect.objectContaining({ confirmationCode: 'a2b34', deliveryId: 'd-2' }),
    ]);
    // Each delivery is acked with its own URL.
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'http://api.test/deliveries/d-1/ack',
      'http://api.test/deliveries/d-2/ack',
    ]);
  });

  it("keeps the guest's device apart from SMS and email inboxes", async () => {
    simulator.receive('push', message());
    simulator.receive('sms', {
      ...message(),
      contact: { channel: 'sms', address: PHONE },
    });
    // Same address as the guest's device, but a mailbox: a separate inbox.
    simulator.receive('email', {
      ...message(),
      contact: { channel: 'email', address: GUEST },
    });
    await flushAcks();

    const listed = (channels: Parameters<typeof simulator.listDevices>[0]) =>
      simulator.listDevices(channels).map((d) => [d.channel, d.address]);
    expect(listed(['push'])).toEqual([['push', GUEST]]);
    expect(listed(['sms', 'email'])).toEqual([
      ['sms', PHONE],
      ['email', GUEST],
    ]);
    expect(simulator.getDevice('email', GUEST)!.inbox).toHaveLength(1);
    expect(simulator.getDevice('push', GUEST)!.inbox).toHaveLength(1);
  });

  it('rejects a message sent to the wrong endpoint', () => {
    expect(() => simulator.receive('email', message())).toThrow(
      BadRequestException,
    );
  });
});
