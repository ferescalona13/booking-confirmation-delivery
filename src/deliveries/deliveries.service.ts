import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { StateStore } from '../storage/state-store.js';
import { retryDelayMs } from './backoff.js';
import { Clock } from '../common/clock.js';
import { DELIVERY_CONFIG, type DeliveryConfig } from './delivery.config.js';
import type { ConfirmationMessage } from './delivery-channel.js';
import type { Delivery } from './delivery.entity.js';

export type SendOutcome = { ok: true } | { ok: false; error: string };

/** The state transitions of a delivery. Every method is one atomic store update. */
@Injectable()
export class DeliveriesService {
  constructor(
    private readonly store: StateStore,
    private readonly clock: Clock,
    @Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig,
  ) {}

  /**
   * Claims up to `limit` due deliveries and returns the messages to send.
   *
   * Claiming counts the attempt and moves nextAttemptAt to the next retry
   * time, in the same update. That single field is the lock (nobody else
   * claims it until then), the retry timer (no ack by then means try again)
   * and crash recovery (if the process dies mid-send, it is retried later).
   */
  async claimDue(limit: number): Promise<ConfirmationMessage[]> {
    const now = this.clock.now();
    return this.store.update((draft) => {
      const due = Object.values(draft.deliveries)
        .filter(
          (d) =>
            d.status !== 'ACKNOWLEDGED' &&
            Date.parse(d.nextAttemptAt) <= now.getTime(),
        )
        .sort(
          (a, b) => Date.parse(a.nextAttemptAt) - Date.parse(b.nextAttemptAt),
        )
        .slice(0, limit);

      return due.map((delivery) => {
        delivery.attempts += 1;
        delivery.lastAttemptAt = now.toISOString();
        delivery.nextAttemptAt = new Date(
          now.getTime() + retryDelayMs(delivery.attempts, this.config),
        ).toISOString();

        const booking = draft.bookings[delivery.bookingCode];
        return {
          deliveryId: delivery.id,
          confirmationCode: booking.code,
          reservationId: booking.reservationId,
          guest: booking.guest,
          attempt: delivery.attempts,
          ackUrl: `${this.config.publicBaseUrl}/deliveries/${delivery.id}/ack`,
          ackToken: delivery.ackToken,
        };
      });
    });
  }

  /** Records how a send went. Never downgrades a delivery that was acked meanwhile. */
  async recordSendOutcome(
    deliveryId: string,
    outcome: SendOutcome,
  ): Promise<void> {
    await this.store.update((draft) => {
      const delivery = draft.deliveries[deliveryId];
      // The device may ack before its webhook response even reaches us.
      if (!delivery || delivery.status === 'ACKNOWLEDGED') return;
      if (outcome.ok) {
        delivery.status = 'SENT';
        delete delivery.lastError;
      } else {
        delivery.lastError = outcome.error;
      }
    });
  }

  /**
   * The device confirms receipt. Idempotent: an ack for an already
   * acknowledged delivery (a retried ack, or an ack of a duplicate message)
   * succeeds without changing anything.
   */
  async acknowledge(deliveryId: string, ackToken: string): Promise<Delivery> {
    const now = this.clock.now().toISOString();
    return this.store.update((draft) => {
      const delivery = draft.deliveries[deliveryId];
      if (!delivery)
        throw new NotFoundException(`Unknown delivery ${deliveryId}`);
      if (!tokensMatch(delivery.ackToken, ackToken)) {
        throw new ForbiddenException('Invalid ack token');
      }
      if (delivery.status !== 'ACKNOWLEDGED') {
        delivery.status = 'ACKNOWLEDGED';
        delivery.acknowledgedAt = now;
        delete delivery.lastError;
      }
      return delivery;
    });
  }
}

/** Constant-time comparison, so response timing does not leak the token. */
function tokensMatch(expected: string, received: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}
