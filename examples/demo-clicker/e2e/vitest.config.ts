import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** End-to-end test of the demo game against the real backend: `npm run test:e2e`. */
export default defineConfig({
  test: {
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['*.e2e.ts'],
    environment: 'node',
    testTimeout: 60_000,
    // beforeAll builds the game and deploys it.
    hookTimeout: 180_000,
  },
});
