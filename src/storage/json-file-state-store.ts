import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { type DataState, emptyState, StateStore } from './state-store.js';

/**
 * 2: bookings have a contact (push, SMS or email) besides the `guest`, and
 * each delivery records the contact it goes to. Version 1 files are upgraded
 * when loaded (see migrateFromV1).
 */
const FORMAT_VERSION = 2;

interface StateFile extends DataState {
  version: number;
}

/**
 * Persists the whole state as one JSON file, so bookings and pending
 * deliveries survive a restart.
 *
 * Each write goes to a temp file that is then renamed over the real one. A
 * rename replaces the file in one step, so a crash mid-write leaves the
 * previous version intact rather than a half-written file. Writes are already
 * serialized by StateStore.update, so a single temp file name is safe.
 */
export class JsonFileStateStore extends StateStore {
  constructor(private readonly filePath: string) {
    super();
  }

  protected async load(): Promise<DataState> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return emptyState();
      throw error;
    }
    // A file we can't read is a startup error, never a reason to start empty
    // and overwrite it: that would silently drop undelivered confirmations.
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`State file ${this.filePath} is not valid JSON`);
    }
    if (isStateFile(parsed, 1)) return migrateFromV1(parsed);
    if (!isStateFile(parsed, FORMAT_VERSION)) {
      throw new Error(
        `State file ${this.filePath} has an unexpected format (expected version ${FORMAT_VERSION})`,
      );
    }
    return { bookings: parsed.bookings, deliveries: parsed.deliveries };
  }

  protected async persist(state: DataState): Promise<void> {
    const file: StateFile = { version: FORMAT_VERSION, ...state };
    const tempPath = `${this.filePath}.tmp`;
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(tempPath, JSON.stringify(file, null, 2), 'utf8');
    await rename(tempPath, this.filePath);
  }
}

/**
 * Version 1 only had push, to the device of `booking.guest`. That becomes
 * the push contact, on the booking and on its deliveries. Saved as version 2
 * by the next write.
 */
export function migrateFromV1(file: StateFile): DataState {
  const bookings: DataState['bookings'] = {};
  const deliveries: DataState['deliveries'] = {};
  for (const [code, old] of Object.entries(file.bookings)) {
    bookings[code] = {
      ...old,
      contact: { channel: 'push', address: old.guest },
    };
  }
  for (const [id, delivery] of Object.entries(file.deliveries)) {
    const booking = bookings[delivery.bookingCode];
    deliveries[id] = { ...delivery, contact: booking.contact };
  }
  return { bookings, deliveries };
}

function isStateFile(value: unknown, version: number): value is StateFile {
  if (typeof value !== 'object' || value === null) return false;
  const file = value as Partial<StateFile>;
  return (
    file.version === version &&
    typeof file.bookings === 'object' &&
    file.bookings !== null &&
    typeof file.deliveries === 'object' &&
    file.deliveries !== null
  );
}
