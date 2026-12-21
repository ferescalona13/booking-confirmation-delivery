import type { Contact } from '../common/contact.js';

export interface Booking {
  /** 5-character alphanumeric confirmation code; the booking's primary key. */
  code: string;
  reservationId: string;
  /** The guest's email: who the booking is for, and their device for push. */
  guest: string;
  /** Where the guest receives the confirmation now. Push to `guest` by default. */
  contact: Contact;
  /**
   * The delivery that carries the confirmation to `contact`. Replaced when the
   * guest changes their contact; the old one is then SUPERSEDED.
   */
  deliveryId: string;
  /** ISO-8601 timestamp. */
  createdAt: string;
}
