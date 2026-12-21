import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { BookingsModule } from './bookings/bookings.module.js';
import { DeliveriesModule } from './deliveries/deliveries.module.js';
import { HealthModule } from './health/health.module.js';
import { SimulatorModule } from './simulator/simulator.module.js';
import { StorageModule } from './storage/storage.module.js';

// The simulated guest devices and inboxes run in this process unless SIMULATOR_ENABLED=false
// (for example when GUEST_WEBHOOK_URL, SMS_GATEWAY_URL and EMAIL_PROVIDER_URL point at real
// receivers).
const simulator =
  process.env.SIMULATOR_ENABLED === 'false' ? [] : [SimulatorModule];

@Module({
  imports: [
    StorageModule.forRoot(),
    DeliveriesModule.forRoot(),
    // Before BookingsModule: GET /health must win over the catch-all GET /:code.
    HealthModule,
    ...simulator,
    // Keep last: it owns the catch-all GET /:code route.
    BookingsModule,
  ],
  providers: [
    // Validates every @Body/@Param that declares a Zod `schema`.
    { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
  ],
})
export class AppModule {}
