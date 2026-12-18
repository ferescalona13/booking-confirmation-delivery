import { type DynamicModule, Global, Module } from '@nestjs/common';
import { resolve } from 'node:path';
import { InMemoryStateStore } from './in-memory-state-store.js';
import { JsonFileStateStore } from './json-file-state-store.js';
import { StateStore } from './state-store.js';

export interface StorageOptions {
  /** `file` (default) survives restarts; `memory` is for tests and demos. */
  driver?: 'file' | 'memory';
  /** Path of the JSON file for the `file` driver. */
  filePath?: string;
  /** Simulated I/O latency for the `memory` driver. */
  latencyMs?: number;
}

/**
 * Provides the StateStore. Options passed to forRoot win over environment
 * variables: STORAGE_DRIVER, STORAGE_FILE, STORAGE_LATENCY_MS.
 */
@Global()
@Module({})
export class StorageModule {
  static forRoot(options: StorageOptions = {}): DynamicModule {
    return {
      module: StorageModule,
      providers: [
        {
          provide: StateStore,
          // The async factory loads the state before anything can inject the
          // store, so no consumer ever sees it half-initialized.
          useFactory: async (): Promise<StateStore> => {
            const store = createStore(options);
            await store.init();
            return store;
          },
        },
      ],
      exports: [StateStore],
    };
  }
}

function createStore(options: StorageOptions): StateStore {
  const driver = options.driver ?? process.env.STORAGE_DRIVER ?? 'file';
  switch (driver) {
    case 'memory':
      return new InMemoryStateStore(
        options.latencyMs ?? Number(process.env.STORAGE_LATENCY_MS ?? 0),
      );
    case 'file':
      return new JsonFileStateStore(
        resolve(
          options.filePath ?? process.env.STORAGE_FILE ?? 'data/state.json',
        ),
      );
    default:
      throw new Error(
        `Unknown STORAGE_DRIVER "${driver}" (use "file" or "memory")`,
      );
  }
}
