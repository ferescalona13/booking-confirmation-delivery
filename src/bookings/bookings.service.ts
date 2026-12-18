import {
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Delivery } from '../deliveries/delivery.entity.js';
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
  ) {}

  /**
   * Creates the booking and its pending delivery in one atomic update, so a
   * booking can never exist without a delivery that will carry its code.
   *
   * Idempotent per reservationId: repeating the request (a client retry, a
   * double click) returns the existing booking instead of a second code, so
   * the guest never gets two confirmations for one reservation.
   */
  async create(input: CreateBookingInput): Promise<BookingWithDelivery> {
    return this.store.update((draft) => {
      const existing = findByReservationId(draft, input.reservationId);
      if (existing) {
        if (existing.guest !== input.guest) {
          throw new ConflictException(
            `Reservation ${input.reservationId} is already booked for another guest`,
          );
        }
        return {
          booking: existing,
          delivery: draft.deliveries[existing.deliveryId],
        };
      }

      const now = new Date().toISOString();
      const booking: Booking = {
        code: this.reserveUniqueCode(draft),
        reservationId: input.reservationId,
        guest: input.guest,
        deliveryId: randomUUID(),
        createdAt: now,
      };
      const delivery: Delivery = {
        id: booking.deliveryId,
        bookingCode: booking.code,
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: now,
        createdAt: now,
      };
      draft.bookings[booking.code] = booking;
      draft.deliveries[delivery.id] = delivery;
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
