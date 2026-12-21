import { HealthIndicatorService } from '@nestjs/terminus';
import type { DeliveryStatus } from '../deliveries/delivery.entity.js';
import type { DeliveryWorker } from '../deliveries/delivery.worker.js';
import { InMemoryStateStore } from '../storage/in-memory-state-store.js';
import type { StateStore } from '../storage/state-store.js';
import {
  HealthIndicators,
  PENDING_WARN_MS,
  WORKER_STALE_MS,
} from './health.indicators.js';

function worker(enabled: boolean, msSinceLastPoll: number): DeliveryWorker {
  return { status: () => ({ enabled, msSinceLastPoll }) } as DeliveryWorker;
}

function delivery(id: string, status: DeliveryStatus, ageMs: number) {
  return {
    id,
    bookingCode: id,
    contact: { channel: 'sms' as const, address: '+34600111222' },
    status,
    ackToken: 't',
    attempts: 1,
    nextAttemptAt: new Date().toISOString(),
    createdAt: new Date(Date.now() - ageMs).toISOString(),
  };
}

describe('HealthIndicators', () => {
  let store: InMemoryStateStore;

  beforeEach(async () => {
    store = new InMemoryStateStore();
    await store.init();
  });

  const indicators = (
    w = worker(true, 500),
    s: StateStore = store,
  ): HealthIndicators =>
    new HealthIndicators(new HealthIndicatorService(), s, w);

  describe('storage', () => {
    it('is up when the store answers', async () => {
      expect(await indicators().storage()).toEqual({
        storage: { status: 'up', bookings: 0 },
      });
    });

    it('is down when reading fails', async () => {
      const failing = {
        read: () => Promise.reject(new Error('disk unreadable')),
      } as unknown as StateStore;

      expect(await indicators(undefined, failing).storage()).toEqual({
        storage: { status: 'down', message: 'disk unreadable' },
      });
    });

    it('is down when reading takes too long', async () => {
      const hanging = {
        read: () => new Promise(() => {}),
      } as unknown as StateStore;

      expect(await indicators(undefined, hanging).storage()).toEqual({
        storage: { status: 'down', message: 'no response within 1000 ms' },
      });
    });
  });

  describe('deliveryWorker', () => {
    it('is up while polls keep completing', () => {
      expect(indicators(worker(true, 1_200)).deliveryWorker()).toEqual({
        deliveryWorker: {
          status: 'up',
          enabled: true,
          secondsSinceLastPoll: 1,
        },
      });
    });

    it('is down when no poll completed for too long (stuck loop)', () => {
      const result = indicators(
        worker(true, WORKER_STALE_MS + 1_000),
      ).deliveryWorker();
      expect(result.deliveryWorker).toMatchObject({
        status: 'down',
        secondsSinceLastPoll: 31,
      });
    });

    it('is up when the worker is disabled on purpose', () => {
      expect(indicators(worker(false, 999_999)).deliveryWorker()).toEqual({
        deliveryWorker: { status: 'up', enabled: false },
      });
    });
  });

  describe('deliveries', () => {
    it('reports pending deliveries and the oldest one', async () => {
      await store.update((s) => {
        s.deliveries.a = delivery('a', 'SENT', 90_000);
        s.deliveries.b = delivery('b', 'PENDING', 10_000);
        s.deliveries.c = delivery('c', 'ACKNOWLEDGED', 5 * PENDING_WARN_MS);
        // Replaced by a delivery to the guest's new contact: not pending.
        s.deliveries.d = delivery('d', 'SUPERSEDED', 5 * PENDING_WARN_MS);
      });

      expect(await indicators().deliveries()).toEqual({
        deliveries: { status: 'up', pending: 2, oldestPendingSeconds: 90 },
      });
    });

    it('is degraded (not down) when a delivery has been pending too long', async () => {
      await store.update((s) => {
        s.deliveries.a = delivery('a', 'PENDING', PENDING_WARN_MS + 60_000);
      });

      expect((await indicators().deliveries()).deliveries).toMatchObject({
        status: 'degraded',
        pending: 1,
      });
    });
  });
});
