export interface Booking {
  /** 5-character alphanumeric confirmation code; the booking's primary key. */
  code: string;
  reservationId: string;
  /** Guest contact (email address), normalized to lowercase. */
  guest: string;
  /** The delivery that carries this booking's confirmation to the guest. */
  deliveryId: string;
  /** ISO-8601 timestamp. */
  createdAt: string;
}
