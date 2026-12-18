import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import {
  type BookingWithDelivery,
  BookingsService,
} from './bookings.service.js';
import {
  ConfirmationCodeSchema,
  type CreateBookingInput,
  CreateBookingSchema,
} from './bookings.schemas.js';

@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  /**
   * 202 Accepted: the booking is stored, and its confirmation will reach the
   * guest out-of-band. The code is deliberately not in this response.
   */
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async create(
    @Body({ schema: CreateBookingSchema }) input: CreateBookingInput,
  ) {
    const { booking, delivery } = await this.bookings.create(input);
    return {
      reservationId: booking.reservationId,
      guest: booking.guest,
      createdAt: booking.createdAt,
      delivery: { status: delivery.status },
    };
  }
}

/**
 * GET /:code sits at the root and matches any single path segment, so this
 * controller must be registered after every other controller with a
 * single-segment GET route. BookingsModule is imported last in AppModule.
 */
@Controller()
export class ConfirmationLookupController {
  constructor(private readonly bookings: BookingsService) {}

  @Get(':code')
  async findByCode(
    @Param('code', { schema: ConfirmationCodeSchema }) code: string,
  ) {
    const found = await this.bookings.findByCode(code);
    if (!found) {
      throw new NotFoundException(`No booking for confirmation code ${code}`);
    }
    return toBookingDetails(found);
  }
}

function toBookingDetails({ booking, delivery }: BookingWithDelivery) {
  return {
    confirmationCode: booking.code,
    reservationId: booking.reservationId,
    guest: booking.guest,
    createdAt: booking.createdAt,
    delivery: {
      status: delivery.status,
      attempts: delivery.attempts,
      lastAttemptAt: delivery.lastAttemptAt ?? null,
      acknowledgedAt: delivery.acknowledgedAt ?? null,
    },
  };
}
