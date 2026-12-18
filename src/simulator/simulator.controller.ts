import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiHeader,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from '../common/webhook-signature.js';
import { GuestDeviceSimulator } from './guest-device.simulator.js';
import { WebhookSignatureGuard } from './webhook-signature.guard.js';

const ConfirmationMessageSchema = z.object({
  deliveryId: z.string().min(1),
  confirmationCode: z.string().min(1),
  reservationId: z.string().min(1),
  guest: z.string().min(1),
  attempt: z.number().int().positive(),
  ackUrl: z.url(),
  ackToken: z.string().min(1),
});

const GuestSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email())
  .meta({ format: 'email', example: 'ana@example.com' });

const SettingsSchema = z
  .strictObject({
    online: z.boolean().optional(),
    dropRate: z.number().min(0).max(1).optional(),
    ackLossRate: z.number().min(0).max(1).optional(),
  })
  .meta({ example: { online: true, dropRate: 0.5, ackLossRate: 0.5 } });

/**
 * The simulated guest phones. Not part of the booking API: it is the other
 * end of the webhook channel, plus controls to make phones misbehave.
 */
@ApiTags('simulator')
@Controller('simulator')
export class SimulatorController {
  constructor(private readonly devices: GuestDeviceSimulator) {}

  /**
   * Webhook the server delivers confirmations to (GUEST_WEBHOOK_URL). Only
   * signed messages get through (see WebhookSignatureGuard).
   */
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @UseGuards(WebhookSignatureGuard)
  @ApiOperation({
    summary: 'Receive a confirmation (webhook target)',
    description:
      'Where the delivery worker sends confirmations. The simulated phone ' +
      'stores each deliveryId once, ignores repeats, and then calls ackUrl ' +
      '(unless told to drop the message or lose the ack). Requests must be ' +
      'signed: HMAC-SHA256 of "<timestamp>.<raw body>" with WEBHOOK_SECRET.',
  })
  @ApiHeader({
    name: SIGNATURE_HEADER,
    required: true,
    description: '"sha256=" + hex HMAC-SHA256 of "<timestamp>.<raw body>"',
  })
  @ApiHeader({
    name: TIMESTAMP_HEADER,
    required: true,
    description: 'Unix time in seconds; rejected if over 5 minutes off',
  })
  @ApiUnauthorizedResponse({
    description: 'Missing, invalid or expired signature',
  })
  receive(
    @Body({ schema: ConfirmationMessageSchema })
    message: z.infer<typeof ConfirmationMessageSchema>,
  ) {
    return this.devices.receive(message);
  }

  @Get('guests')
  @ApiOperation({ summary: 'List simulated guest phones' })
  list() {
    return this.devices.listDevices();
  }

  /** What the guest's phone shows: its inbox, stats and settings. */
  @Get('guests/:guest')
  @ApiOperation({ summary: "A guest phone's inbox, stats and settings" })
  @ApiNotFoundResponse({ description: 'Nothing delivered to this guest yet' })
  get(@Param('guest', { schema: GuestSchema }) guest: string) {
    const device = this.devices.getDevice(guest);
    if (!device) {
      throw new NotFoundException(
        `No device has received anything for ${guest}`,
      );
    }
    return device;
  }

  /** Make a phone go offline, get a bad signal, or lose acks. */
  @Put('guests/:guest/settings')
  @ApiOperation({
    summary: 'Make a guest phone misbehave',
    description:
      'online=false refuses every delivery; dropRate is the share of ' +
      'deliveries lost before the phone sees them; ackLossRate the share of ' +
      'acks lost after the phone stored the message.',
  })
  configure(
    @Param('guest', { schema: GuestSchema }) guest: string,
    @Body({ schema: SettingsSchema }) settings: z.infer<typeof SettingsSchema>,
  ) {
    return this.devices.configure(guest, settings);
  }
}
