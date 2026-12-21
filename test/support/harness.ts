import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createServer } from 'node:net';
import { AppModule } from '../../src/app.module.js';
import { Clock } from '../../src/common/clock.js';
import type { NewContact } from '../../src/common/contact.js';
import {
  DELIVERY_CONFIG,
  type DeliveryConfig,
  loadDeliveryConfig,
} from '../../src/deliveries/delivery.config.js';
import { DeliveryWorker } from '../../src/deliveries/delivery.worker.js';
import { GuestDeviceSimulator } from '../../src/simulator/guest-device.simulator.js';
import { StateStore } from '../../src/storage/state-store.js';

/** A clock the test moves by hand. */
export class FakeClock extends Clock {
  private time = Date.now();
  override now(): Date {
    return new Date(this.time);
  }
  advance(ms: number): void {
    this.time += ms;
  }
}

export interface HarnessOptions {
  /** Delivery config overrides (URLs are filled in with the test's port). */
  config?: Partial<DeliveryConfig>;
  /** Replaces the in-memory store, e.g. with a file store to test restarts. */
  store?: () => Promise<StateStore>;
  /** Use real time instead of a FakeClock. */
  realClock?: boolean;
}

/**
 * The whole app on a real HTTP port: the worker sends real push, SMS and
 * email requests to the simulator, which sends real acks back. By default the
 * test drives the worker (`deliverRound`) and the clock, so every run is
 * deterministic.
 */
export class Harness {
  private constructor(
    readonly app: INestApplication,
    readonly baseUrl: string,
    readonly clock: FakeClock,
    readonly config: DeliveryConfig,
  ) {}

  static async start(options: HarnessOptions = {}): Promise<Harness> {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const config = loadDeliveryConfig(
      {
        workerEnabled: false,
        webhookUrl: `${baseUrl}/simulator/webhook`,
        smsGatewayUrl: `${baseUrl}/simulator/sms`,
        emailProviderUrl: `${baseUrl}/simulator/email`,
        publicBaseUrl: baseUrl,
        ...options.config,
      },
      {},
    );
    const clock = new FakeClock();

    let builder = Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DELIVERY_CONFIG)
      .useValue(config);
    if (!options.realClock) {
      builder = builder.overrideProvider(Clock).useValue(clock);
    }
    if (options.store) {
      builder = builder
        .overrideProvider(StateStore)
        .useFactory({ factory: options.store });
    }

    const app = (await builder.compile()).createNestApplication({
      logger: false,
      rawBody: true, // as in main.ts: needed to check webhook signatures
    });
    await app.listen(port, '127.0.0.1');
    return new Harness(app, baseUrl, clock, config);
  }

  get worker(): DeliveryWorker {
    return this.app.get(DeliveryWorker);
  }

  get devices(): GuestDeviceSimulator {
    return this.app.get(GuestDeviceSimulator);
  }

  /**
   * Moves time past the longest retry delay, runs one worker poll and waits
   * for the guests' acks to land. Returns how many deliveries were attempted.
   */
  async deliverRound(): Promise<number> {
    this.clock.advance(this.config.maxDelayMs);
    const attempted = await this.worker.runOnce();
    await this.devices.whenIdle();
    return attempted;
  }

  /**
   * Books for a guest: by push to their device, or from the start to `to`,
   * a phone number ("+...", by SMS) or an email address.
   */
  async book(reservationId: string, guest: string, to?: string): Promise<void> {
    const response = await this.http('POST', '/bookings', {
      reservationId,
      guest,
      ...(to && { contact: contactFor(to) }),
    });
    if (response.status !== 202) {
      throw new Error(`POST /bookings -> ${response.status}`);
    }
  }

  /**
   * PUT /bookings/:reservationId/contact, to "push" or to a phone number or
   * email address; returns the raw response.
   */
  changeContact(reservationId: string, to: string): Promise<Response> {
    return this.http(
      'PUT',
      `/bookings/${encodeURIComponent(reservationId)}/contact`,
      contactFor(to),
    );
  }

  /** Settings of the guest's device (push). */
  async setDevice(guest: string, settings: object): Promise<void> {
    await this.http('PUT', `${devicePath(guest)}/settings`, settings);
  }

  /** The guest's device (push), as GET /simulator/guests/:guest returns it. */
  async device(guest: string): Promise<any> {
    return (await this.http('GET', devicePath(guest))).json();
  }

  /** Settings of an SMS or email inbox. */
  async setInbox(address: string, settings: object): Promise<void> {
    await this.http('PUT', `${inboxPath(address)}/settings`, settings);
  }

  /** An SMS or email inbox, as GET /simulator/inboxes/:address returns it. */
  async inbox(address: string): Promise<any> {
    return (await this.http('GET', inboxPath(address))).json();
  }

  /** Every delivery of a reservation, oldest first, straight from storage. */
  async deliveriesFor(reservationId: string): Promise<any[]> {
    const code = await this.codeFor(reservationId);
    return this.app.get(StateStore).read((s) =>
      Object.values(s.deliveries)
        .filter((d) => d.bookingCode === code)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    );
  }

  /** The booking as GET /:code returns it. */
  async lookup(code: string): Promise<any> {
    return (await this.http('GET', `/${code}`)).json();
  }

  /** Reads the code from storage: it is never in an API response. */
  async codeFor(reservationId: string): Promise<string> {
    const code = await this.app
      .get(StateStore)
      .read(
        (s) =>
          Object.values(s.bookings).find(
            (b) => b.reservationId === reservationId,
          )?.code,
      );
    if (!code) throw new Error(`No booking for ${reservationId}`);
    return code;
  }

  private closed = false;

  /** Safe to call more than once. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.app.close();
  }

  private http(method: string, path: string, body?: object) {
    return fetch(`${this.baseUrl}${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  }
}

/** "push", a phone number ("+...", SMS) or an email address. */
export function contactFor(to: string): NewContact {
  if (to === 'push') return { channel: 'push' };
  return to.startsWith('+')
    ? { channel: 'sms', address: to }
    : { channel: 'email', address: to };
}

function devicePath(guest: string): string {
  return `/simulator/guests/${encodeURIComponent(guest)}`;
}

function inboxPath(address: string): string {
  return `/simulator/inboxes/${encodeURIComponent(address)}`;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/** Small seeded PRNG (mulberry32), so "random" failures repeat exactly. */
export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
