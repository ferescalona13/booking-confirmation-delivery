import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { DeliveriesService } from './deliveries.service.js';

const AckSchema = z.strictObject({ ackToken: z.string().min(1).max(200) });

@Controller('deliveries')
export class DeliveriesController {
  constructor(private readonly deliveries: DeliveriesService) {}

  /** Called by the guest's device once it has stored the confirmation. */
  @Post(':id/ack')
  @HttpCode(HttpStatus.OK)
  async acknowledge(
    @Param('id', { schema: z.uuid() }) id: string,
    @Body({ schema: AckSchema }) body: z.infer<typeof AckSchema>,
  ) {
    const delivery = await this.deliveries.acknowledge(id, body.ackToken);
    return {
      deliveryId: delivery.id,
      status: delivery.status,
      acknowledgedAt: delivery.acknowledgedAt,
    };
  }
}
