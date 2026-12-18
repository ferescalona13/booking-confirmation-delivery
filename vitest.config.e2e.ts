import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    setupFiles: ['./test/setup.ts'],
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // e2e tests never touch the real data file.
    // The worker is driven by hand (DeliveryWorker.runOnce) for determinism.
    env: { STORAGE_DRIVER: 'memory', DELIVERY_WORKER_ENABLED: 'false' },
  },
});
