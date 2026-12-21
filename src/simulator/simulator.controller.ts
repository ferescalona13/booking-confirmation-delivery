import {
  applyDecorators,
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
  type ContactChannel,
  ContactAddressSchema,
  ContactSchema,
  EmailAddressSchema,
} from '../common/contact.js';
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from '../common/webhook-signature.js';
import type { ConfirmationMessage } from '../deliveries/delivery-channel.js';
import { GuestDeviceSimulator } from './guest-device.simulator.js';
import { WebhookSignatureGuard } from './webhook-signature.guard.js';

const ConfirmationMessageSchema = z.object({
  deliveryId: z.string().min(1),
  confirmationCode: z.string().min(1),
  reservationId: z.string().min(1),
  guest: z.string().min(1),
  contact: ContactSchema,
  attempt: z.number().int().positive(),
  ackUrl: z.url(),
  ackToken: z.string().min(1),
});

const GuestSchema = EmailAddressSchema.meta({
  description: "The guest's email, which identifies their device",
  example: 'ana@example.com',
});

const AddressSchema = ContactAddressSchema.meta({
  description: 'Phone number (SMS) or email address',
  example: '+34600111222',
});

const SettingsSchema = z
  .strictObject({
    online: z.boolean().optional(),
    dropRate: z.number().min(0).max(1).optional(),
    ackLossRate: z.number().min(0).max(1).optional(),
  })
  .meta({ example: { online: true, dropRate: 0.5, ackLossRate: 0.5 } });

const SETTINGS_DESCRIPTION =
  'online=false refuses every delivery; dropRate is the share of ' +
  'deliveries lost before the guest sees them; ackLossRate the share of ' +
  'acks lost after the guest stored the message.';

/** SMS and email inboxes are named by address: phone numbers start with "+". */
function inboxChannel(address: string): ContactChannel {
  return address.startsWith('+') ? 'sms' : 'email';
}

/**
 * What the three receiving endpoints share: only signed requests get through
 * (WebhookSignatureGuard runs before the body is even validated), and docs.
 */
function ReceivingEndpoint(summary: string, setting: string) {
  return applyDecorators(
    UseGuards(WebhookSignatureGuard),
    ApiOperation({
      summary: `${summary} (${setting})`,
      description:
        'Where the delivery worker sends confirmations. The simulated ' +
        'device or inbox shows each confirmation code once, ignores ' +
        'repeats, and then calls ackUrl (unless told to drop the message ' +
        'or lose the ack). Requests must be signed: HMAC-SHA256 of ' +
        '"<timestamp>.<raw body>" with WEBHOOK_SECRET.',
    }),
    ApiHeader({
      name: SIGNATURE_HEADER,
      required: true,
      description: '"sha256=" + hex HMAC-SHA256 of "<timestamp>.<raw body>"',
    }),
    ApiHeader({
      name: TIMESTAMP_HEADER,
      required: true,
      description: 'Unix time in seconds; rejected if over 5 minutes off',
    }),
    ApiUnauthorizedResponse({
      description: 'Missing, invalid or expired signature',
    }),
  );
}

/**
 * The simulated guest devices (push), SMS gateway, email provider and guest
 * inboxes. Not part of the booking API: it is the other end of the delivery
 * channels, plus controls to make devices and inboxes misbehave.
 */
@ApiTags('simulator')
@Controller('simulator')
export class SimulatorController {
  constructor(private readonly devices: GuestDeviceSimulator) {}

  /** The guest devices' webhook (GUEST_WEBHOOK_URL). */
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @ReceivingEndpoint('Receive a confirmation by push', 'GUEST_WEBHOOK_URL')
  receivePush(
    @Body({ schema: ConfirmationMessageSchema }) message: ConfirmationMessage,
  ) {
    return this.devices.receive('push', message);
  }

  /** SMS gateway (SMS_GATEWAY_URL). */
  @Post('sms')
  @HttpCode(HttpStatus.OK)
  @ReceivingEndpoint('Receive a confirmation by SMS', 'SMS_GATEWAY_URL')
  receiveSms(
    @Body({ schema: ConfirmationMessageSchema }) message: ConfirmationMessage,
  ) {
    return this.devices.receive('sms', message);
  }

  /** Email provider (EMAIL_PROVIDER_URL). */
  @Post('email')
  @HttpCode(HttpStatus.OK)
  @ReceivingEndpoint('Receive a confirmation by email', 'EMAIL_PROVIDER_URL')
  receiveEmail(
    @Body({ schema: ConfirmationMessageSchema }) message: ConfirmationMessage,
  ) {
    return this.devices.receive('email', message);
  }

  @Get('guests')
  @ApiOperation({ summary: 'List simulated guest devices (push)' })
  listDevices() {
    return this.devices.listDevices(['push']);
  }

  /** What the guest's device shows: its inbox, stats and settings. */
  @Get('guests/:guest')
  @ApiOperation({ summary: "A guest device's inbox, stats and settings" })
  @ApiNotFoundResponse({ description: 'Nothing pushed to this guest yet' })
  getDevice(@Param('guest', { schema: GuestSchema }) guest: string) {
    const device = this.devices.getDevice('push', guest);
    if (!device) {
      throw new NotFoundException(
        `No device has received anything for ${guest}`,
      );
    }
    return device;
  }

  /** Make a guest's device go offline, get a bad signal, or lose acks. */
  @Put('guests/:guest/settings')
  @ApiOperation({
    summary: 'Make a guest device misbehave',
    description: SETTINGS_DESCRIPTION,
  })
  configureDevice(
    @Param('guest', { schema: GuestSchema }) guest: string,
    @Body({ schema: SettingsSchema }) settings: z.infer<typeof SettingsSchema>,
  ) {
    return this.devices.configure('push', guest, settings);
  }

  @Get('inboxes')
  @ApiOperation({ summary: 'List simulated SMS and email inboxes' })
  listInboxes() {
    return this.devices.listDevices(['sms', 'email']);
  }

  /** What the guest sees at one phone number or email address. */
  @Get('inboxes/:address')
  @ApiOperation({
    summary: "An SMS or email inbox's messages, stats and settings",
  })
  @ApiNotFoundResponse({
    description: 'Nothing delivered to this address yet',
  })
  getInbox(@Param('address', { schema: AddressSchema }) address: string) {
    const inbox = this.devices.getDevice(inboxChannel(address), address);
    if (!inbox) {
      throw new NotFoundException(`Nothing has been received at ${address}`);
    }
    return inbox;
  }

  /** Make an inbox go offline, lose messages, or lose acks. */
  @Put('inboxes/:address/settings')
  @ApiOperation({
    summary: 'Make an SMS or email inbox misbehave',
    description: SETTINGS_DESCRIPTION,
  })
  configureInbox(
    @Param('address', { schema: AddressSchema }) address: string,
    @Body({ schema: SettingsSchema }) settings: z.infer<typeof SettingsSchema>,
  ) {
    return this.devices.configure(inboxChannel(address), address, settings);
  }
}
