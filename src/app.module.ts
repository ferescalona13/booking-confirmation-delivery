import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { BookingsModule } from './bookings/bookings.module.js';
import { DeliveriesModule } from './deliveries/deliveries.module.js';
import { StorageModule } from './storage/storage.module.js';

@Module({
  imports: [
    StorageModule.forRoot(),
    DeliveriesModule.forRoot(),
    // Keep last: it owns the catch-all GET /:code route.
    BookingsModule,
  ],
  providers: [
    // Validates every @Body/@Param that declares a Zod `schema`.
    { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
  ],
})
export class AppModule {}
