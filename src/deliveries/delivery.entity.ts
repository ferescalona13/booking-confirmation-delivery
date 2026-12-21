import { randomBytes } from 'node:crypto';
import type { Contact } from '../common/contact.js';

/**
 * PENDING: no attempt has reached the guest's inbox yet.
 * SENT: the channel accepted the message, but the guest has not acknowledged it yet.
 * ACKNOWLEDGED: the guest confirmed receipt; delivery is finished.
 * SUPERSEDED: the guest changed their contact before acknowledging. A new
 *   delivery to the new contact replaced this one; it is never sent again,
 *   and its ack is refused.
 *
 * Only PENDING and SENT are retried.
 */
export type DeliveryStatus = 'PENDING' | 'SENT' | 'ACKNOWLEDGED' | 'SUPERSEDED';

/**
 * One confirmation to deliver to one contact (outbox record). It keeps being
 * retried until the guest acknowledges it or changes their contact.
 */
export interface Delivery {
  /** Every retry carries it; the ack URL is built from it. */
  id: string;
  bookingCode: string;
  /** Where this delivery goes. Fixed for its lifetime: a new contact means a new delivery. */
  contact: Contact;
  status: DeliveryStatus;
  /**
   * Secret sent only inside the message. The ack must present it, so only an
   * inbox that actually received the confirmation can acknowledge it.
   */
  ackToken: string;
  attempts: number;
  /**
   * ISO-8601: when the worker may next attempt this delivery. Claiming a
   * delivery moves it forward, so it doubles as the lock and the retry timer.
   */
  nextAttemptAt: string;
  createdAt: string;
  lastAttemptAt?: string;
  lastError?: string;
  acknowledgedAt?: string;
  supersededAt?: string;
}

/** Still being delivered: retried by the worker, counted as pending by the health check. */
export function isActive(delivery: Delivery): boolean {
  return delivery.status === 'PENDING' || delivery.status === 'SENT';
}

export function newDelivery(
  id: string,
  bookingCode: string,
  contact: Contact,
  now: string,
): Delivery {
  return {
    id,
    bookingCode,
    contact,
    status: 'PENDING',
    ackToken: randomBytes(24).toString('base64url'),
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
  };
}
