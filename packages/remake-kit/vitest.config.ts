import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // The integration tests start popost, Chrome and the OCR adapter; a describe of a 20 s reference takes about a minute.
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
