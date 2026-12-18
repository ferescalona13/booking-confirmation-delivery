import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { DeliveriesService } from './deliveries.service.js';
import { DELIVERY_CONFIG, type DeliveryConfig } from './delivery.config.js';
import {
  type ConfirmationMessage,
  DeliveryChannel,
} from './delivery-channel.js';

/**
 * Background loop that sends due deliveries. It runs one poll at a time and
 * schedules the next poll only after the current one has finished, so polls
 * never overlap. Every send is bounded by sendTimeoutMs, so a poll can't hang.
 */
@Injectable()
export class DeliveryWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeliveryWorker.name);
  private timer?: NodeJS.Timeout;
  private currentPoll?: Promise<void>;
  private stopped = false;
  private readonly startedAt = Date.now();
  private lastPollAt?: number;

  constructor(
    private readonly deliveries: DeliveriesService,
    private readonly channel: DeliveryChannel,
    @Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.workerEnabled) this.scheduleNextPoll(0);
  }

  /** Stops polling and lets an in-progress poll finish (graceful shutdown). */
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.currentPoll;
  }

  /** One poll: claim due deliveries and send them. Returns how many were attempted. */
  async runOnce(): Promise<number> {
    const messages = await this.deliveries.claimDue(this.config.batchSize);
    await Promise.all(messages.map((message) => this.deliver(message)));
    this.lastPollAt = Date.now();
    return messages.length;
  }

  /**
   * For the health check: whether the loop runs, and how long since a poll
   * last completed (since startup if none has yet). Real time, not Clock:
   * this is about the process, not about delivery scheduling.
   */
  status(): { enabled: boolean; msSinceLastPoll: number } {
    return {
      enabled: this.config.workerEnabled,
      msSinceLastPoll: Date.now() - (this.lastPollAt ?? this.startedAt),
    };
  }

  private async deliver(message: ConfirmationMessage): Promise<void> {
    try {
      await this.channel.send(
        message,
        AbortSignal.timeout(this.config.sendTimeoutMs),
      );
      await this.deliveries.recordSendOutcome(message.deliveryId, { ok: true });
      this.logger.log(
        `Sent ${message.deliveryId} (attempt ${message.attempt}), awaiting ack`,
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.deliveries.recordSendOutcome(message.deliveryId, {
        ok: false,
        error: reason,
      });
      this.logger.warn(
        `Delivery ${message.deliveryId} attempt ${message.attempt} failed: ${reason}; will retry`,
      );
    }
  }

  private scheduleNextPoll(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.currentPoll = this.poll().finally(() =>
        this.scheduleNextPoll(this.config.pollIntervalMs),
      );
    }, delayMs);
  }

  private async poll(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      // A failed poll (e.g. storage error) must not kill the loop.
      this.logger.error('Delivery poll failed', error);
    }
  }
}
