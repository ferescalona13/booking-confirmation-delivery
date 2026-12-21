import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ContactChannel } from '../common/contact.js';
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
 * Delivers by POSTing the message as JSON to where the delivery's contact is
 * served: the guest device's webhook (push), the SMS gateway or the email
 * provider. Requests are signed with WEBHOOK_SECRET, so the receiver can tell
 * they really come from us.
 */
@Injectable()
export class WebhookChannel extends DeliveryChannel {
  private readonly secret: string;
  private readonly urls: Record<ContactChannel, string>;

  constructor(@Inject(DELIVERY_CONFIG) config: DeliveryConfig) {
    super();
    this.urls = {
      push: config.webhookUrl,
      sms: config.smsGatewayUrl,
      email: config.emailProviderUrl,
    };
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
    const response = await fetch(this.urls[message.contact.channel], {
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
      throw new Error(
        `${RECEIVER[message.contact.channel]} responded ${response.status}`,
      );
    }
  }
}

const RECEIVER: Record<ContactChannel, string> = {
  push: 'Guest device',
  sms: 'SMS gateway',
  email: 'Email provider',
};
