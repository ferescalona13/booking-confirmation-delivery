import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import { DeliveriesService } from './deliveries.service.js';

const AckSchema = z.strictObject({ ackToken: z.string().min(1).max(200) });

@ApiTags('deliveries')
@Controller('deliveries')
export class DeliveriesController {
  constructor(private readonly deliveries: DeliveriesService) {}

  /** Called once the guest has received the confirmation (by the device app, or the link in the SMS or email). */
  @Post(':id/ack')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Acknowledge a delivered confirmation',
    description:
      'Sent to the ackUrl in the confirmation message, with ' +
      'the ackToken from that message. Stops the retries. Idempotent: ' +
      'acknowledging again returns the same result.',
  })
  @ApiParam({ name: 'id', description: 'deliveryId from the message' })
  @ApiOkResponse({
    description: 'Delivery acknowledged',
    schema: {
      type: 'object',
      properties: {
        deliveryId: { type: 'string', format: 'uuid' },
        status: { type: 'string', enum: ['ACKNOWLEDGED'] },
        acknowledgedAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiBadRequestResponse({ description: 'Invalid id or body' })
  @ApiForbiddenResponse({ description: 'Wrong ackToken' })
  @ApiNotFoundResponse({ description: 'Unknown delivery' })
  @ApiConflictResponse({
    description:
      'The guest changed their contact: this delivery was replaced by one to the new contact',
  })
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
