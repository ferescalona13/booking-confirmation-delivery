import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { HealthController } from './health.controller.js';
import { HealthIndicators } from './health.indicators.js';

/** GET /health (readiness) and GET /health/live (liveness). */
@Module({
  imports: [TerminusModule],
  controllers: [HealthController],
  providers: [HealthIndicators],
})
export class HealthModule {}
