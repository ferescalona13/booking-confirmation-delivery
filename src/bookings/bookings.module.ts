import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { Clock } from '../common/clock.js';
import {
  BookingsController,
  ConfirmationLookupController,
} from './bookings.controller.js';
import { BookingsService } from './bookings.service.js';
import { ConfirmationCodeGenerator } from './confirmation-code.generator.js';
import { lookupRateLimitOptions } from './lookup-rate-limit.js';

@Module({
  imports: [
    // Not global: only GET /:code uses it (see ConfirmationLookupController).
    // A global limit would also throttle the phones' acks, which all come
    // from the same address as the worker's webhooks.
    ThrottlerModule.forRootAsync({
      useFactory: () => lookupRateLimitOptions(),
    }),
  ],
  // ConfirmationLookupController (GET /:code) goes last: see its comment.
  controllers: [BookingsController, ConfirmationLookupController],
  providers: [BookingsService, ConfirmationCodeGenerator, Clock],
  exports: [BookingsService],
})
export class BookingsModule {}
