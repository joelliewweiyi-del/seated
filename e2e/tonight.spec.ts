import { expect, test, type Browser, type Page } from '@playwright/test';

// Tonight (v1.2.0): one tap under the search box, or a /tonight link (?tonight=1), shows today, Free only, nearest first.
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/screens/map-${name}.png` });
const CHOUX = { latitude: 52.377598, longitude: 4.907225 }; // data/map-places.json, as in near.spec.ts

async function visitor(browser: Browser, opts: { phone?: boolean; welcomed?: boolean } = {}): Promise<Page> {
  const ctx = await browser.newContext({
    geolocation: CHOUX,
    permissions: ['geolocation'],
    reducedMotion: 'reduce',
    ...(opts.phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}),
  });
  await ctx.addInitScript((welcomed) => {
    localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
    if (welcomed) localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
  }, opts.welcomed ?? true);
  return ctx.newPage();
}

async function isTonight(page: Page) {
  await expect(page.getByRole('button', { name: 'Day before' })).toBeDisabled(); // today: the first day there is
  // On a phone the Near me sheet shows rows, not chips (NEAR_SHEET): read the filters as the page keeps them.
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('seated.map.filters') ?? '{}')))
    .toMatchObject({ open: true, near: true });
  await expect(page.locator('.list-head .sum')).toContainText('nearest first');
  await expect(page.locator('.rows li').first()).toContainText('Choux');
  expect(new URL(page.url()).searchParams.get('date')).toBeNull();
}

test('the Tonight chip, first under the search box, sets today, Free only and Near me', async ({ browser }) => {
  const page = await visitor(browser);
  const start = await page.request.get('/map/data.json').then(async (r) => (await r.json()).start as string);
  const [y, m, d] = start.split('-').map(Number) as [number, number, number];
  const tomorrow = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  await page.goto(`/map/?date=${tomorrow}`);
  await expect(page.getByRole('button', { name: 'Day before' })).toBeEnabled();
  await page.locator('.search').click();
  const chips = page.locator('.quick-queries .chip');
  await expect(chips.first()).toHaveText('Tonight');
  await chips.first().click();
  await expect(page.locator('.quick-queries')).toHaveCount(0);
  await expect(page.locator('.search')).toHaveValue('');
  await isTonight(page);
  await expect(page.getByRole('button', { name: 'Free only' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Near me' })).toHaveAttribute('aria-pressed', 'true');
  await shot(page, '40-tonight-chip');
  await page.context().close();
});

for (const phone of [false, true]) {
  test(`a /tonight link skips the welcome and opens Tonight (${phone ? '390 px phone' : 'desktop'})`, async ({ browser }) => {
    const page = await visitor(browser, { phone, welcomed: false }); // a first visit: the welcome would open
    await page.goto('/map/?tonight=1');
    await isTonight(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Tonight runs once: the link drops ?tonight, so a reload does not set it again.
    expect(new URL(page.url()).searchParams.get('tonight')).toBeNull();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(phone ? 390 : 1280);
    if (phone) {
      // The top bar and the search stay as small as ever; the Near me list opens half-height by design (NEAR_SHEET).
      const top = await page.evaluate(() => document.querySelector('.top')!.getBoundingClientRect().height);
      expect(top).toBeLessThan(844 * 0.22);
    }
    await shot(page, `41-tonight-link${phone ? '-phone' : ''}`);
    await page.context().close();
  });
}
