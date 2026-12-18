import type { Booking } from '../bookings/booking.entity.js';
import type { Delivery } from '../deliveries/delivery.entity.js';

/** Everything the app persists. Keyed maps keep lookups O(1). */
export interface DataState {
  /** Keyed by confirmation code. */
  bookings: Record<string, Booking>;
  /** Keyed by delivery id. */
  deliveries: Record<string, Delivery>;
}

export function emptyState(): DataState {
  return { bookings: {}, deliveries: {} };
}

/**
 * Async store standing in for a database.
 *
 * - `read` runs a synchronous reader against the committed state and returns a
 *   copy of its result, so callers can never mutate stored data by accident.
 * - `update` runs a synchronous writer against a copy of the state. Updates are
 *   queued and run one at a time; the copy only replaces the committed state
 *   after it has been persisted. A writer that throws, or a failed write,
 *   leaves the state untouched. This gives each update all-or-nothing,
 *   serialized semantics, so "check, then insert" inside one writer is safe.
 *
 * Writers must be synchronous: awaiting inside one would let other updates
 * interleave and break the guarantee above, so a Promise result is rejected.
 */
export abstract class StateStore {
  private state: DataState = emptyState();
  private queue: Promise<unknown> = Promise.resolve();

  /** Loads the initial state. Must be awaited before the store is used. */
  async init(): Promise<void> {
    this.state = await this.load();
  }

  async read<T>(reader: (state: Readonly<DataState>) => T): Promise<T> {
    await this.beforeRead();
    return structuredClone(reader(this.state));
  }

  update<T>(writer: (draft: DataState) => T): Promise<T> {
    const run = async (): Promise<T> => {
      const draft = structuredClone(this.state);
      const result = writer(draft);
      if (result instanceof Promise) {
        result.catch(() => undefined);
        throw new TypeError('StateStore.update writers must be synchronous');
      }
      await this.persist(draft);
      this.state = draft;
      return structuredClone(result);
    };
    const next = this.queue.then(run, run);
    // Keep the queue alive after a failure; the caller still sees the error.
    this.queue = next.catch(() => undefined);
    return next;
  }

  protected abstract load(): Promise<DataState>;
  protected abstract persist(state: DataState): Promise<void>;

  protected async beforeRead(): Promise<void> {}
}
