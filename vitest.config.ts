import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    // Default environment is Node. Browser-like tests (SDK, rendering) opt in per file with
    // a `// @vitest-environment happy-dom` comment at the top.
    environment: 'node',
    restoreMocks: true,
  },
});
