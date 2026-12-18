import { randomBytes } from 'node:crypto';

/**
 * PENDING: no attempt has reached the guest's device yet.
 * SENT: the device accepted the message, but has not acknowledged it yet.
 * ACKNOWLEDGED: the device confirmed receipt; delivery is finished.
 *
 * PENDING and SENT are both retried until ACKNOWLEDGED.
 */
export type DeliveryStatus = 'PENDING' | 'SENT' | 'ACKNOWLEDGED';

/**
 * One confirmation to deliver to a guest (outbox record). It keeps being
 * retried until the guest's device acknowledges it.
 */
export interface Delivery {
  /** Stable message id: every retry carries it, so the device can de-duplicate. */
  id: string;
  bookingCode: string;
  status: DeliveryStatus;
  /**
   * Secret sent only inside the message. The ack must present it, so only a
   * device that actually received the confirmation can acknowledge it.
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
}

export function newDelivery(
  id: string,
  bookingCode: string,
  now: string,
): Delivery {
  return {
    id,
    bookingCode,
    status: 'PENDING',
    ackToken: randomBytes(24).toString('base64url'),
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
  };
}
