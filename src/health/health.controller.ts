import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { HealthCheck, HealthCheckService } from '@nestjs/terminus';
import { HealthIndicators } from './health.indicators.js';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicators: HealthIndicators,
  ) {}

  /**
   * Readiness: can the app do its job? 503 if storage or the delivery worker
   * is down, so a load balancer stops sending traffic. A long-pending delivery
   * only makes it "degraded" (still 200).
   */
  @Get()
  @HealthCheck()
  @ApiOperation({
    summary: 'Readiness',
    description:
      'Storage, delivery worker and pending deliveries. 503 when storage or ' +
      'the worker is down; "degraded" (still 200) when a delivery has been ' +
      'pending for over an hour.',
  })
  check() {
    return this.health.check([
      () => this.indicators.storage(),
      () => this.indicators.deliveryWorker(),
      () => this.indicators.deliveries(),
    ]);
  }

  /**
   * Liveness: is the process running? Checks nothing else, so a storage
   * problem never makes an orchestrator restart the app in a loop.
   */
  @Get('live')
  @HealthCheck()
  @ApiOperation({ summary: 'Liveness: 200 while the process is running' })
  live() {
    return this.health.check([]);
  }
}
