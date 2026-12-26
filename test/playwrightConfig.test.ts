// Tests run at the same time only because every Playwright worker has a demo server of its own. If two workers shared
// one, or a worker had none, tests would see each other's watches and characters, or fail to connect.
import { afterEach, describe, expect, it, vi } from 'vitest';

// The real package brings its own expect, which does not belong in a vitest process.
vi.mock('@playwright/test', () => ({
  defineConfig: (config: unknown) => config,
  devices: { 'Desktop Chrome': {} },
}));

interface Config {
  workers: number;
  fullyParallel: boolean;
  forbidOnly: boolean;
  use: { baseURL: string };
  webServer: Array<{ command: string; url: string; env: { PORT: string }; reuseExistingServer: boolean }>;
}

async function load(env: { index?: string; ci?: string } = {}): Promise<Config> {
  vi.resetModules();
  vi.stubEnv('TEST_PARALLEL_INDEX', env.index);
  vi.stubEnv('CI', env.ci);
  return (await import('../playwright.config')).default as unknown as Config;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the Playwright config', () => {
  it('gives each worker one server, and no two workers the same one', async () => {
    const { workers, fullyParallel, webServer } = await load();
    expect(fullyParallel).toBe(true);
    expect(workers).toBeGreaterThan(1);
    expect(webServer).toHaveLength(workers);

    const used = new Set<string>();
    for (let i = 0; i < workers; i++) {
      const base = new URL((await load({ index: String(i) })).use.baseURL);
      const own = webServer.filter((s) => new URL(s.url).origin === base.origin);
      expect(own, `servers for worker ${i}`).toHaveLength(1);
      expect(own[0]!.env.PORT).toBe(base.port);
      used.add(base.origin);
    }
    expect(used.size).toBe(workers);
  });

  it('starts only demo servers, and never uses one that already runs', async () => {
    for (const server of (await load()).webServer) {
      expect(server.command).toMatch(/src\/server\/main\.ts --demo$/);
      expect(server.reuseExistingServer).toBe(false);
    }
  });

  it('refuses a leftover test.only in CI, and allows it on a laptop', async () => {
    expect((await load({ ci: 'true' })).forbidOnly).toBe(true);
    expect((await load()).forbidOnly).toBe(false);
  });
});
