import { expect, test, type Browser, type Page } from '@playwright/test';

// "Alert me" on a full day (v1.2.0): shown only where a day can still turn free, never a dead button. The demo server
// answers add_alert from the same SQL in PGlite; the browser's push is mocked, so nothing is ever pushed.
const ID = 'scheepskameel';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

async function visitor(browser: Browser, opts: { phone?: boolean; ua?: string; push?: boolean } = {}): Promise<Page> {
  const ctx = await browser.newContext({
    ...(opts.phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}),
    ...(opts.ua ? { userAgent: opts.ua } : {}),
  });
  await ctx.addInitScript((push) => {
    localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
    localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
    localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
    if (!push) return;
    // A browser that takes pushes, without a real push service.
    const sub = { toJSON: () => ({ endpoint: 'https://push.example/e2e', keys: { p256dh: 'BPe2e', auth: 'authe2e' } }) };
    const reg = { pushManager: { getSubscription: async () => null, subscribe: async () => sub } };
    Object.defineProperty(navigator, 'serviceWorker', { value: { register: async () => reg, ready: Promise.resolve(reg) } });
    Object.defineProperty(window, 'PushManager', { value: function PushManager() {} });
    Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'default', requestPermission: async () => 'granted' } });
  }, opts.push ?? false);
  const page = await ctx.newPage();
  // Day codes set by hand: today full, tomorrow free, the day after closed.
  await page.route('**/map/data.json', async (route) => {
    const data = await (await route.fetch()).json();
    const r = data.restaurants.find((x: { id: string }) => x.id === ID);
    Object.assign(r, { readable: true });
    r.d = `foc${r.d.slice(3)}`;
    route.fulfill({ json: data });
  });
  return page;
}
const day = (page: Page, n: number) =>
  page.evaluate((n) => {
    const d = new Date(Date.now() + n * 86_400_000);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(d);
  }, n);

test('Alert me shows on a full day only: not on a free day, not on a closed day', async ({ browser }) => {
  const page = await visitor(browser, { push: true });
  await page.goto('/map/');
  await expect(page.locator('.daypill')).toBeVisible();
  const card = page.locator('.card');
  await page.goto(`/map/?r=${ID}&date=${await day(page, 0)}`);
  await expect(card.getByRole('button', { name: /Alert me/ })).toBeVisible();
  await expect(card.getByRole('button', { name: /Alert me/ })).toContainText('we check about every 15 minutes');
  await page.screenshot({ path: 'test-results/screens/map-62-alert-card-desktop.png' });
  await page.goto(`/map/?r=${ID}&date=${await day(page, 1)}`);
  await expect(card.locator('h2')).toBeVisible();
  await expect(card.getByRole('button', { name: /Alert/ })).toHaveCount(0);
  await page.goto(`/map/?r=${ID}&date=${await day(page, 2)}`);
  await expect(card.locator('h2')).toBeVisible();
  await expect(card.getByRole('button', { name: /Alert/ })).toHaveCount(0);
  await page.context().close();
});

test('on iPhone Safari outside the Home Screen, Alert me opens the two-step Add to Home Screen sheet', async ({ browser }) => {
  const page = await visitor(browser, { phone: true, ua: IPHONE });
  await page.goto('/map/');
  await page.goto(`/map/?r=${ID}&date=${await day(page, 0)}`);
  const mini = page.locator('.card.mini');
  await mini.getByRole('button', { name: /Alert me/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Add Seated to your Home Screen' });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('.alert-steps li')).toHaveCount(2);
  await expect(sheet).toContainText('about every 15 minutes');
  await page.screenshot({ path: 'test-results/screens/map-60-alert-ios-sheet.png' });
  await sheet.getByRole('button', { name: 'Got it' }).click();
  await expect(sheet).toHaveCount(0);
  // The small card keeps to a quarter of the phone, with Alert me in the Book row.
  expect((await page.locator('.side').boundingBox())!.height).toBeLessThanOrEqual(844 * 0.25);
  await page.context().close();
});

test('in an in-app browser, Alert me says to open Safari or Chrome', async ({ browser }) => {
  const page = await visitor(browser, { phone: true, ua: `${IPHONE} Instagram 300.0` });
  await page.goto('/map/');
  await page.goto(`/map/?r=${ID}&date=${await day(page, 0)}`);
  await page.locator('.card.mini').getByRole('button', { name: /Alert me/ }).click();
  await expect(page.getByRole('dialog', { name: 'Open in Safari or Chrome' })).toBeVisible();
  await page.context().close();
});

test('with push: Alert me subscribes, stays set after a reload, and a second tap removes it', async ({ browser }) => {
  const page = await visitor(browser, { phone: true, push: true });
  await page.goto('/map/');
  const today = await day(page, 0);
  await page.goto(`/map/?r=${ID}&date=${today}`);
  const mini = page.locator('.card.mini');
  const added = page.waitForRequest((r) => r.url().endsWith('/map-api/rpc/add_alert'));
  await mini.getByRole('button', { name: /Alert me/ }).click();
  expect((await added).postDataJSON()).toMatchObject({ p_restaurant: ID, p_date: today, p_party: 2, p_endpoint: 'https://push.example/e2e' });
  const set = mini.getByRole('button', { name: /Alert set ✓/ });
  await expect(set).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: 'test-results/screens/map-61-alert-set.png' });
  expect((await page.locator('.side').boundingBox())!.height).toBeLessThanOrEqual(844 * 0.25);
  // The server has it too: a reload with the local copy wiped shows it set.
  await page.evaluate(() => localStorage.removeItem('seated.map.alerts'));
  await page.reload();
  await expect(set).toBeVisible();
  const removed = page.waitForResponse((r) => r.url().endsWith('/map-api/rpc/remove_alert'));
  await set.click();
  expect(await (await removed).json()).toBe(true);
  await expect(mini.getByRole('button', { name: /Alert me/ })).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await expect(mini.getByRole('button', { name: /Alert me/ })).toBeVisible();
  await page.context().close();
});

test('notifications refused: the button says so and how to fix it', async ({ browser }) => {
  const page = await visitor(browser, { push: true });
  await page.addInitScript(() => Object.defineProperty(window, 'Notification', { value: { permission: 'denied', requestPermission: async () => 'denied' } }));
  await page.goto('/map/');
  await page.goto(`/map/?r=${ID}&date=${await day(page, 0)}`);
  await page.locator('.card').getByRole('button', { name: /Alert me/ }).click();
  await expect(page.locator('.alert-error')).toContainText("Notifications are off for seated.food. Allow them in your browser's site settings");
  await page.context().close();
});
