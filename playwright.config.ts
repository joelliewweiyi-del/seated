import { defineConfig, devices } from '@playwright/test';

// Runs against the demo server: fake restaurants, in-memory database, no real requests. Every worker has a server of
// its own, so tests that run at the same time never see each other's tables, watches or characters.
const PORT = 4399;
// GitHub's runner has 2 vCPUs: 4 workers with 4 servers starved the touch-scroll test there.
const WORKERS = Number(process.env.PLAYWRIGHT_WORKERS || (process.env.CI ? 2 : 4));
if (!Number.isInteger(WORKERS) || WORKERS < 1) {
  throw new Error(`PLAYWRIGHT_WORKERS is "${process.env.PLAYWRIGHT_WORKERS}": set a whole number of 1 or more, or unset it.`);
}

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  workers: WORKERS,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT + Number(process.env.TEST_PARALLEL_INDEX ?? 0)}`, // set by Playwright in each worker
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: Array.from({ length: WORKERS }, (_, i) => ({
    command: 'npx tsx --disable-warning=ExperimentalWarning src/server/main.ts --demo',
    env: { PORT: String(PORT + i) },
    url: `http://127.0.0.1:${PORT + i}/api/state`,
    reuseExistingServer: false,
    timeout: 60_000,
  })),
});
