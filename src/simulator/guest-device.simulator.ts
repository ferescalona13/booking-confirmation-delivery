import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfirmationMessage } from '../deliveries/delivery-channel.js';

/** How a simulated phone behaves. Rates are probabilities in [0, 1]. */
export interface DeviceSettings {
  /** Offline: every incoming message fails as unreachable. */
  online: boolean;
  /** Share of incoming messages lost before reaching the phone (bad signal). */
  dropRate: number;
  /** Share of acks lost on the way back to the server. */
  ackLossRate: number;
}

/** A confirmation as the guest sees it: once, however many times it arrived. */
export interface InboxEntry {
  deliveryId: string;
  confirmationCode: string;
  reservationId: string;
  firstReceivedAt: string;
  timesReceived: number;
}

export interface DeviceStats {
  messagesReceived: number;
  duplicatesIgnored: number;
  messagesDropped: number;
  acksSent: number;
  acksLost: number;
  acksFailed: number;
}

interface Device {
  guest: string;
  settings: DeviceSettings;
  inbox: Map<string, InboxEntry>;
  stats: DeviceStats;
}

export interface DeviceView {
  guest: string;
  settings: DeviceSettings;
  inbox: InboxEntry[];
  stats: DeviceStats;
}

const ACK_TIMEOUT_MS = 2_000;

/**
 * Stands in for the guests' phones: the receiving end of the webhook channel.
 *
 * The phone de-duplicates by deliveryId, so the guest sees each confirmation
 * once even though the server may send it many times (at-least-once delivery
 * plus an idempotent receiver = effectively once).
 *
 * It acks every message it receives, duplicates included. That is what ends
 * the retries when an earlier ack was lost: the server re-sends, the phone
 * ignores the repeat but acks it again.
 *
 * Device state lives in memory: it represents the phone's own storage, not
 * the server's.
 */
@Injectable()
export class GuestDeviceSimulator implements OnModuleDestroy {
  private readonly logger = new Logger('GuestDevice');
  private readonly devices = new Map<string, Device>();
  private readonly pendingAcks = new Set<Promise<void>>();

  /** Settings for phones not configured explicitly (SIMULATOR_* env vars). */
  defaults: DeviceSettings = {
    online: true,
    dropRate: rate(process.env.SIMULATOR_DROP_RATE),
    ackLossRate: rate(process.env.SIMULATOR_ACK_LOSS_RATE),
  };

  /** Injectable for tests; returns a number in [0, 1). */
  random: () => number = Math.random;

  /**
   * Handles one incoming webhook. Throws 503 when the message doesn't reach
   * the phone, which the server sees as a failed send and retries.
   */
  receive(message: ConfirmationMessage): { duplicate: boolean } {
    const device = this.device(message.guest);
    const { settings, stats } = device;

    if (!settings.online || this.random() < settings.dropRate) {
      stats.messagesDropped++;
      this.logger.warn(
        `${device.guest}: unreachable, attempt ${message.attempt} of ${message.deliveryId} lost`,
      );
      throw new ServiceUnavailableException('Guest device unreachable');
    }

    stats.messagesReceived++;
    const existing = device.inbox.get(message.deliveryId);
    if (existing) {
      existing.timesReceived++;
      stats.duplicatesIgnored++;
      this.logger.log(
        `${device.guest}: duplicate ${message.confirmationCode} ignored (attempt ${message.attempt})`,
      );
    } else {
      device.inbox.set(message.deliveryId, {
        deliveryId: message.deliveryId,
        confirmationCode: message.confirmationCode,
        reservationId: message.reservationId,
        firstReceivedAt: new Date().toISOString(),
        timesReceived: 1,
      });
      this.logger.log(
        `${device.guest}: confirmation ${message.confirmationCode} received for ${message.reservationId}`,
      );
    }

    // Ack after the webhook returns, like a real app would in the background.
    this.track(this.acknowledge(device, message));
    return { duplicate: Boolean(existing) };
  }

  getDevice(guest: string): DeviceView | undefined {
    const device = this.devices.get(guest);
    return device && toView(device);
  }

  listDevices(): DeviceView[] {
    return [...this.devices.values()].map(toView);
  }

  /** Changes a phone's behaviour. Creates the phone if needed, so a guest can be offline before booking. */
  configure(guest: string, changes: Partial<DeviceSettings>): DeviceView {
    const device = this.device(guest);
    device.settings = { ...device.settings, ...changes };
    this.logger.log(`${guest}: settings ${JSON.stringify(device.settings)}`);
    return toView(device);
  }

  /** Resolves once every ack sent so far has finished (or failed). */
  async whenIdle(): Promise<void> {
    await Promise.allSettled(this.pendingAcks);
  }

  /** Lets in-flight acks finish on shutdown. */
  async onModuleDestroy(): Promise<void> {
    await this.whenIdle();
  }

  private async acknowledge(
    device: Device,
    message: ConfirmationMessage,
  ): Promise<void> {
    if (this.random() < device.settings.ackLossRate) {
      device.stats.acksLost++;
      this.logger.warn(
        `${device.guest}: ack for ${message.deliveryId} lost on the way back`,
      );
      return;
    }
    try {
      const response = await fetch(message.ackUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ackToken: message.ackToken }),
        signal: AbortSignal.timeout(ACK_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`server responded ${response.status}`);
      device.stats.acksSent++;
    } catch (error) {
      // No retry here: the server will re-send, and the phone will ack again.
      device.stats.acksFailed++;
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`${device.guest}: ack failed: ${reason}`);
    }
  }

  private device(guest: string): Device {
    let device = this.devices.get(guest);
    if (!device) {
      device = {
        guest,
        settings: { ...this.defaults },
        inbox: new Map(),
        stats: {
          messagesReceived: 0,
          duplicatesIgnored: 0,
          messagesDropped: 0,
          acksSent: 0,
          acksLost: 0,
          acksFailed: 0,
        },
      };
      this.devices.set(guest, device);
    }
    return device;
  }

  private track(ack: Promise<void>): void {
    this.pendingAcks.add(ack);
    void ack.finally(() => this.pendingAcks.delete(ack));
  }
}

function toView(device: Device): DeviceView {
  return {
    guest: device.guest,
    settings: { ...device.settings },
    inbox: [...device.inbox.values()].map((entry) => ({ ...entry })),
    stats: { ...device.stats },
  };
}

function rate(value: string | undefined): number {
  const parsed = Number(value ?? 0);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`Simulator rates must be between 0 and 1, got "${value}"`);
  }
  return parsed;
}
