import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  SIGNATURE_HEADER,
  signWebhook,
  TIMESTAMP_HEADER,
  webhookSecretFrom,
} from '../common/webhook-signature.js';
import { DELIVERY_CONFIG, type DeliveryConfig } from './delivery.config.js';
import {
  type ConfirmationMessage,
  DeliveryChannel,
} from './delivery-channel.js';

/**
 * Delivers by POSTing the message as JSON to the guest device's webhook,
 * signed with WEBHOOK_SECRET so the device can tell it really came from us.
 */
@Injectable()
export class WebhookChannel extends DeliveryChannel {
  private readonly secret: string;

  constructor(
    @Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig,
  ) {
    super();
    const { secret, isDevDefault } = webhookSecretFrom();
    this.secret = secret;
    if (isDevDefault) {
      new Logger(WebhookChannel.name).warn(
        'WEBHOOK_SECRET is not set: signing webhooks with the public development secret. Set it in production.',
      );
    }
  }

  async send(message: ConfirmationMessage, signal: AbortSignal): Promise<void> {
    // Signed on every attempt, so each retry carries a fresh timestamp.
    const body = JSON.stringify(message);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await fetch(this.config.webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [TIMESTAMP_HEADER]: timestamp,
        [SIGNATURE_HEADER]: signWebhook(this.secret, timestamp, body),
      },
      body,
      signal,
    });
    if (!response.ok) {
      throw new Error(`Guest device responded ${response.status}`);
    }
  }
}
