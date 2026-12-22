import { expect, test, type Browser } from '@playwright/test';

// Tables for 2 or 4 (Track 1, v1.2.0): the choice sits in the time dialog, rides in the time chip and the link (?p=4),
// and the words follow it. No new chrome: the phone keeps its map.

async function visitor(browser: Browser, phone = false) {
  const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
    localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
    localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
  });
  return page;
}

test('the time dialog switches 2 to 4: the chip, the link, the words and the data follow, and a reload keeps it', async ({ browser }) => {
  const page = await visitor(browser);
  const four = page.waitForRequest((r) => r.url().endsWith('/data-4.json'));
  await page.goto('/map/');
  const chip = page.locator('.list-top .time-chip');
  await expect(chip).toHaveText('Any time ▾');
  await expect(page.locator('.list-head .sum')).toContainText('for two');
  await chip.click();
  const dialog = page.getByRole('dialog');
  const people = dialog.getByRole('group', { name: 'People' });
  await expect(people.getByRole('button', { name: '2 people' })).toHaveAttribute('aria-pressed', 'true');
  await people.getByRole('button', { name: '4 people' }).click();
  await four;
  await expect(people.getByRole('button', { name: '4 people' })).toHaveAttribute('aria-pressed', 'true');
  // The demo fills data-4.json on its first census pass: no "not read yet" note.
  await expect(dialog.locator('.party-note')).toHaveCount(0);
  await dialog.getByRole('button', { name: /^Dinner/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/[?&]p=4(&|$)/);
  await expect(chip).toHaveText('4 · 19:00–21:00 ▾');
  await expect(page.locator('.list-head .sum')).toContainText('for four');
  await page.locator('.rows .row').first().click();
  await expect(page.locator('.card .meta').first()).toContainText('for four people');
  await page.screenshot({ path: 'test-results/screens/map-60-party-four.png' });
  // A reload keeps four.
  await page.reload();
  await expect(page).toHaveURL(/[?&]p=4(&|$)/);
  await expect(page.locator('.card .meta').first()).toContainText('for four people');
  // Back to two: the link drops p.
  await page.locator('.card .close').first().click();
  await chip.click();
  await page.getByRole('dialog').getByRole('group', { name: 'People' }).getByRole('button', { name: '2 people' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('p')).toBeNull();
  await expect(chip).toHaveText('19:00–21:00 ▾');
  await expect(page.locator('.list-head .sum')).toContainText('for two');
  await page.close();
});

test('without data-4.json the page says so and keeps showing tables for two', async ({ browser }) => {
  const page = await visitor(browser);
  await page.route('**/data-4.json', (route) => route.fulfill({ status: 404, body: 'not yet' }));
  await page.goto('/map/?p=4');
  await expect(page.locator('.list-head .sum')).toContainText('for two');
  await page.locator('.list-top .time-chip').click();
  await expect(page.getByRole('dialog').locator('.party-note')).toHaveText('Tables for four are not read yet; showing tables for two.');
  await page.close();
});

test('on a phone the party in the chip keeps one line, no sideways scroll, and the chrome under 22%', async ({ browser }) => {
  const phone = await visitor(browser, true);
  await phone.goto('/map/?p=4&time=1900-2100');
  const chip = phone.locator('.list-top .time-chip');
  await expect(chip).toHaveText('4 · 19:00–21:00 ▾');
  const boxes = await phone.locator('.list-top > *').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width).map((e) => e.getBoundingClientRect()).map((b) => ({ top: b.top, bottom: b.bottom, right: b.right })));
  const mid = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2;
  for (const b of boxes) expect(Math.abs(mid(b) - mid(boxes[0]!))).toBeLessThanOrEqual(4);
  for (const b of boxes) expect(b.right).toBeLessThanOrEqual(390);
  expect(await phone.locator('.list-top').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const chrome = await phone.evaluate(() => {
    const h = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().height;
    return h('.top') + h('.side > *') + h('.foot');
  });
  expect(chrome).toBeLessThan(844 * 0.22);
  await phone.screenshot({ path: 'test-results/screens/map-61-party-phone.png' });
  // The toggle fits inside the dialog.
  await chip.click();
  const dialog = phone.getByRole('dialog');
  const box = (await dialog.boundingBox())!;
  for (const b of await dialog.getByRole('group', { name: 'People' }).getByRole('button').all()) {
    const bb = (await b.boundingBox())!;
    expect(bb.x + bb.width).toBeLessThanOrEqual(box.x + box.width);
  }
  await phone.screenshot({ path: 'test-results/screens/map-62-party-phone-dialog.png' });
  await phone.close();
});
