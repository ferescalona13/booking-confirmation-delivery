import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { type NewContact, NewContactSchema } from '../common/contact.js';
import {
  type BookingWithDelivery,
  BookingsService,
} from './bookings.service.js';
import {
  ConfirmationCodeSchema,
  type CreateBookingInput,
  CreateBookingSchema,
  ReservationIdParamSchema,
} from './bookings.schemas.js';

const DeliveryStatusSchema = {
  type: 'string',
  enum: ['PENDING', 'SENT', 'ACKNOWLEDGED'],
};

const ContactResponseSchema = {
  type: 'object',
  properties: {
    channel: { type: 'string', enum: ['push', 'sms', 'email'] },
    address: {
      type: 'string',
      description: "Push: the guest's email (their device)",
      example: 'ana@example.com',
    },
  },
};

/** What POST /bookings and PUT .../contact return. Never the code. */
const BookingSummarySchema = {
  type: 'object',
  properties: {
    reservationId: { type: 'string', example: 'R1234' },
    guest: { type: 'string', example: 'ana@example.com' },
    contact: ContactResponseSchema,
    createdAt: { type: 'string', format: 'date-time' },
    delivery: {
      type: 'object',
      properties: { status: DeliveryStatusSchema },
    },
  },
};

@ApiTags('bookings')
@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  /**
   * 202 Accepted: the booking is stored, and its confirmation will reach the
   * guest out-of-band. The code is deliberately not in this response.
   */
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Create a booking',
    description:
      'Stores the booking with a new 5-character confirmation code and ' +
      "queues its delivery: by push to the guest's device, or by SMS or " +
      'email when a contact is given. The code is not returned here: it ' +
      'reaches the guest only through that channel. ' +
      'Idempotent per reservationId: repeating the same request returns the ' +
      'same booking and does not send a second confirmation.',
  })
  @ApiAcceptedResponse({
    description: 'Booking stored; confirmation queued for delivery',
    schema: BookingSummarySchema,
  })
  @ApiBadRequestResponse({ description: 'Invalid body' })
  @ApiConflictResponse({
    description:
      'reservationId already booked for another guest, or with a different contact (use PUT /bookings/{reservationId}/contact)',
  })
  @ApiServiceUnavailableResponse({
    description: 'Could not generate a unique confirmation code',
  })
  async create(
    @Body({ schema: CreateBookingSchema }) input: CreateBookingInput,
  ) {
    return toBookingSummary(await this.bookings.create(input));
  }

  @Put(':reservationId/contact')
  @ApiOperation({
    summary: "Change the guest's contact",
    description:
      'Sends the confirmation to the new contact only: SMS, email, or push ' +
      "back to the guest's device. Retries to the old " +
      'contact stop at once and its acknowledgement is refused; a new ' +
      'delivery to the new contact starts. The same contact again changes ' +
      'nothing. Not allowed once the guest has acknowledged the code.',
  })
  @ApiOkResponse({
    description: 'Contact changed (or unchanged); delivery to it queued',
    schema: BookingSummarySchema,
  })
  @ApiBadRequestResponse({ description: 'Invalid contact' })
  @ApiNotFoundResponse({ description: 'No booking for this reservation' })
  @ApiConflictResponse({
    description: 'The guest already acknowledged the code',
  })
  async changeContact(
    @Param('reservationId', { schema: ReservationIdParamSchema })
    reservationId: string,
    @Body({ schema: NewContactSchema }) contact: NewContact,
  ) {
    return toBookingSummary(
      await this.bookings.changeContact(reservationId, contact),
    );
  }
}

/**
 * GET /:code sits at the root and matches any single path segment, so this
 * controller must be registered after every other controller with a
 * single-segment GET route. BookingsModule is imported last in AppModule.
 */
@ApiTags('bookings')
@Controller()
// Rate-limited per client IP (see lookup-rate-limit.ts). Only this route: the
// guard runs before validation, so malformed and unknown codes count too.
@UseGuards(ThrottlerGuard)
export class ConfirmationLookupController {
  constructor(private readonly bookings: BookingsService) {}

  @Get(':code')
  @ApiOperation({
    summary: 'Look up a booking by confirmation code',
    description:
      'Case-insensitive. Rate-limited per client IP (LOOKUP_RATE_LIMIT ' +
      'requests per LOOKUP_RATE_WINDOW_MS, 60 per minute by default). ' +
      'The delivery shown is the one to the current contact.',
  })
  @ApiOkResponse({
    description: 'The booking and the state of its delivery',
    schema: {
      type: 'object',
      properties: {
        confirmationCode: { type: 'string', example: 'a2b34' },
        reservationId: { type: 'string', example: 'R1234' },
        guest: { type: 'string', example: 'ana@example.com' },
        contact: ContactResponseSchema,
        createdAt: { type: 'string', format: 'date-time' },
        delivery: {
          type: 'object',
          properties: {
            status: DeliveryStatusSchema,
            attempts: { type: 'integer', example: 1 },
            lastAttemptAt: {
              type: 'string',
              format: 'date-time',
              nullable: true,
            },
            acknowledgedAt: {
              type: 'string',
              format: 'date-time',
              nullable: true,
            },
          },
        },
      },
    },
  })
  @ApiBadRequestResponse({ description: 'Not 5 letters or digits' })
  @ApiNotFoundResponse({ description: 'No booking for this code' })
  @ApiTooManyRequestsResponse({ description: 'Lookup rate limit exceeded' })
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

function toBookingSummary({ booking, delivery }: BookingWithDelivery) {
  return {
    reservationId: booking.reservationId,
    guest: booking.guest,
    contact: booking.contact,
    createdAt: booking.createdAt,
    delivery: { status: delivery.status },
  };
}

function toBookingDetails({ booking, delivery }: BookingWithDelivery) {
  return {
    confirmationCode: booking.code,
    reservationId: booking.reservationId,
    guest: booking.guest,
    contact: booking.contact,
    createdAt: booking.createdAt,
    delivery: {
      status: delivery.status,
      attempts: delivery.attempts,
      lastAttemptAt: delivery.lastAttemptAt ?? null,
      acknowledgedAt: delivery.acknowledgedAt ?? null,
    },
  };
}
