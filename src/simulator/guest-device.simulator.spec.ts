import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfirmationMessage } from '../deliveries/delivery-channel.js';
import { GuestDeviceSimulator } from './guest-device.simulator.js';

const GUEST = 'ana@example.com';

function message(attempt = 1): ConfirmationMessage {
  return {
    deliveryId: 'd-1',
    confirmationCode: 'a2b34',
    reservationId: 'R123',
    guest: GUEST,
    attempt,
    ackUrl: 'http://api.test/deliveries/d-1/ack',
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
  const flushAcks = () => simulator.onModuleDestroy();

  it('stores a new confirmation and acks it with the token', async () => {
    expect(simulator.receive(message())).toEqual({ duplicate: false });
    await flushAcks();

    const device = simulator.getDevice(GUEST)!;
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
    simulator.receive(message(1));
    expect(simulator.receive(message(2))).toEqual({ duplicate: true });
    await flushAcks();

    const device = simulator.getDevice(GUEST)!;
    expect(device.inbox).toHaveLength(1);
    expect(device.inbox[0].timesReceived).toBe(2);
    expect(device.stats).toMatchObject({ duplicatesIgnored: 1, acksSent: 2 });
  });

  it('is unreachable while offline: 503, nothing stored, no ack', async () => {
    simulator.configure(GUEST, { online: false });

    expect(() => simulator.receive(message())).toThrow(
      ServiceUnavailableException,
    );
    await flushAcks();

    const device = simulator.getDevice(GUEST)!;
    expect(device.inbox).toEqual([]);
    expect(device.stats.messagesDropped).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops incoming messages at the configured rate', () => {
    simulator.configure(GUEST, { dropRate: 0.5 });

    simulator.random = () => 0.4; // below the rate: dropped
    expect(() => simulator.receive(message())).toThrow(
      ServiceUnavailableException,
    );

    simulator.random = () => 0.6; // above the rate: delivered
    expect(simulator.receive(message())).toEqual({ duplicate: false });
  });

  it('can lose the ack after receiving the message', async () => {
    simulator.configure(GUEST, { ackLossRate: 1 });

    simulator.receive(message());
    await flushAcks();

    const device = simulator.getDevice(GUEST)!;
    expect(device.inbox).toHaveLength(1);
    expect(device.stats).toMatchObject({ acksLost: 1, acksSent: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('counts an ack the server rejects as failed', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));

    simulator.receive(message());
    await flushAcks();

    expect(simulator.getDevice(GUEST)!.stats).toMatchObject({
      acksSent: 0,
      acksFailed: 1,
    });
  });

  it('lets a guest be configured before any message arrives', () => {
    const device = simulator.configure(GUEST, { online: false });

    expect(device.settings).toEqual({
      online: false,
      dropRate: 0,
      ackLossRate: 0,
    });
    expect(simulator.listDevices()).toHaveLength(1);
  });
});
