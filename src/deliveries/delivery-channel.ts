import type { Contact } from '../common/contact.js';

/** What the guest receives: by push to their device, by SMS or by email. */
export interface ConfirmationMessage {
  /** Same on every retry of one delivery; the ack goes to this delivery. */
  deliveryId: string;
  /**
   * The confirmation itself. Also the receiving inbox's de-duplication key:
   * the same confirmation is shown once per inbox, even across a contact
   * change and back (A, then B, then A again).
   */
  confirmationCode: string;
  reservationId: string;
  /** The guest's email. */
  guest: string;
  /** Where this message goes. */
  contact: Contact;
  /** 1 on the first try; lets the receiver (and logs) see retries. */
  attempt: number;
  /** Where the guest's acknowledgement goes, with `ackToken` in the body. */
  ackUrl: string;
  ackToken: string;
}

/**
 * How a confirmation reaches the guest. `send` resolves once the channel has
 * accepted the message and rejects otherwise. Acceptance is not receipt: the
 * delivery is only finished when the guest acknowledges it separately.
 *
 * The worker, retries and acks do not depend on the channel.
 */
export abstract class DeliveryChannel {
  abstract send(
    message: ConfirmationMessage,
    signal: AbortSignal,
  ): Promise<void>;
}
