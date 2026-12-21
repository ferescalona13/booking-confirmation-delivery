import {
  BadRequestException,
  Injectable,
  Logger,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ContactChannel } from '../common/contact.js';
import type { ConfirmationMessage } from '../deliveries/delivery-channel.js';

/** How a simulated device or inbox behaves. Rates are probabilities in [0, 1]. */
export interface DeviceSettings {
  /** Offline (phone off, mailbox unreachable): every message fails. */
  online: boolean;
  /** Share of incoming messages lost before reaching the inbox. */
  dropRate: number;
  /** Share of acks lost on the way back to the server. */
  ackLossRate: number;
}

/** A confirmation as the guest sees it: once, however many times it arrived. */
export interface InboxEntry {
  confirmationCode: string;
  /** The delivery it last arrived with (its ack goes there). */
  deliveryId: string;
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
  /** Push: the guest's email (their device). SMS: phone number. Email: email address. */
  address: string;
  channel: ContactChannel;
  settings: DeviceSettings;
  /** Keyed by confirmation code. */
  inbox: Map<string, InboxEntry>;
  stats: DeviceStats;
}

export interface DeviceView {
  address: string;
  channel: ContactChannel;
  settings: DeviceSettings;
  inbox: InboxEntry[];
  stats: DeviceStats;
}

const ACK_TIMEOUT_MS = 2_000;

/**
 * Stands in for the receiving end of every channel: the guests' devices
 * (push webhook), the SMS gateway with their phones, and the email provider
 * with their mailboxes. Each is keyed by channel and address, so a guest's
 * device and a mailbox with the same email address are not mixed up.
 *
 * Messages are de-duplicated by confirmation code per inbox, the way a
 * provider honours an idempotency key: the guest sees each confirmation once
 * even though the server may send it many times (at-least-once delivery plus
 * an idempotent receiver = effectively once). Keying on the code rather than
 * the delivery id also covers a guest who switches contact and back.
 *
 * Every message received is acknowledged, duplicates included (in real life:
 * the guest taps the confirmation link). That is what ends the retries when
 * an earlier ack was lost.
 *
 * State lives in memory: it is the provider's and the guest's, not the
 * server's.
 */
@Injectable()
export class GuestDeviceSimulator implements OnModuleDestroy {
  private readonly logger = new Logger('GuestDevice');
  private readonly devices = new Map<string, Device>();
  private readonly pendingAcks = new Set<Promise<void>>();

  /** Settings for devices not configured explicitly (SIMULATOR_* env vars). */
  defaults: DeviceSettings = {
    online: true,
    dropRate: rate(process.env.SIMULATOR_DROP_RATE),
    ackLossRate: rate(process.env.SIMULATOR_ACK_LOSS_RATE),
  };

  /** Injectable for tests; returns a number in [0, 1). */
  random: () => number = Math.random;

  /**
   * Handles one message sent by push, or submitted to the SMS gateway or the
   * email provider. Throws 503 when it doesn't reach the guest, which the
   * server sees as a failed send and retries.
   */
  receive(
    channel: ContactChannel,
    message: ConfirmationMessage,
  ): { duplicate: boolean } {
    if (message.contact.channel !== channel) {
      throw new BadRequestException(
        `A ${message.contact.channel} message was sent to the ${channel} endpoint`,
      );
    }
    const device = this.device(channel, message.contact.address);
    const { settings, stats } = device;

    if (!settings.online || this.random() < settings.dropRate) {
      stats.messagesDropped++;
      this.logger.warn(
        `${device.address}: unreachable, attempt ${message.attempt} of ${message.deliveryId} lost`,
      );
      throw new ServiceUnavailableException(
        channel === 'push'
          ? 'Guest device unreachable'
          : 'Guest inbox unreachable',
      );
    }

    stats.messagesReceived++;
    const existing = device.inbox.get(message.confirmationCode);
    if (existing) {
      existing.timesReceived++;
      existing.deliveryId = message.deliveryId;
      stats.duplicatesIgnored++;
      this.logger.log(
        `${device.address}: duplicate ${message.confirmationCode} ignored (attempt ${message.attempt})`,
      );
    } else {
      device.inbox.set(message.confirmationCode, {
        confirmationCode: message.confirmationCode,
        deliveryId: message.deliveryId,
        reservationId: message.reservationId,
        firstReceivedAt: new Date().toISOString(),
        timesReceived: 1,
      });
      this.logger.log(
        `${device.address}: confirmation ${message.confirmationCode} received by ${channel} for ${message.reservationId}`,
      );
    }

    // Ack after the webhook returns, like a real app would in the background.
    this.track(this.acknowledge(device, message));
    return { duplicate: Boolean(existing) };
  }

  getDevice(channel: ContactChannel, address: string): DeviceView | undefined {
    const device = this.devices.get(key(channel, address));
    return device && toView(device);
  }

  /** The devices and inboxes of the given channels. */
  listDevices(channels: readonly ContactChannel[]): DeviceView[] {
    return [...this.devices.values()]
      .filter((device) => channels.includes(device.channel))
      .map(toView);
  }

  /** Changes a device's behaviour. Creates it if needed, so a guest can be offline before booking. */
  configure(
    channel: ContactChannel,
    address: string,
    changes: Partial<DeviceSettings>,
  ): DeviceView {
    const device = this.device(channel, address);
    device.settings = { ...device.settings, ...changes };
    this.logger.log(
      `${device.address}: ${channel} settings ${JSON.stringify(device.settings)}`,
    );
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
        `${device.address}: ack for ${message.deliveryId} lost on the way back`,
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
      this.logger.warn(`${device.address}: ack failed: ${reason}`);
    }
  }

  private device(channel: ContactChannel, address: string): Device {
    let device = this.devices.get(key(channel, address));
    if (!device) {
      device = {
        address,
        channel,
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
      this.devices.set(key(channel, address), device);
    }
    return device;
  }

  private track(ack: Promise<void>): void {
    this.pendingAcks.add(ack);
    void ack.finally(() => this.pendingAcks.delete(ack));
  }
}

function key(channel: ContactChannel, address: string): string {
  return `${channel}:${address}`;
}

function toView(device: Device): DeviceView {
  return {
    address: device.address,
    channel: device.channel,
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
