import { setTimeout as sleep } from 'node:timers/promises';
import { type DataState, emptyState, StateStore } from './state-store.js';

/**
 * Keeps state in process memory only. `latencyMs` simulates I/O on every
 * read and write, which helps surface race conditions in tests.
 */
export class InMemoryStateStore extends StateStore {
  constructor(private readonly latencyMs = 0) {
    super();
  }

  protected load(): Promise<DataState> {
    return Promise.resolve(emptyState());
  }

  protected async persist(): Promise<void> {
    await this.simulateIo();
  }

  protected override async beforeRead(): Promise<void> {
    await this.simulateIo();
  }

  private async simulateIo(): Promise<void> {
    if (this.latencyMs > 0) await sleep(this.latencyMs);
  }
}
