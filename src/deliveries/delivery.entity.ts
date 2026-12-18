export type DeliveryStatus = 'PENDING' | 'ACKNOWLEDGED';

/**
 * One confirmation to deliver to a guest (outbox record). It stays PENDING,
 * and keeps being retried, until the guest's device acknowledges it.
 */
export interface Delivery {
  /** Stable message id: every retry carries it, so the device can de-duplicate. */
  id: string;
  bookingCode: string;
  status: DeliveryStatus;
  attempts: number;
  /** ISO-8601: when the worker may next attempt this delivery. */
  nextAttemptAt: string;
  createdAt: string;
  lastAttemptAt?: string;
  lastError?: string;
  acknowledgedAt?: string;
}
