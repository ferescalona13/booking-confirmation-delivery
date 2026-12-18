export interface Booking {
  /** 5-character alphanumeric confirmation code; the booking's primary key. */
  code: string;
  reservationId: string;
  /** Guest contact, e.g. an email address. */
  guest: string;
  /** ISO-8601 timestamp. */
  createdAt: string;
}
