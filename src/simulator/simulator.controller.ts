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
} from '@nestjs/common';
import { z } from 'zod';
import { GuestDeviceSimulator } from './guest-device.simulator.js';

const ConfirmationMessageSchema = z.object({
  deliveryId: z.string().min(1),
  confirmationCode: z.string().min(1),
  reservationId: z.string().min(1),
  guest: z.string().min(1),
  attempt: z.number().int().positive(),
  ackUrl: z.url(),
  ackToken: z.string().min(1),
});

const GuestSchema = z.string().trim().toLowerCase().pipe(z.email());

const SettingsSchema = z.strictObject({
  online: z.boolean().optional(),
  dropRate: z.number().min(0).max(1).optional(),
  ackLossRate: z.number().min(0).max(1).optional(),
});

/**
 * The simulated guest phones. Not part of the booking API: it is the other
 * end of the webhook channel, plus controls to make phones misbehave.
 */
@Controller('simulator')
export class SimulatorController {
  constructor(private readonly devices: GuestDeviceSimulator) {}

  /** Webhook the server delivers confirmations to (GUEST_WEBHOOK_URL). */
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  receive(
    @Body({ schema: ConfirmationMessageSchema })
    message: z.infer<typeof ConfirmationMessageSchema>,
  ) {
    return this.devices.receive(message);
  }

  @Get('guests')
  list() {
    return this.devices.listDevices();
  }

  /** What the guest's phone shows: its inbox, stats and settings. */
  @Get('guests/:guest')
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
  configure(
    @Param('guest', { schema: GuestSchema }) guest: string,
    @Body({ schema: SettingsSchema }) settings: z.infer<typeof SettingsSchema>,
  ) {
    return this.devices.configure(guest, settings);
  }
}
