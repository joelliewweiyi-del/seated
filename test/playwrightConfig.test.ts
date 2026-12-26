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

async function load(env: { index?: string; ci?: string; workers?: string } = {}): Promise<Config> {
  vi.resetModules();
  vi.stubEnv('TEST_PARALLEL_INDEX', env.index);
  vi.stubEnv('CI', env.ci);
  vi.stubEnv('PLAYWRIGHT_WORKERS', env.workers);
  return (await import('../playwright.config')).default as unknown as Config;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the Playwright config', () => {
  // 4 workers saturated GitHub's 2-vCPU runner and the touch-scroll test flaked.
  it.each([
    { where: 'on a laptop', env: {}, expected: 4 },
    { where: 'in CI', env: { ci: 'true' }, expected: 2 },
    { where: 'with PLAYWRIGHT_WORKERS set', env: { workers: '3' }, expected: 3 },
    { where: 'with PLAYWRIGHT_WORKERS set in CI', env: { ci: 'true', workers: '1' }, expected: 1 },
  ])('runs $expected workers $where, each with one server that no other worker uses', async ({ env, expected }) => {
    const { workers, fullyParallel, webServer } = await load(env);
    expect(fullyParallel).toBe(true);
    expect(workers).toBe(expected);
    expect(webServer).toHaveLength(workers);

    const used = new Set<string>();
    for (let i = 0; i < workers; i++) {
      const base = new URL((await load({ ...env, index: String(i) })).use.baseURL);
      const own = webServer.filter((s) => new URL(s.url).origin === base.origin);
      expect(own, `servers for worker ${i}`).toHaveLength(1);
      expect(own[0]!.env.PORT).toBe(base.port);
      used.add(base.origin);
    }
    expect(used.size).toBe(workers);
  });

  it.each(['abc', '0', '1.5'])('refuses PLAYWRIGHT_WORKERS=%s instead of starting the wrong number of servers', async (workers) => {
    await expect(load({ workers })).rejects.toThrow(/PLAYWRIGHT_WORKERS/);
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
