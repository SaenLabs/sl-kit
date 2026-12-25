import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.mjs'],
    testTimeout: 20000,
    // every test process sees no prod machine file unless a test injects one (prod-guard.mjs, 118.12), and has its own
    // temp home: it cannot write the real ~/.saen-kit, ~/.claude or ~/.config/saen-kit, nor can its node children (119.10)
    setupFiles: ['tests/setup/no-machine-file.mjs', 'tests/setup/no-real-home.mjs'],
    // on CI, the real home's three folders are listed before and after the run, and a change fails it (119.10)
    globalSetup: ['tests/setup/real-home-watch.mjs'],
  },
});
