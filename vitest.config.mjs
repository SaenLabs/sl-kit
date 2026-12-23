import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.mjs'],
    testTimeout: 20000,
    // every test process sees no prod machine file unless a test injects one (prod-guard.mjs, 118.12)
    setupFiles: ['tests/setup/no-machine-file.mjs'],
  },
});
