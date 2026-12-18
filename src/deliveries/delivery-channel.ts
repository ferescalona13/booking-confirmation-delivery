/** What the guest's device receives. */
export interface ConfirmationMessage {
  /** Same on every retry: the device's de-duplication key. */
  deliveryId: string;
  confirmationCode: string;
  reservationId: string;
  guest: string;
  /** 1 on the first try; lets the device (and logs) see retries. */
  attempt: number;
  /** Where the device sends its acknowledgement, with `ackToken` in the body. */
  ackUrl: string;
  ackToken: string;
}

/**
 * How a confirmation reaches the guest. `send` resolves once the channel has
 * accepted the message and rejects otherwise. Acceptance is not receipt: the
 * delivery is only finished when the device acknowledges it separately.
 *
 * The worker, retries and acks do not depend on the channel, so email or push
 * would be another implementation of this class.
 */
export abstract class DeliveryChannel {
  abstract send(
    message: ConfirmationMessage,
    signal: AbortSignal,
  ): Promise<void>;
}
