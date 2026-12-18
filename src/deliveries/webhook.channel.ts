import { Inject, Injectable } from '@nestjs/common';
import { DELIVERY_CONFIG, type DeliveryConfig } from './delivery.config.js';
import {
  type ConfirmationMessage,
  DeliveryChannel,
} from './delivery-channel.js';

/** Delivers by POSTing the message as JSON to the guest device's webhook. */
@Injectable()
export class WebhookChannel extends DeliveryChannel {
  constructor(
    @Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig,
  ) {
    super();
  }

  async send(message: ConfirmationMessage, signal: AbortSignal): Promise<void> {
    const response = await fetch(this.config.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
      signal,
    });
    if (!response.ok) {
      throw new Error(`Guest device responded ${response.status}`);
    }
  }
}
