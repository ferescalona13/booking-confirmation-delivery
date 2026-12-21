import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { setTimeout as sleep } from 'node:timers/promises';
import { isActive } from '../deliveries/delivery.entity.js';
import { DeliveryWorker } from '../deliveries/delivery.worker.js';
import { StateStore } from '../storage/state-store.js';

/** A storage read slower than this counts as down. */
export const STORAGE_TIMEOUT_MS = 1_000;
/** No completed poll for this long means the worker is stuck. */
export const WORKER_STALE_MS = 30_000;
/** A delivery pending longer than this makes the app degraded (still serving). */
export const PENDING_WARN_MS = 60 * 60_000;

@Injectable()
export class HealthIndicators {
  constructor(
    private readonly health: HealthIndicatorService,
    private readonly store: StateStore,
    private readonly worker: DeliveryWorker,
  ) {}

  /** Down if the store can't be read in time: no lookups, no bookings. */
  async storage() {
    const session = this.health.check('storage');
    const timeout = new AbortController();
    try {
      const bookings = await Promise.race([
        this.store.read((s) => Object.keys(s.bookings).length),
        sleep(STORAGE_TIMEOUT_MS, undefined, { signal: timeout.signal }).then(
          () => {
            throw new Error(`no response within ${STORAGE_TIMEOUT_MS} ms`);
          },
        ),
      ]);
      return session.up({ bookings });
    } catch (error) {
      return session.down({
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      timeout.abort(); // don't leave the timer running after a fast read
    }
  }

  /** Down if the delivery loop stopped completing polls: nothing would be delivered. */
  deliveryWorker() {
    const session = this.health.check('deliveryWorker');
    const { enabled, msSinceLastPoll } = this.worker.status();
    if (!enabled) return session.up({ enabled });
    const secondsSinceLastPoll = Math.round(msSinceLastPoll / 1000);
    return msSinceLastPoll > WORKER_STALE_MS
      ? session.down({
          enabled,
          secondsSinceLastPoll,
          message: `No completed poll for over ${WORKER_STALE_MS / 1000} s`,
        })
      : session.up({ enabled, secondsSinceLastPoll });
  }

  /**
   * Degraded, not down, if a delivery has been pending for over an hour: the
   * app works, but a guest is probably unreachable and someone should look.
   */
  async deliveries() {
    const session = this.health.check('deliveries');
    let pendingSince: number[];
    try {
      pendingSince = await this.store.read((s) =>
        Object.values(s.deliveries)
          .filter(isActive)
          .map((d) => Date.parse(d.createdAt)),
      );
    } catch {
      // An indicator must report, never throw: Terminus turns a thrown error
      // into a 500 instead of the 503 a load balancer understands.
      return session.down({ message: 'Storage unavailable' });
    }
    const oldestMs = pendingSince.length
      ? Date.now() - Math.min(...pendingSince)
      : 0;
    const data = {
      pending: pendingSince.length,
      oldestPendingSeconds: Math.round(oldestMs / 1000),
    };
    return oldestMs > PENDING_WARN_MS
      ? session.degraded({
          ...data,
          message: `A delivery has been pending for over ${PENDING_WARN_MS / 60_000} minutes`,
        })
      : session.up(data);
  }
}
