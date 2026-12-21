import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { BookingsService } from '../bookings/bookings.service.js';
import { ConfirmationCodeGenerator } from '../bookings/confirmation-code.generator.js';
import { InMemoryStateStore } from '../storage/in-memory-state-store.js';
import type { Clock } from '../common/clock.js';
import type { Contact } from '../common/contact.js';
import { DeliveriesService } from './deliveries.service.js';
import { loadDeliveryConfig } from './delivery.config.js';
import type {
  ConfirmationMessage,
  DeliveryChannel,
} from './delivery-channel.js';
import type { Delivery } from './delivery.entity.js';
import { DeliveryWorker } from './delivery.worker.js';

class FakeClock implements Clock {
  private time = Date.now();
  now(): Date {
    return new Date(this.time);
  }
  advance(ms: number): void {
    this.time += ms;
  }
}

type Behaviour = (
  message: ConfirmationMessage,
  signal: AbortSignal,
) => Promise<void>;

/** Records every message; `behaviour` decides how the "device" responds. */
class FakeChannel implements DeliveryChannel {
  readonly received: ConfirmationMessage[] = [];
  behaviour: Behaviour = async () => {};
  async send(message: ConfirmationMessage, signal: AbortSignal): Promise<void> {
    this.received.push(message);
    await this.behaviour(message, signal);
  }
}

const PUSH: Contact = { channel: 'push', address: 'ana@example.com' };
const EMAIL: Contact = { channel: 'email', address: 'ana@example.com' };

// Retry delays fall in [base/2, max]: 2s..60s.
const SHORTEST_RETRY_MS = 2_000;
const LONGEST_RETRY_MS = 60_000;

