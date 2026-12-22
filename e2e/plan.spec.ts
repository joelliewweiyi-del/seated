import { expect, test, type Browser, type Page } from '@playwright/test';

// Dinner picks (plan.tsx): tick places on Your list, share the ?plan= link, and friends heart them. The demo server runs
// the real supabase/schema.sql in PGlite, so nothing touches the real project. Two friends share one connection (one
// X-Forwarded-For) on purpose: a heart counts per device, so both count.
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/screens/map-${name}.png` });
const WIFI = `10.9.${Date.now() % 250}.7`;

async function friend(browser: Browser, saved: string[] = [], phone = false): Promise<Page> {
  const ctx = await browser.newContext({
    extraHTTPHeaders: { 'x-forwarded-for': WIFI },
    ...(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}),
  });
  await ctx.addInitScript((ids) => {
    localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
    localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
    localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
    if (ids.length && !localStorage.getItem('seated.map.saved')) localStorage.setItem('seated.map.saved', JSON.stringify({ ids }));
    // No share sheet in a test: the link goes to the clipboard, recorded here.
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void ((window as unknown as { __copied: string }).__copied = t) }, configurable: true });
  }, saved);
  return ctx.newPage();
}

const pill = (page: Page, name: string) => page.locator('.rows li', { has: page.locator('.nm', { hasText: name }) }).locator('.vote-pill');

test('a 3-place plan from My list: two devices on one Wi-Fi heart the same place and it reads 2; Book stays', async ({ browser, request }) => {
  const data = (await (await request.get('/map/data.json')).json()) as { restaurants: Array<{ id: string; name: string; d: string; readable: boolean }> };
  const open = data.restaurants.filter((r) => r.d[0] === 'o' && r.readable).slice(0, 3);
  expect(open).toHaveLength(3);
  const [first] = open;

  // The maker: Your list, Share picks, tick three, share.
  const a = await friend(browser, open.map((r) => r.id));
  await a.goto('/map/?lens=mine');
  await expect(a.locator('.chip.lens')).toHaveText('My list');
  await expect(a.locator('.vote-pill')).toHaveCount(0); // hearts only on a plan
  await a.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = a.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Share picks' }).click();
  const share = dialog.getByRole('button', { name: "Share tonight's picks" });
  await dialog.getByRole('button', { name: `Pick ${open[0]!.name}` }).click();
  await expect(share).toBeDisabled(); // one is not a plan
  for (const r of open.slice(1)) await dialog.getByRole('button', { name: `Pick ${r.name}` }).click();
  await share.click();
  await expect(dialog).toHaveCount(0);
  await expect(a.locator('.chip.lens')).toHaveText('Dinner picks');
  await expect(a.locator('.plan-bar')).toContainText('Link copied.');
  const link = await a.locator('.plan-link').inputValue();
  expect(link).toMatch(/\/map\/\?plan=[0-9a-hjkmnp-tv-z]{8}$/);
  expect(await a.evaluate(() => (window as unknown as { __copied: string }).__copied)).toBe(link);
  await expect(a).toHaveURL(/[?&]plan=/);
  await expect(a.locator('.rows .nm')).toHaveCount(3);
  await shot(a, 'plan-01-made');

  // The maker hearts the first place.
  await pill(a, first!.name).click();
  await expect(pill(a, first!.name)).toHaveText('♥ 1');
  await expect(pill(a, first!.name)).toHaveAttribute('aria-pressed', 'true');

  // A friend on the same Wi-Fi, another device: sees the count, hearts it too.
  const b = await friend(browser);
  await b.goto(link.replace(/^https?:\/\/[^/]+/, ''));
  await expect(b.locator('.chip.lens')).toHaveText('Dinner picks');
  await expect(b.locator('.rows .nm')).toHaveCount(3);
  await expect(pill(b, first!.name)).toHaveText('♡ 1');
  await pill(b, first!.name).click();
  await expect(pill(b, first!.name)).toHaveText('♥ 2');
  // Availability and Book are untouched: the row keeps its badge, the card its Book link.
  await expect(b.locator('.rows li', { has: b.locator('.nm', { hasText: first!.name }) }).locator('.badge')).toBeVisible();
  await b.locator('.rows .row', { hasText: first!.name }).click();
  await expect(b.locator('.card').getByRole('link', { name: /Book|Booking page/ }).first()).toHaveAttribute('href', /^https?:/);
  await expect(b.locator('.card .vote-pill')).toHaveText('♥ 2');
  await shot(b, 'plan-02-friend-card');

  // The maker sees both hearts after a reload; taking theirs off leaves 1.
  await a.reload();
  await expect(pill(a, first!.name)).toHaveText('♥ 2');
  await pill(a, first!.name).click();
  await expect(pill(a, first!.name)).toHaveText('♡ 1');

  // ✕ leaves the plan: every restaurant, no hearts, no ?plan= in the link.
  await a.locator('.chip.all').click();
  await expect(a.locator('.chip.lens')).toHaveText('All places');
  await expect(a.locator('.vote-pill')).toHaveCount(0);
  await expect(a).not.toHaveURL(/plan=/);

  // On a phone the plan fits: nothing wider than the screen, the heart and Book in sight on the small card.
  const c = await friend(browser, [], true);
  await c.goto(link.replace(/^https?:\/\/[^/]+/, ''));
  await expect(c.locator('.chip.lens')).toHaveText('Dinner picks');
  expect(await c.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await c.locator('.list-head .row').click();
  await expect(pill(c, first!.name)).toBeInViewport();
  const box = (await pill(c, first!.name).boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.height).toBeGreaterThanOrEqual(30);
  await shot(c, 'plan-03-phone-list');
  await c.locator('.rows .row', { hasText: first!.name }).click();
  const mini = c.locator('.card.mini');
  await expect(mini.locator('.vote-pill')).toBeInViewport();
  await expect(mini.getByRole('link', { name: /Book|Booking page/ }).first()).toBeInViewport();
  await mini.locator('.vote-pill').click();
  await expect(mini.locator('.vote-pill')).toHaveText('♥ 2');
  expect(await c.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect((await c.locator('.side').boundingBox())!.height).toBeLessThanOrEqual(844 * 0.25);
  await shot(c, 'plan-04-phone-card');
});

test('a plan link that does not exist says so and shows every restaurant', async ({ browser }) => {
  const page = await friend(browser);
  await page.goto('/map/?plan=zzzzzzzz');
  await expect(page.locator('.plan-bar')).toContainText('This plan does not exist.');
  await expect(page.locator('.chip.lens')).toHaveText('All places');
  await expect(page).not.toHaveURL(/plan=/);
});
