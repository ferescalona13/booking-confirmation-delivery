import {
  ConflictException,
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
import { type Delivery, isActive } from './delivery.entity.js';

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
          (d) => isActive(d) && Date.parse(d.nextAttemptAt) <= now.getTime(),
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
          // The delivery's own contact, not the booking's: a delivery never
          // changes where it goes.
          contact: delivery.contact,
          attempt: delivery.attempts,
          ackUrl: `${this.config.publicBaseUrl}/deliveries/${delivery.id}/ack`,
          ackToken: delivery.ackToken,
        };
      });
    });
  }

  /**
   * Records how a send went. Never touches a delivery that was acknowledged
   * or superseded meanwhile.
   */
  async recordSendOutcome(
    deliveryId: string,
    outcome: SendOutcome,
  ): Promise<void> {
    await this.store.update((draft) => {
      const delivery = draft.deliveries[deliveryId];
      // The guest may ack before the channel's response even reaches us, or
      // change their contact while this send was in flight.
      if (!delivery || !isActive(delivery)) return;
      if (outcome.ok) {
        delivery.status = 'SENT';
        delete delivery.lastError;
      } else {
        delivery.lastError = outcome.error;
      }
    });
  }

  /**
   * The guest confirms receipt. Idempotent: an ack for an already
   * acknowledged delivery (a retried ack, or an ack of a duplicate message)
   * succeeds without changing anything. An ack for a delivery to a contact
   * the guest has since replaced is refused: the confirmation now belongs to
   * the new contact, which keeps being retried until it acknowledges.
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
      if (delivery.status === 'SUPERSEDED') {
        throw new ConflictException(
          'This delivery was replaced: the guest changed their contact',
        );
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