describe('Delivery worker', () => {
  let store: InMemoryStateStore;
  let clock: FakeClock;
  let channel: FakeChannel;
  let deliveries: DeliveriesService;
  let worker: DeliveryWorker;
  let bookings: BookingsService;

  beforeEach(async () => {
    store = new InMemoryStateStore();
    await store.init();
    clock = new FakeClock();
    channel = new FakeChannel();
    const config = loadDeliveryConfig(
      {
        workerEnabled: false,
        baseDelayMs: 4_000,
        maxDelayMs: LONGEST_RETRY_MS,
        sendTimeoutMs: 50,
        publicBaseUrl: 'http://api.test',
      },
      {},
    );
    deliveries = new DeliveriesService(store, clock, config);
    worker = new DeliveryWorker(deliveries, channel, config);
    bookings = new BookingsService(
      store,
      new ConfirmationCodeGenerator(),
      clock,
    );
  });

  async function book(reservationId = 'R123') {
    return bookings.create({ reservationId, guest: 'ana@example.com' });
  }

  async function deliveryOf(id: string): Promise<Delivery> {
    return store.read((s) => s.deliveries[id]);
  }

  it('sends a new booking to the guest and marks it SENT, awaiting ack', async () => {
    const { booking, delivery } = await book();

    expect(await worker.runOnce()).toBe(1);

    expect(channel.received).toEqual([
      {
        deliveryId: delivery.id,
        confirmationCode: booking.code,
        reservationId: 'R123',
        guest: 'ana@example.com',
        contact: PUSH,
        attempt: 1,
        ackUrl: `http://api.test/deliveries/${delivery.id}/ack`,
        ackToken: delivery.ackToken,
      },
    ]);
    expect(await deliveryOf(delivery.id)).toMatchObject({
      status: 'SENT',
      attempts: 1,
    });
  });

  it('waits for the retry time, then re-sends the same message id', async () => {
    const { delivery } = await book();
    await worker.runOnce();

    clock.advance(SHORTEST_RETRY_MS - 1);
    expect(await worker.runOnce()).toBe(0);

    clock.advance(LONGEST_RETRY_MS);
    expect(await worker.runOnce()).toBe(1);

    expect(channel.received.map((m) => [m.deliveryId, m.attempt])).toEqual([
      [delivery.id, 1],
      [delivery.id, 2],
    ]);
  });

  it('records a failed send and retries it until it gets through', async () => {
    const { delivery } = await book();
    channel.behaviour = () => Promise.reject(new Error('device offline'));

    await worker.runOnce();
    expect(await deliveryOf(delivery.id)).toMatchObject({
      status: 'PENDING',
      attempts: 1,
      lastError: 'device offline',
    });

    channel.behaviour = async () => {};
    clock.advance(LONGEST_RETRY_MS);
    await worker.runOnce();

    const after = await deliveryOf(delivery.id);
    expect(after).toMatchObject({ status: 'SENT', attempts: 2 });
    expect(after.lastError).toBeUndefined();
  });

  it('treats a send that exceeds the timeout as failed', async () => {
    const { delivery } = await book();
    channel.behaviour = (_message, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      );

    await worker.runOnce();

    expect((await deliveryOf(delivery.id)).lastError).toMatch(/timeout/i);
  });

  it('stops retrying once the device acknowledges', async () => {
    const { delivery } = await book();
    await worker.runOnce();

    await deliveries.acknowledge(delivery.id, delivery.ackToken);
    clock.advance(LONGEST_RETRY_MS * 10);

    expect(await worker.runOnce()).toBe(0);
    expect(channel.received).toHaveLength(1);
    expect(await deliveryOf(delivery.id)).toMatchObject({
      status: 'ACKNOWLEDGED',
      acknowledgedAt: expect.any(String),
    });
  });

  it('keeps ACKNOWLEDGED when the ack arrives before the send completes', async () => {
    const { delivery } = await book();
    channel.behaviour = (message) =>
      deliveries
        .acknowledge(message.deliveryId, message.ackToken)
        .then(() => {});

    await worker.runOnce();

    expect((await deliveryOf(delivery.id)).status).toBe('ACKNOWLEDGED');
  });

  it('never sends the same delivery twice when polls run concurrently', async () => {
    await book('R1');
    await book('R2');

    const counts = await Promise.all([
      worker.runOnce(),
      worker.runOnce(),
      worker.runOnce(),
    ]);

    expect(counts.reduce((a, b) => a + b)).toBe(2);
    expect(new Set(channel.received.map((m) => m.deliveryId)).size).toBe(2);
  });

  describe('when the guest changes their contact before acknowledging', () => {
    it('stops sending to the old contact and sends to the new one', async () => {
      const { delivery: old } = await book();
      await worker.runOnce(); // reached the old phone, ack still pending

      const { delivery: replacement } = await bookings.changeContact(
        'R123',
        EMAIL,
      );
      clock.advance(LONGEST_RETRY_MS * 10);
      expect(await worker.runOnce()).toBe(1);
      clock.advance(LONGEST_RETRY_MS * 10);
      await worker.runOnce();

      expect(channel.received.map((m) => [m.deliveryId, m.contact])).toEqual([
        [old.id, PUSH],
        [replacement.id, EMAIL],
        [replacement.id, EMAIL],
      ]);
      expect((await deliveryOf(old.id)).status).toBe('SUPERSEDED');
    });

    it('ignores the outcome of a send to the old contact that was already in flight', async () => {
      const { delivery: old } = await book();
      // The contact changes while the send to the old device is in progress.
      channel.behaviour = async () => {
        await bookings.changeContact('R123', EMAIL);
      };

      await worker.runOnce();

      expect(await deliveryOf(old.id)).toMatchObject({
        status: 'SUPERSEDED',
        attempts: 1,
      });
    });

    it('refuses a late ack from the old contact, and keeps delivering to the new one', async () => {
      const { delivery: old } = await book();
      await worker.runOnce();
      const { delivery: replacement } = await bookings.changeContact(
        'R123',
        EMAIL,
      );

      await expect(
        deliveries.acknowledge(old.id, old.ackToken),
      ).rejects.toBeInstanceOf(ConflictException);

      clock.advance(LONGEST_RETRY_MS);
      await worker.runOnce();
      expect((await deliveryOf(replacement.id)).status).toBe('SENT');
      await deliveries.acknowledge(replacement.id, replacement.ackToken);
      expect((await deliveryOf(replacement.id)).status).toBe('ACKNOWLEDGED');
    });
  });

  describe('acknowledge', () => {
    it('is idempotent', async () => {
      const { delivery } = await book();
      const first = await deliveries.acknowledge(
        delivery.id,
        delivery.ackToken,
      );
      clock.advance(1_000);
      const second = await deliveries.acknowledge(
        delivery.id,
        delivery.ackToken,
      );

      expect(second.acknowledgedAt).toBe(first.acknowledgedAt);
    });

    it('rejects a wrong token without acknowledging', async () => {
      const { delivery } = await book();

      await expect(
        deliveries.acknowledge(delivery.id, 'not-the-token'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect((await deliveryOf(delivery.id)).status).toBe('PENDING');
    });

    it('rejects an unknown delivery', async () => {
      await expect(
        deliveries.acknowledge('00000000-0000-4000-8000-000000000000', 'x'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
