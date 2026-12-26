import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    hookTimeout: 30_000, // the first hook in a file may create a Postgres cluster (seatedApiDev.ts): slow on a busy machine
  },
});
