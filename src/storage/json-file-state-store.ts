import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { type DataState, emptyState, StateStore } from './state-store.js';

const FORMAT_VERSION = 1;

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
    if (!isStateFile(parsed)) {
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

function isStateFile(value: unknown): value is StateFile {
  if (typeof value !== 'object' || value === null) return false;
  const file = value as Partial<StateFile>;
  return (
    file.version === FORMAT_VERSION &&
    typeof file.bookings === 'object' &&
    file.bookings !== null &&
    typeof file.deliveries === 'object' &&
    file.deliveries !== null
  );
}
