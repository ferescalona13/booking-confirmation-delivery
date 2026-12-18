import { Module } from '@nestjs/common';
import { Clock } from '../common/clock.js';
import {
  BookingsController,
  ConfirmationLookupController,
} from './bookings.controller.js';
import { BookingsService } from './bookings.service.js';
import { ConfirmationCodeGenerator } from './confirmation-code.generator.js';

@Module({
  // ConfirmationLookupController (GET /:code) goes last: see its comment.
  controllers: [BookingsController, ConfirmationLookupController],
  providers: [BookingsService, ConfirmationCodeGenerator, Clock],
  exports: [BookingsService],
})
export class BookingsModule {}
