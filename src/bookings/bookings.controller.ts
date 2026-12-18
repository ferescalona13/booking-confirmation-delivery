import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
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
import {
  type BookingWithDelivery,
  BookingsService,
} from './bookings.service.js';
import {
  ConfirmationCodeSchema,
  type CreateBookingInput,
  CreateBookingSchema,
} from './bookings.schemas.js';

const DeliveryStatusSchema = {
  type: 'string',
  enum: ['PENDING', 'SENT', 'ACKNOWLEDGED'],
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
      'queues its delivery to the guest. The code is not returned here: it ' +
      'reaches the guest only through the webhook channel. Idempotent per ' +
      'reservationId: repeating the same request returns the same booking ' +
      'and does not send a second confirmation.',
  })
  @ApiAcceptedResponse({
    description: 'Booking stored; confirmation queued for delivery',
    schema: {
      type: 'object',
      properties: {
        reservationId: { type: 'string', example: 'R1234' },
        guest: { type: 'string', example: 'ana@example.com' },
        createdAt: { type: 'string', format: 'date-time' },
        delivery: {
          type: 'object',
          properties: { status: DeliveryStatusSchema },
        },
      },
    },
  })
  @ApiBadRequestResponse({ description: 'Invalid body' })
  @ApiConflictResponse({
    description: 'reservationId already booked for a different guest',
  })
  @ApiServiceUnavailableResponse({
    description: 'Could not generate a unique confirmation code',
  })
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
      'requests per LOOKUP_RATE_WINDOW_MS, 60 per minute by default).',
  })
  @ApiOkResponse({
    description: 'The booking and the state of its delivery',
    schema: {
      type: 'object',
      properties: {
        confirmationCode: { type: 'string', example: 'a2b34' },
        reservationId: { type: 'string', example: 'R1234' },
        guest: { type: 'string', example: 'ana@example.com' },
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
