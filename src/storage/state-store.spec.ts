import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Booking } from '../bookings/booking.entity.js';
import { InMemoryStateStore } from './in-memory-state-store.js';
import { JsonFileStateStore } from './json-file-state-store.js';
import type { StateStore } from './state-store.js';

function booking(code: string, reservationId = `R-${code}`): Booking {
  return {
    code,
    reservationId,
    guest: 'ana@example.com',
    contact: { channel: 'push', address: 'ana@example.com' },
    deliveryId: `d-${code}`,
    createdAt: '2026-12-18T00:00:00.000Z',
  };
}

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'state-store-'));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

const implementations: [string, () => Promise<StateStore>][] = [
  ['InMemoryStateStore', async () => new InMemoryStateStore(2)],
  [
    'JsonFileStateStore',
    async () => new JsonFileStateStore(join(tempDir, 'state.json')),
  ],
];

describe.each(implementations)('%s', (_name, factory) => {
  let store: StateStore;

  beforeEach(async () => {
    store = await factory();
    await store.init();
  });

  it('starts empty', async () => {
    const state = await store.read((s) => s);
    expect(state).toEqual({ bookings: {}, deliveries: {} });
  });

  it('commits an update and returns the writer result', async () => {
    const result = await store.update((draft) => {
      draft.bookings.abc12 = booking('abc12');
      return 'done';
    });

    expect(result).toBe('done');
    expect(await store.read((s) => s.bookings.abc12)).toEqual(booking('abc12'));
  });

  it('returns copies, so callers cannot mutate stored data', async () => {
    await store.update((draft) => {
      draft.bookings.abc12 = booking('abc12');
    });

    const read = await store.read((s) => s.bookings.abc12);
    read!.contact.address = 'changed';
    const written = await store.update((draft) => draft.bookings.abc12);
    written!.contact.address = 'changed';

    expect((await store.read((s) => s.bookings.abc12))!.contact.address).toBe(
      'ana@example.com',
    );
  });

  it('discards every change when the writer throws, and keeps working', async () => {
    await expect(
      store.update((draft) => {
        draft.bookings.abc12 = booking('abc12');
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(await store.read((s) => s.bookings)).toEqual({});

    await store.update((draft) => {
      draft.bookings.def34 = booking('def34');
    });
    expect(Object.keys(await store.read((s) => s.bookings))).toEqual(['def34']);
  });

  it('rejects async writers', async () => {
    await expect(
      store.update(async (draft) => {
        draft.bookings.abc12 = booking('abc12');
      }),
    ).rejects.toThrow('must be synchronous');

    expect(await store.read((s) => s.bookings)).toEqual({});
  });

  it('serializes concurrent updates, so check-then-insert cannot race', async () => {
    // 20 concurrent requests all try to claim the same code.
    const attempts = Array.from({ length: 20 }, (_, i) =>
      store.update((draft) => {
        if (draft.bookings.abc12) return false;
        draft.bookings.abc12 = booking('abc12', `R${i}`);
        return true;
      }),
    );

    const results = await Promise.all(attempts);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await store.read((s) => s.bookings.abc12))!.reservationId).toBe(
      'R0',
    );
  });
});

describe('JsonFileStateStore persistence', () => {
  it('keeps data across restarts', async () => {
    const filePath = join(tempDir, 'nested', 'state.json');
    const first = new JsonFileStateStore(filePath);
    await first.init();
    await first.update((draft) => {
      draft.bookings.abc12 = booking('abc12');
    });

    const restarted = new JsonFileStateStore(filePath);
    await restarted.init();

    expect(await restarted.read((s) => s.bookings.abc12)).toEqual(
      booking('abc12'),
    );
  });

  it('leaves no temp file behind after a write', async () => {
    const store = new JsonFileStateStore(join(tempDir, 'state.json'));
    await store.init();
    await store.update((draft) => {
      draft.bookings.abc12 = booking('abc12');
    });

    expect(await readdir(tempDir)).toEqual(['state.json']);
  });

  it('refuses to start on a corrupted file instead of overwriting it', async () => {
    const filePath = join(tempDir, 'state.json');
    await writeFile(filePath, '{ not json', 'utf8');

    await expect(new JsonFileStateStore(filePath).init()).rejects.toThrow(
      'not valid JSON',
    );
    expect(await readFile(filePath, 'utf8')).toBe('{ not json');
  });

  it('upgrades a version 1 file (push only) and saves it as version 2', async () => {
    const filePath = join(tempDir, 'state.json');
    const v1Booking = {
      code: 'abc12',
      reservationId: 'R1',
      guest: 'ana@example.com',
      deliveryId: 'd-1',
      createdAt: '2026-12-18T00:00:00.000Z',
    };
    const v1Delivery = {
      id: 'd-1',
      bookingCode: 'abc12',
      status: 'PENDING',
      ackToken: 'token',
      attempts: 2,
      nextAttemptAt: '2026-12-18T00:01:00.000Z',
      createdAt: '2026-12-18T00:00:00.000Z',
    };
    await writeFile(
      filePath,
      JSON.stringify({
        version: 1,
        bookings: { abc12: v1Booking },
        deliveries: { 'd-1': v1Delivery },
      }),
      'utf8',
    );

    const store = new JsonFileStateStore(filePath);
    await store.init();
    const push = { channel: 'push', address: 'ana@example.com' };

    expect(await store.read((s) => s)).toEqual({
      bookings: { abc12: { ...v1Booking, contact: push } },
      deliveries: { 'd-1': { ...v1Delivery, contact: push } },
    });

    await store.update(() => {});
    expect(JSON.parse(await readFile(filePath, 'utf8')).version).toBe(2);
  });

  it('refuses to start on a file with an unknown format', async () => {
    const filePath = join(tempDir, 'state.json');
    await writeFile(
      filePath,
      JSON.stringify({ version: 99, bookings: {} }),
      'utf8',
    );

    await expect(new JsonFileStateStore(filePath).init()).rejects.toThrow(
      'unexpected format',
    );
  });
});
