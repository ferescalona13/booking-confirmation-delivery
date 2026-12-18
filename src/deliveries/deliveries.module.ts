import { type DynamicModule, Module } from '@nestjs/common';
import { Clock } from '../common/clock.js';
import { DeliveriesController } from './deliveries.controller.js';
import { DeliveriesService } from './deliveries.service.js';
import {
  DELIVERY_CONFIG,
  type DeliveryConfig,
  loadDeliveryConfig,
} from './delivery.config.js';
import { DeliveryChannel } from './delivery-channel.js';
import { DeliveryWorker } from './delivery.worker.js';
import { WebhookChannel } from './webhook.channel.js';

@Module({})
export class DeliveriesModule {
  /** Config comes from DELIVERY_* env vars; `overrides` win (tests). */
  static forRoot(overrides: Partial<DeliveryConfig> = {}): DynamicModule {
    return {
      module: DeliveriesModule,
      // Global, so the health check can read the worker's status without
      // importing (and so re-creating) this dynamic module.
      global: true,
      controllers: [DeliveriesController],
      providers: [
        {
          provide: DELIVERY_CONFIG,
          useFactory: () => loadDeliveryConfig(overrides),
        },
        { provide: DeliveryChannel, useClass: WebhookChannel },
        Clock,
        DeliveriesService,
        DeliveryWorker,
      ],
      exports: [DeliveriesService, DeliveryWorker],
    };
  }
}
