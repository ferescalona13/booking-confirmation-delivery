import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Clock } from '../common/clock.js';
import {
  type NewContact,
  PUSH,
  resolveContact,
  sameContact,
} from '../common/contact.js';
import { type Delivery, newDelivery } from '../deliveries/delivery.entity.js';
import { type DataState, StateStore } from '../storage/state-store.js';
import type { Booking } from './booking.entity.js';
import type { CreateBookingInput } from './bookings.schemas.js';
import { ConfirmationCodeGenerator } from './confirmation-code.generator.js';

/** Collisions are ~1 in 60M per existing booking; 10 misses in a row means something is wrong. */
const MAX_CODE_ATTEMPTS = 10;

export interface BookingWithDelivery {
  booking: Booking;
  delivery: Delivery;
}

@Injectable()
export class BookingsService {
  constructor(
    private readonly store: StateStore,
    private readonly codes: ConfirmationCodeGenerator,
    private readonly clock: Clock,
  ) {}

  /**
   * Creates the booking and its pending delivery in one atomic update, so a
   * booking can never exist without a delivery that will carry its code.
   *
   * Idempotent per reservationId: repeating the request (a client retry, a
   * double click) returns the existing booking instead of a second code, so
   * the guest never gets two confirmations for one reservation. A different
   * guest is a conflict. So is a different contact, when one is given:
   * changing it is an explicit request (changeContact).
   *
   * Without a contact, the code goes to the guest's device by push.
   */
  async create(input: CreateBookingInput): Promise<BookingWithDelivery> {
    const contact = resolveContact(input.contact ?? PUSH, input.guest);
    return this.store.update((draft) => {
      const existing = findByReservationId(draft, input.reservationId);
      if (existing) {
        if (existing.guest !== input.guest) {
          throw new ConflictException(
            `Reservation ${input.reservationId} is already booked for another guest`,
          );
        }
        if (input.contact && !sameContact(existing.contact, contact)) {
          throw new ConflictException(
            `Reservation ${input.reservationId} is already booked with a different contact; ` +
              `change it with PUT /bookings/${input.reservationId}/contact`,
          );
        }
        return {
          booking: existing,
          delivery: draft.deliveries[existing.deliveryId],
        };
      }

      const now = this.clock.now().toISOString();
      const code = this.reserveUniqueCode(draft);
      const delivery = newDelivery(randomUUID(), code, contact, now);
      const booking: Booking = {
        code,
        reservationId: input.reservationId,
        guest: input.guest,
        contact,
        deliveryId: delivery.id,
        createdAt: now,
      };
      draft.bookings[booking.code] = booking;
      draft.deliveries[delivery.id] = delivery;
      return { booking, delivery };
    });
  }

  /**
   * Sends the confirmation to a new contact instead of the current one. In one
   * atomic update, the current delivery is SUPERSEDED (never claimed again, its
   * ack refused) and a new delivery to the new contact starts, so from this
   * point on only the new contact is sent anything.
   *
   * Push goes back to the guest's own device. Idempotent: the same contact
   * again changes nothing. Once the guest has acknowledged, they have the
   * code, so a change is a conflict.
   */
  async changeContact(
    reservationId: string,
    newContact: NewContact,
  ): Promise<BookingWithDelivery> {
    const now = this.clock.now().toISOString();
    return this.store.update((draft) => {
      const booking = findByReservationId(draft, reservationId);
      if (!booking) {
        throw new NotFoundException(
          `No booking for reservation ${reservationId}`,
        );
      }
      const contact = resolveContact(newContact, booking.guest);
      const current = draft.deliveries[booking.deliveryId];
      if (sameContact(booking.contact, contact)) {
        return { booking, delivery: current };
      }
      if (current.status === 'ACKNOWLEDGED') {
        throw new ConflictException(
          `Reservation ${reservationId} is already confirmed: the guest acknowledged the code`,
        );
      }

      current.status = 'SUPERSEDED';
      current.supersededAt = now;
      const delivery = newDelivery(randomUUID(), booking.code, contact, now);
      draft.deliveries[delivery.id] = delivery;
      booking.contact = contact;
      booking.deliveryId = delivery.id;
      return { booking, delivery };
    });
  }

  async findByCode(code: string): Promise<BookingWithDelivery | undefined> {
    return this.store.read((state) => {
      const booking = state.bookings[code];
      if (!booking) return undefined;
      return { booking, delivery: state.deliveries[booking.deliveryId] };
    });
  }

  /** Runs inside the store's serialized update, so check-and-claim is atomic. */
  private reserveUniqueCode(draft: DataState): string {
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
      const code = this.codes.generate();
      if (!draft.bookings[code]) return code;
    }
    throw new ServiceUnavailableException(
      'Could not generate a unique confirmation code, try again',
    );
  }
}

/**
 * Linear scan: fine at challenge scale. With a real database this would be a
 * unique index on reservationId.
 */
function findByReservationId(
  state: DataState,
  reservationId: string,
): Booking | undefined {
  return Object.values(state.bookings).find(
    (booking) => booking.reservationId === reservationId,
  );
}
