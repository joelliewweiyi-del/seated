import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

// The public map on the demo server: fake calendars, no request to any restaurant.
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/screens/map-${name}.png` });

/** Waits until every chunk in view is painted and the camera stands still. */
/** Rows in the list, counting the places folded under "Book on their site (n)". */
async function listed(page: Page): Promise<number> {
  const fold = page.locator('.rows .fold[aria-expanded="false"]');
  const folded = (await fold.count()) ? Number((await fold.innerText()).match(/\((\d+)\)/)![1]) : 0;
  return (await page.locator('.rows .nm').count()) + folded;
}

async function settled(page: Page) {
  await page.waitForFunction(
    () => {
      const m = (window as unknown as { seatedMap?: { pending(): number; target: unknown } }).seatedMap;
      return !!m && m.pending() === 0 && !m.target;
    },
    null,
    { timeout: 30_000 },
  );
}

// The host's one-time nudge would pop up over the map mid-test; it has its own test on a fresh page.
test.beforeEach(({ page }) =>
  page.addInitScript(() => {
    try {
      localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
      // The location card (e2e/near.spec.ts) would sit over the map.
      localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
      // The welcome (choose your character) opens on a first visit; e2e/you.spec.ts covers it.
      if (!localStorage.getItem('seated.map.you')) localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
    } catch {
      /* no storage: the nudge test covers it */
    }
  }),
);

test('the map opens on today with every readable restaurant and a list of who has a table', async ({ page }) => {
  await page.goto('/map/');
  await expect(page.getByRole('heading', { name: 'Seated' })).toBeVisible();
  await expect(page.locator('.daypill')).toHaveText(/^\w+day \d{1,2} \w{3}/);
  await expect(page.locator('.list-head h2')).toHaveText(/^\d+ free$/);
  await expect(page.locator('.dates')).toHaveCount(0); // the day strip opens on demand
  await expect(page.getByRole('button', { name: 'Free only' })).toBeVisible();
  await settled(page);
  await shot(page, '01-home');
});

test('Esra never appears on the map (CLAUDE.md hard rule 2), and the data holds no personal details', async ({ page }) => {
  const res = await page.request.get('/map/data.json');
  const text = await res.text();
  expect(text).not.toContain('"esra"');
  for (const secret of ['demo@example.com', '+31600000000', 'Demo Guest']) expect(text).not.toContain(secret);
  await page.goto('/map/');
  await page.getByLabel('Find a restaurant').fill('esra');
  await expect(page.locator('.hits')).toHaveText('No restaurant matches that.');
  await expect(page.locator('.rows .empty')).toHaveText('No restaurant matches that.');
});

test('picking a restaurant flies to it and opens its card with a link to its own booking page', async ({ page }) => {
  await page.goto('/map/');
  await page.getByLabel('Find a restaurant').fill('Bacalar');
  await page.locator('.hits .row').filter({ hasText: 'Bacalar' }).click(); // the answers under the box; the list is away meanwhile
  const card = page.locator('.card');
  await expect(card.getByRole('heading', { name: 'Bacalar' })).toBeVisible();
  await expect(card.locator('.state b')).toContainText(/:/);
  await expect(card.getByRole('link', { name: /Book|Booking page/ })).toHaveAttribute('href', /^https:\/\//);
  await expect(page).toHaveURL(/[?&]r=bacalar/);
  await settled(page);
  await shot(page, '02-card');
  // The guides' line is plain text, no accent bar at its left (Joel, 27 Nov 2026: "hate this Claude ui giveaway").
  await page.goto('/map/?r=gitane');
  expect(await card.locator('.why').evaluate((e) => getComputedStyle(e).borderLeftWidth)).toBe('0px');
  await settled(page);
  await shot(page, '02b-card-why');
});

test('the card calendar changes the day for the whole map, and the link keeps it', async ({ page }) => {
  await page.goto('/map/?r=bacalar');
  const days = page.locator('.cal-grid button');
  await days.nth(9).click();
  await expect(page).toHaveURL(/[?&]date=\d{4}-\d{2}-\d{2}/);
  const date = new URL(page.url()).searchParams.get('date')!;
  await expect(page.locator('.daypill')).toHaveText(new RegExp(`\\b${Number(date.slice(8))} `));
  await page.goto(`/map/?date=${date}`);
  await expect(page.locator('.daypill')).toHaveText(new RegExp(`\\b${Number(date.slice(8))} `));
});

test('a closed day shows a closed room, and restaurants learn how to opt out', async ({ page }) => {
  // The demo calendar closes every restaurant on Mondays.
  await page.goto('/map/');
  const monday = await page.evaluate(() => {
    const d = new Date();
    d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
    return d.toLocaleDateString('en-CA');
  });
  await page.goto(`/map/?date=${monday}&r=bacalar`);
  await expect(page.locator('.card .state b')).toContainText('closed');
  await settled(page);
  await shot(page, '03-closed');
  await page.getByRole('button', { name: 'How it works' }).click();
  await page.getByRole('button', { name: 'For restaurants' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'For restaurants' })).toBeVisible();
  await expect(dialog).toContainText('off the map within a day');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('on a phone the map, the day bar and the list sheet all fit, and the chrome stays small', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.addInitScript(() => localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true })));
  await page.goto('/map/');
  await expect(page.locator('.daypill')).toBeVisible();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
  // Closed, the top bar, the search and the list sheet together leave at least 78% of the screen to the map (Joel, 6 Nov
  // 2026: 80%; the always-there search bar costs 2 points, Joel, 25 Nov 2026: "very very accessible").
  const chrome = await page.evaluate(() => {
    const h = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().height;
    return h('.top') + h('.side > *') + h('.foot');
  });
  expect(chrome).toBeLessThan(844 * 0.22);
  await settled(page);
  await shot(page, '04-phone-home');
  // The day strip opens from the day, and a picked day closes it again.
  await page.locator('.daypill').click();
  await expect(page.locator('.dates')).toBeVisible();
  await shot(page, '05-phone-days');
  await page.locator('.day').nth(3).click();
  await expect(page.locator('.dates')).toHaveCount(0);
  await page.locator('.list-head .row').click();
  await expect(page.locator('.rows')).toBeVisible();
  await expect(page.locator('.sheet-toggle')).toHaveText('Show map');
  await shot(page, '06a-phone-list');
  // One scroll (Joel, 20 Nov 2026: the rows got two lines of a phone): search and chips scroll away, the count and
  // Show map stay on top, and the rows fill the sheet.
  await page.locator('.list').evaluate((e) => e.scrollBy(0, 400));
  await expect(page.locator('.list-head .row')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.list .chips').first()).not.toBeInViewport(); // the search itself stays up top (Find)
  const shown = await page.locator('.rows li').evaluateAll((els) => {
    const box = document.querySelector('.list')!.getBoundingClientRect();
    return els.filter((e) => { const r = e.getBoundingClientRect(); return r.top >= box.top && r.bottom <= box.bottom; }).length;
  });
  expect(shown).toBeGreaterThanOrEqual(6);
  await shot(page, '06a-phone-list-scrolled');
  await page.locator('.list').evaluate((e) => e.scrollTo(0, 0));
  // The picker fits a phone: one column of lists, nothing wider than the screen.
  await page.locator('.chip.lens').click();
  await expect(page.getByRole('dialog').locator('.choice').first()).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page, '06b-phone-lists');
  await page.keyboard.press('Escape');
  await page.locator('.rows .row').first().click();
  await expect(page.locator('.card h2')).toBeVisible();
  await expect(page.locator('.card').getByRole('link', { name: /Book|Booking page/ })).toBeInViewport();
  // The small card: who, the times and Book, about a fifth of the screen (Joel, 25 Nov 2026: "it still takes up too
  // much real estate ... 40%"). Book stays whole in sight.
  expect((await page.locator('.side').boundingBox())!.height).toBeLessThanOrEqual(844 * 0.25);
  const book = (await page.locator('.card').getByRole('link', { name: /Book|Booking page/ }).boundingBox())!;
  expect(book.y + book.height).toBeLessThanOrEqual(844);
  await expect(page.locator('.card .cal')).toHaveCount(0);
  await settled(page);
  await shot(page, '06-phone-card');
  // More opens the whole card (calendar and all), half the screen as before.
  await page.locator('.card.mini .more').click();
  await expect(page.locator('.card .cal, .card .meta').first()).toBeAttached();
  expect((await page.locator('.side').boundingBox())!.height).toBeLessThanOrEqual(844 * 0.51);
  await shot(page, '06c-phone-card-more');
  await page.close();
});

test('Call sits next to Book with the number from the restaurant own site; without a number there is no Call', async ({ page, browser }) => {
  // Canberk through Joel, 27 Nov 2026: "add a call option next to reserve, they might not see the request so close".
  // One place with a number and one without, whatever the data file holds today.
  await page.route('**/map/data.json', async (route) => {
    const data = await (await route.fetch()).json();
    data.restaurants.find((r: { id: string }) => r.id === 'scheepskameel').phone = '+31203379680';
    data.restaurants.find((r: { id: string }) => r.id === 'bacalar').phone = null;
    route.fulfill({ json: data });
  });
  // Wide: the number is written out, to read and dial; Call is in Book's row, to its right.
  await page.goto('/map/?r=scheepskameel');
  const call = page.locator('.card .actions .call');
  await expect(call).toHaveAttribute('href', 'tel:+31203379680');
  await expect(call).toContainText('020 337 9680');
  const [bookBox, callBox] = [(await page.locator('.card .actions .btn').first().boundingBox())!, (await call.boundingBox())!];
  expect(Math.abs(bookBox.y - callBox.y)).toBeLessThanOrEqual(2);
  expect(callBox.x).toBeGreaterThanOrEqual(bookBox.x + bookBox.width);
  expect(await call.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true); // the number is not cut off
  await settled(page);
  await shot(page, '33-card-call');
  await page.goto('/map/?r=bacalar');
  await expect(page.locator('.card').getByRole('link', { name: /Book|Booking page/ })).toBeVisible();
  await expect(page.locator('.card .call')).toHaveCount(0);

  // Phone: the small card keeps its height; Book and Call share the row, both whole and big enough for a thumb.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.addInitScript(() => {
    localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
    localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
    localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
  });
  await phone.route('**/map/data.json', async (route) => {
    const data = await (await route.fetch()).json();
    data.restaurants.find((r: { id: string }) => r.id === 'scheepskameel').phone = '+31203379680';
    route.fulfill({ json: data });
  });
  await phone.goto('/map/?r=scheepskameel');
  const mini = phone.locator('.card.mini');
  const tap = mini.getByRole('link', { name: 'Call Scheepskameel: 020 337 9680' });
  await expect(tap).toHaveAttribute('href', 'tel:+31203379680');
  const [b, c] = [(await mini.locator('.book').boundingBox())!, (await tap.boundingBox())!];
  expect(Math.abs(b.y - c.y)).toBeLessThanOrEqual(2);
  expect(c.x).toBeGreaterThanOrEqual(b.x + b.width);
  expect(c.x + c.width).toBeLessThanOrEqual(390);
  expect(c.height).toBeGreaterThanOrEqual(44);
  expect(await mini.locator('.book span').evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true); // Book's words stay whole
  expect((await phone.locator('.side').boundingBox())!.height).toBeLessThanOrEqual(844 * 0.25);
  await settled(phone);
  await phone.screenshot({ path: 'test-results/screens/map-33b-phone-card-call.png' });
  await phone.close();
});

// #5: Tebi, Guestplan and Frank open on their own date, so the small card says the day and the time to pick there. The
// worst case for width: a Tebi place with a number (Call takes part of the row) and the last time of the evening picked.
test('on a phone a booking page that cannot be told the date gets its day and time in Book, on one line, and the card stays small', async ({ browser }) => {
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.addInitScript(() => {
    localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
    localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
    localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
  });
  let day = '';
  await phone.route('**/map/data.json', async (route) => {
    const data = await (await route.fetch()).json();
    day = new Date(Date.parse(`${data.start}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10); // tomorrow: no time has gone by
    const r = data.restaurants.find((x: { id: string }) => x.id === 'scheepskameel');
    Object.assign(r, { platform: 'Tebi', readable: true, phone: '+31203379680' });
    r.d = `${r.d[0]}o${r.d.slice(2)}`;
    r.t[day] = ['17:30', '18:00', '18:30', '19:00', '19:30', '20:00', '20:30', '21:00', '21:30'];
    r.book[day] = 'https://live.tebi.co/ecom/reservations/abc';
    route.fulfill({ json: data });
  });
  await phone.goto('/map/');
  await expect(phone.locator('.daypill')).toBeVisible();
  await phone.goto(`/map/?r=scheepskameel&date=${day}`);
  const mini = phone.locator('.card.mini');
  await mini.locator('.time', { hasText: '21:30' }).click();
  const hint = mini.locator('.book small');
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const label = `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}`;
  await expect(hint).toHaveText(`pick ${label}, 21:30 there`);
  await expect(mini.getByRole('link', { name: /^Call Scheepskameel/ })).toBeVisible();
  expect(await hint.evaluate((e) => e.getClientRects().length)).toBe(1); // one line, never two
  expect((await hint.boundingBox())!.height).toBeLessThan(16);
  expect((await phone.locator('.side').boundingBox())!.height).toBeLessThanOrEqual(844 * 0.25);
  await settled(phone);
  await phone.screenshot({ path: 'test-results/screens/map-33c-phone-card-tebi-hint.png' });
  await phone.close();
});

test('picking a free time makes it the one to book: the Book button and its link follow it', async ({ page }) => {
  // One restaurant with two free times today and a Formitable link, which carries the time in minutes.
  await page.route('**/map/data.json', async (route) => {
    // Tomorrow, so no time has gone by yet whenever the test runs.
    const data = await (await route.fetch()).json();
    const day = new Date(Date.parse(`${data.start}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const r = data.restaurants[0];
    r.d = `${r.d[0]}o${r.d.slice(2)}`;
    r.t[day] = ['18:00', '20:30'];
    r.book[day] = `https://widget.formitable.com/side/en/abc12345/book?partysize=2&date=${day}&time=1080`;
    route.fulfill({ json: data });
  });
  await page.goto('/map/');
  const [id, day] = await page.evaluate(async () => {
    const d = await (await fetch('/map/data.json')).json();
    return [d.restaurants[0].id, new Date(Date.parse(`${d.start}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)];
  });
  await page.goto(`/map/?r=${id}&date=${day}`);
  const times = page.locator('.card .time');
  await expect(times).toHaveText(['18:00', '20:30']);
  // The badge on its sign and in the list: first to last free time, never a count ("2 times" read as times booked;
  // Joel, 20 Nov 2026).
  await page.goto(`/map/?lens=all&date=${day}`);
  const span = page.locator('.badge', { hasText: '18:00–20:30' });
  await span.scrollIntoViewIfNeeded();
  await expect(span).toBeVisible();
  await page.screenshot({ path: 'test-results/screens/map-badge-span.png' });
  await page.goto(`/map/?r=${id}&date=${day}`);
  await expect(times.first()).toHaveAttribute('aria-pressed', 'true'); // the first free time until you pick
  await times.nth(1).click();
  await expect(times.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(times.first()).toHaveAttribute('aria-pressed', 'false');
  const book = page.locator('.card').getByRole('link', { name: /^Book 20:30 on/ });
  await expect(book).toHaveAttribute('href', /[?&]time=1230(&|$)/);
});

test('a guide lens: the list keeps its picks, the link keeps the lens, a card names its guides and switches lens', async ({ page }) => {
  // Two guides over the demo data: one picks the first three restaurants, the other only the first.
  await page.route('**/map/data.json', async (route) => {
    const data = await (await route.fetch()).json();
    const guide = (id: string, short: string) => ({ id, name: `${short} list`, short, by: 'x', url: `https://${id}.example/list`, date: '2026-01-01', line: `${short} line in our words.` });
    data.guides = [guide('wide', 'Wide'), guide('one', 'One')];
    data.restaurants.forEach((r: { g: string[] }, i: number) => (r.g = i < 3 ? ['wide'] : []));
    data.restaurants[0].g.push('one');
    route.fulfill({ json: data });
  });
  await page.goto('/map/');
  const names = await page.evaluate(async () => (await (await fetch('/map/data.json')).json()).restaurants.map((r: { name: string }) => r.name));
  // The Lists chip opens the picker: every restaurant first, then each guide, with its picks and how many are free.
  await page.locator('.chip.lens').click();
  const picker = page.getByRole('dialog');
  await expect(picker.getByRole('heading', { name: 'Where shall we eat?' })).toBeVisible();
  await expect(picker.getByRole('list', { name: 'Lists', exact: true }).locator('.choice .nm')).toHaveText(['All places', 'Wide', 'One']);
  // Your own list comes after the guides, under "Your lists".
  await expect(picker.locator('.mine .choice .nm').first()).toHaveText('My list');
  const free = (await page.locator('.list-head h2').innerText()).match(/^(\d+)/)![1];
  await expect(picker.locator('.choice').nth(0)).toContainText(`${free} free · ${names.length} places`);
  await expect(picker.locator('.choice').nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(picker.locator('.choice').nth(1)).toContainText(/\d+ free · 3 picks/);
  await expect(picker.locator('.choice').nth(2)).toContainText(/\d+ free · 1 pick$/);
  // A guide's own line is in the picker, out of the panel (Joel, 23 Nov 2026: the panel needs a serious pass).
  await expect(picker.locator('.choice').nth(1)).toContainText('Wide line in our words.');
  await shot(page, '07-lists');
  await picker.locator('.choice').nth(1).click();
  await expect(picker).toBeHidden();
  await expect(page.locator('.chip.lens')).toHaveText('Wide');
  await expect(page.locator('.rows .nm')).toHaveCount(3);
  for (const n of names.slice(0, 3)) await expect(page.locator('.rows .nm', { hasText: n })).toHaveCount(1);
  await expect(page.locator('.list-head .sum')).toContainText('of 3 Wide picks');
  await expect(page.locator('.list-head')).not.toContainText('Wide line in our words.');
  await expect(page.locator('.lens-line').getByRole('link', { name: /Their list/ })).toHaveAttribute('href', 'https://wide.example/list');
  await expect(page).toHaveURL(/[?&]lens=wide(&|$)/);
  // On the map every sign stays, and only the picks stay bright.
  const bright = () => page.evaluate(() => (window as unknown as { seatedMap: { markers: Array<{ dim: boolean }> } }).seatedMap.markers.filter((m) => !m.dim).length);
  await expect.poll(bright).toBe(3);
  expect(await page.evaluate(() => (window as unknown as { seatedMap: { markers: unknown[] } }).seatedMap.markers.length)).toBe(names.length);
  await settled(page);
  await shot(page, '08-lens');
  // The lens survives a reload from the link; an unknown lens is ignored.
  await page.reload();
  await expect(page.locator('.rows .nm')).toHaveCount(3);
  // The first pick's card names both guides; picking one shows the map through it.
  await page.locator('.rows .row', { hasText: names[0] }).click();
  const guides = page.locator('.card .guides');
  await expect(guides).toHaveText('In Wide · One');
  await guides.getByRole('button', { name: 'One' }).click();
  await expect(page.locator('.rows .nm')).toHaveCount(1);
  await expect(page).toHaveURL(/[?&]lens=one(&|$)/);
  await page.locator('.chip.lens').click();
  await page.getByRole('dialog').locator('.choice', { hasText: 'All places' }).click();
  await expect.poll(() => listed(page)).toBe(names.length);
  expect(new URL(page.url()).searchParams.get('lens')).toBeNull(); // every restaurant is the default: no lens in the link
  await page.goto('/map/?lens=nobody');
  await expect.poll(() => listed(page)).toBe(names.length);
});

test('the keyboard reaches the list past the date strip in a few steps, and arrow keys change the day', async ({ page }) => {
  await page.goto('/map/');
  await expect(page.locator('.list-head h2')).toBeVisible();
  // The day, the next day, Today, Fri, Sat (and New Year's Eve in December), How it works, You, the search, Showing, then the list.
  let reached = false;
  for (let i = 0; i < 12 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => !!document.activeElement?.closest('.list'));
  }
  expect(reached).toBe(true);
  await page.locator('.daypill').click();
  const before = await page.locator('.day[aria-pressed="true"]').getAttribute('aria-label');
  await page.locator('.day[aria-pressed="true"]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.day[aria-pressed="true"]')).not.toHaveAttribute('aria-label', before!);
  await expect(page.locator('.day[aria-pressed="true"]')).toBeFocused();
});

test('a card offers a mail link to report something wrong, named after the restaurant, when a contact is set', async ({ page }) => {
  await page.goto('/map/');
  await page.locator('.rows .row').first().click();
  const name = (await page.locator('.card h2').innerText()).trim();
  const link = page.locator('.card').getByRole('link', { name: 'Tell us' });
  // The e2e build has no VITE_MAP_CONTACT: then there is no link at all, never an empty mailto.
  if (!process.env.VITE_MAP_CONTACT) {
    await expect(link).toHaveCount(0);
    return;
  }
  await expect(link).toHaveAttribute('href', `mailto:${process.env.VITE_MAP_CONTACT}?subject=${encodeURIComponent(`Seated map: ${name}`)}`);
});

test('the picker takes a missing restaurant to a mail addressed to us, and only when a contact is set', async ({ page }) => {
  await page.goto('/map/');
  await page.locator('.chip.lens').click();
  const form = page.locator('.missing');
  // The e2e build may have no VITE_MAP_CONTACT: then there is no form at all, never an empty mailto.
  const contact = process.env.VITE_MAP_CONTACT;
  if (!contact) {
    await expect(form).toHaveCount(0);
    return;
  }
  const send = form.locator('a.btn');
  // Nothing to send until there is a name.
  await expect(send).toHaveAttribute('aria-disabled', 'true');
  await expect(send).not.toHaveAttribute('href');
  await form.getByLabel('Restaurant', { exact: true }).fill(' Café Test & Co ');
  await form.getByLabel(/Area or website/).fill('De Pijp');
  await expect(send).toHaveAttribute(
    'href',
    `mailto:${contact}?subject=${encodeURIComponent('Seated: please add Café Test & Co')}&body=${encodeURIComponent('Please add: Café Test & Co\nWhere: De Pijp\n\nSent from seated.food')}`,
  );
  // Leaving the page for a mail app is the browser's business; the thanks shows the address in case nothing opens.
  await send.evaluate((a) => a.addEventListener('click', (e) => e.preventDefault(), { once: true }));
  await send.click();
  await expect(form.locator('.sent')).toContainText(contact);
  await shot(page, '09-lists-missing');
});

test('once per device, a visitor who came by a link gets a nudge from the host a few seconds in, and Show me opens the characters', async ({ browser }) => {
  const page = await browser.newPage(); // no beforeEach here: a device that has never seen the nudge
  await page.addInitScript(() => localStorage.setItem('seated.map.where', JSON.stringify({ asked: true })));
  await page.clock.install();
  // A link (here to a lens) skips the welcome, so the nudge offers it later.
  await page.goto('/map/?lens=nobody');
  await expect(page.locator('.list-head h2')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.nudge')).toHaveCount(0);
  await page.clock.fastForward(6500);
  const nudge = page.locator('.nudge');
  await expect(nudge).toBeVisible();
  // It fades in over a quarter second; the screenshot waits for that.
  await nudge.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await expect(nudge).toHaveCSS('opacity', '1');
  await shot(page, '10-nudge');
  await nudge.getByRole('button', { name: 'Show me' }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Choose your character' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  // Seen once, never again on this device.
  await page.reload();
  await expect(page.locator('.list-head h2')).toBeVisible();
  await page.clock.fastForward(10_000);
  await expect(page.locator('.nudge')).toHaveCount(0);
  await page.close();
});

test('Noord is drawn at far, mid and near zooms and across the IJ seam, with fog only on a thin rim of the art', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const failed: string[] = [];
  page.on('response', r => { if (/\/(ours|sez)\/.*\.png/.test(r.url()) && !r.ok()) failed.push(r.url()); });
  await page.goto('/map/?art=sez&r=bacalar'); // his art with our Noord (ours is the default since 19 Nov 2026)
  await settled(page);
  await expect(page.locator('.card')).not.toContainText('Outside the drawn city');
  await page.keyboard.press('Escape');
  for (const [name, lat, lng, z] of [
    ['far', 52.391508, 4.904063, 0.125],
    ['mid', 52.391508, 4.904063, 0.5],
    ['near', 52.391508, 4.904063, 1],
    ['seam', 52.3838, 4.9025, 0.5],
  ] as const) {
    await page.evaluate(({ name, lat, lng, z }) => {
      const view = (window as unknown as { seatedMap: {
        world: { covers(lat: number, lng: number): boolean; project(lat: number, lng: number): { x: number; y: number } };
        setHome(x: number, y: number, z: number): void;
      } }).seatedMap;
      if (!view.world.covers(lat, lng)) throw new Error('Noord view is outside the art');
      const p = view.world.project(lat, lng);
      view.setHome(p.x + (name === 'near' ? 200 : 0), p.y + (name === 'near' ? -60 : 0), z);
    }, { name, lat, lng, z });
    await page.waitForTimeout(100); // let the requested frame discover its visible tiles
    await settled(page);
    expect(await page.locator('canvas').first().evaluate(c => (c as HTMLCanvasElement).getContext('2d')!.imageSmoothingEnabled)).toBe(false);
    expect(await page.evaluate(() => (window as unknown as { seatedMap: { cam: { z: number } } }).seatedMap.cam.z)).toBe(z);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    if (name === 'far') {
      // Independent screen-space oracle: compose only the two overview alpha images at the camera transform.
      // The old overlay hid occupied pixels here; test the actual final framebuffer, not just its mask helper.
      const fogOverArt = await page.evaluate(() => {
        const view = (window as unknown as { seatedMap: {
          cam: {x:number;y:number;z:number};
          canvas: HTMLCanvasElement;
          overview: {img:HTMLImageElement}; oursOverview: {img:HTMLImageElement};
          world: {width:number;height:number;ours:{levels:Array<{x:number;y:number;w:number;h:number;k:number}>}};
        } }).seatedMap;
        const {canvas,cam,world} = view, rect = canvas.getBoundingClientRect();
        const dpr = canvas.width / rect.width, mask = document.createElement('canvas');
        mask.width=canvas.width; mask.height=canvas.height;
        const g=mask.getContext('2d')!; g.setTransform(dpr,0,0,dpr,0,0); g.imageSmoothingEnabled=false;
        const x=(n:number)=>Math.round((n-cam.x)*cam.z+rect.width/2), y=(n:number)=>Math.round((n-cam.y)*cam.z+rect.height/2);
        const ext=world.ours.levels[2]!;
        g.drawImage(view.oursOverview.img,x(ext.x/ext.k),y(ext.y/ext.k),Math.round(ext.w/ext.k*cam.z),Math.round(ext.h/ext.k*cam.z));
        g.drawImage(view.overview.img,x(0),y(0),Math.round(world.width*cam.z),Math.round(world.height*cam.z));
        const alpha=g.getImageData(0,0,mask.width,mask.height).data;
        const actual=canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data;
        const fog=new Set(['168,164,188','187,183,203','206,203,218','227,225,234']);
        let overlap=0, art=0;
        for(let i=0;i<alpha.length;i+=4) if(alpha[i+3]===255) { art++; if(fog.has(`${actual[i]},${actual[i+1]},${actual[i+2]}`)) overlap++; }
        return { overlap, art };
      });
      // Fog lies over the edge of the art in a ragged band (8 Nov 2026), never over more than a thin rim of it.
      expect(fogOverArt.art).toBeGreaterThan(100_000);
      expect(fogOverArt.overlap / fogOverArt.art).toBeLessThan(0.1);
    }
    await shot(page, `noord-${name}`);
  }
  expect(failed).toEqual([]);
});

test('restaurants that stood on fog (15 Nov 2026) stand on drawn city, at mid and near zoom', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const failed: string[] = [];
  page.on('response', r => { if (/\/(ours|sez)\/.*\.png/.test(r.url()) && !r.ok()) failed.push(r.url()); });
  for (const [id, lat, lng] of [['toet', 52.342644, 4.89258], ['showw', 52.337398, 4.892941], ['hotel-de-goudfazant', 52.384539, 4.928246]] as const) {
    await page.goto(`/map/?art=sez&r=${id}`);
    await settled(page);
    await expect(page.locator('.card')).not.toContainText('Outside the drawn city');
    await page.keyboard.press('Escape');
    for (const [name, z] of [['mid', 0.5], ['near', 1]] as const) {
      await page.evaluate(({ lat, lng, z }) => {
        const view = (window as unknown as { seatedMap: {
          world: { covers(lat: number, lng: number): boolean; project(lat: number, lng: number): { x: number; y: number } };
          setHome(x: number, y: number, z: number): void;
        } }).seatedMap;
        if (!view.world.covers(lat, lng)) throw new Error('restaurant stands outside the drawn city');
        const p = view.world.project(lat, lng);
        view.setHome(p.x, p.y, z);
      }, { lat, lng, z });
      await page.waitForTimeout(100); // let the requested frame discover its visible tiles
      await settled(page);
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.screenshot({ path: `test-results/screens/fog-${id}-${name}.png` });
    }
  }
  expect(failed).toEqual([]);
});

test("a critic's list is off until the critic says yes: no list, no score on the card, and an old link shows every place (Joel, 28 Nov 2026)", async ({ page }) => {
  await page.goto('/map/?r=choux');
  const card = page.locator('.card');
  await expect(card).toContainText('Choux'); // the restaurant itself stays
  await expect(card).not.toContainText('critics');
  await expect(card.locator('a.note')).toHaveCount(0);
  await expect(card.locator('a[href*="parool"]')).toHaveCount(0);
  await page.goto('/map/?lens=mara-grimm');
  await expect(page.locator('.chip.lens')).toContainText('All places');
  await page.locator('.chip.lens').click();
  await expect(page.getByRole('list', { name: 'Lists', exact: true })).not.toContainText(/critics|Parool/);
});

test('far out, the art below a cut-off overview still draws, not fog (Joel, 17 Nov 2026: a straight line, fog below)', async ({ page, browser }) => {
  // The share of fog-coloured pixels in the lower half of the map, at zoom 0.1 over the middle of his art, once everything has loaded.
  const fogShare = (p: typeof page) => p.evaluate(() => {
    type V = { cam: { x: number; y: number; z: number }; target?: { x: number; y: number; z: number }; dirty: boolean; waiting: number; ctx: CanvasRenderingContext2D; canvas: HTMLCanvasElement; overview: { ok: boolean } };
    const v = (window as unknown as { seatedMap: V }).seatedMap;
    for (const c of [v.cam, v.target]) if (c) Object.assign(c, { x: 8576, y: 5888, z: 0.1 });
    v.dirty = true;
    return new Promise<number>((done) => setTimeout(() => {
      if (!v.overview.ok || v.waiting > 0) return done(-1);
      const { width, height } = v.canvas;
      const d = v.ctx.getImageData(0, Math.round(height * 0.5), Math.round(width * 0.6), Math.round(height * 0.35)).data;
      const fog = ['#a8a4bc', '#bbb7cb', '#cecbda', '#e3e1ea'].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (fog.some((f) => Math.abs(f[0]! - d[i]!) + Math.abs(f[1]! - d[i + 1]!) + Math.abs(f[2]! - d[i + 2]!) < 12)) n++;
      done(n / (d.length / 4));
    }, 400));
  });
  const settled = async (p: typeof page) => {
    await p.goto('/map/?art=sez');
    await expect(p.locator('.list-head h2')).toBeVisible();
    await expect.poll(() => fogShare(p), { timeout: 20_000 }).toBeGreaterThanOrEqual(0);
    return fogShare(p);
  };
  const whole = await settled(page);
  // Every copy of the overview arrives cut short, as on Joel's Windows screen, where it showed only its top part.
  const cut = await browser.newPage({ viewport: page.viewportSize()! });
  await cut.route(/\/sez\/\d+\/2\.png/, async (route) => {
    const res = await route.fetch();
    const body = await res.body();
    await route.fulfill({ response: res, body: body.subarray(0, Math.floor(body.length * 0.15)) });
  });
  const share = await settled(cut);
  await cut.screenshot({ path: 'test-results/screens/map-overview-cut-far.png' });
  expect(share).toBeLessThan(whole + 0.05);
  await cut.close();
});

test('a city overview cut short is fetched again past the cache, and fog is built only from a whole one (17 Nov 2026)', async ({ page }) => {
  const asked: string[] = [];
  await page.route(/\/sez\/\d+\/2\.png/, async (route) => {
    asked.push(route.request().url());
    const res = await route.fetch();
    const body = await res.body();
    // The first copy is cut short, as a dropped download is; the second is whole.
    await route.fulfill({ response: res, body: asked.length === 1 ? body.subarray(0, Math.floor(body.length * 0.4)) : body });
  });
  await page.goto('/map/?art=sez');
  await expect(page.locator('.list-head h2')).toBeVisible();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).toContain('fresh=');
  await expect.poll(() => page.evaluate(() => {
    const v = (window as unknown as { seatedMap: { overview: { ok: boolean; alpha?: Uint8Array | null } } }).seatedMap;
    return v.overview.ok && !!v.overview.alpha;
  })).toBe(true);
});

test('MICHELIN stars and Bibs are red marks of their own: on the signs, on the pins zoomed out, and in the list', async ({ page }) => {
  await page.goto('/map/');
  await expect(page.locator('.list-head h2')).toBeVisible();
  // MICHELIN red (#b8322a) is used for nothing else on the canvas.
  const red = () =>
    page.locator('canvas').evaluate((c: HTMLCanvasElement) => {
      const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
      let n = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] === 0xb8 && data[i + 1] === 0x32 && data[i + 2] === 0x2a) n++;
      return n;
    });
  await expect.poll(red, { timeout: 5000 }).toBeGreaterThan(200);
  await page.screenshot({ path: 'test-results/screens/map-24-michelin-signs.png' });
  // Zoomed far out, signs shrink to pins and the red tag stays.
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Zoom out' }).click();
  await expect.poll(red, { timeout: 5000 }).toBeGreaterThan(20);
  await page.screenshot({ path: 'test-results/screens/map-25-michelin-pins.png' });
  // In the list: stars white on red, a Bib red on cream.
  const star = page.locator('.rows .mk-michelin:not(.bib)').first();
  await expect(star).toHaveCSS('background-color', 'rgb(184, 50, 42)');
  await expect(star).toHaveCSS('color', 'rgb(255, 255, 255)');
  const bib = page.locator('.rows .mk-michelin.bib').first();
  await expect(bib).toHaveCSS('color', 'rgb(184, 50, 42)');
});

test('badges are readable and "no tables online" never looks like fully booked', async ({ page }) => {
  await page.goto('/map/');
  await expect(page.locator('.list-head h2')).toBeVisible();
  // Dark violet text on every badge (white on green was 2.8:1).
  const badge = page.locator('.rows .badge').first();
  await expect(badge).toHaveCSS('color', 'rgb(43, 39, 51)');
  // The legend, in How this works: "no tables online" is hollow (cream, rose edge); "fully booked" is solid red.
  await expect(page.locator('.list .key')).toHaveCount(0);
  await page.locator('.topbar .about').click();
  const none = page.locator('.key span', { hasText: 'no tables online' }).locator('.swatch');
  const full = page.locator('.key span', { hasText: 'fully booked' }).locator('.swatch');
  await expect(none).toHaveCSS('background-color', 'rgb(255, 250, 240)');
  await expect(full).toHaveCSS('background-color', 'rgb(224, 96, 76)');
});

// Joel, 21 Dec 2026: versioned waves, their notes folded shut inside How this works (data/releases.json).
test("How this works: What's new shows the latest version, folded shut, and opens to every release", async ({ page, browser }) => {
  const releases: { version: string; title: string; notes: string[] }[] = JSON.parse(readFileSync('data/releases.json', 'utf8'));
  const latest = releases[0]!;
  const check = async (p: Page, name: string) => {
    await p.goto('/map/');
    await p.locator('.topbar .about').click();
    const news = p.locator('.dialog .whats-new');
    await expect(news.locator('summary')).toHaveText(`What's new v${latest.version}`);
    await expect(news.locator('li').first()).toBeHidden();
    await news.locator('summary').click();
    await expect(news.locator('section')).toHaveCount(releases.length);
    await expect(news.locator('section').first()).toContainText(latest.title);
    await expect(news.locator('li', { hasText: latest.notes[0]! })).toBeVisible();
    // Nothing in the notes is wider than the dialog.
    const wide = await news.evaluate((el) => [...el.querySelectorAll('*')].filter((c) => c.scrollWidth > c.clientWidth + 1).length);
    expect(wide).toBe(0);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await p.locator('.dialog .btn', { hasText: 'For restaurants' }).scrollIntoViewIfNeeded();
    await p.screenshot({ path: `test-results/screens/map-36${name}-whats-new.png` });
  };
  await check(page, '');
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.addInitScript(() => {
    localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
    localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
    localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
  });
  await check(phone, 'b-phone');
  await phone.close();
});

// Joel, 22 Dec 2026: "you've explained with words instead of UI". At rest it is a picture that fits one screen in 60 words
// or fewer; every fact of the old text is still there, one fold away.
const HOW_SIZES = [
  [1440, 900],
  [1024, 768],
  [390, 844],
] as const;

async function openHow(page: Page, url = '/map/') {
  await page.goto(url);
  await expect(page.locator('.list-head h2')).toBeAttached(); // the data is in: the real days, the real "Read … ago"
  await page.locator('.topbar .about').click();
  const dialog = page.getByRole('dialog', { name: 'How this works' });
  await expect(dialog.locator('.key .swatch')).toHaveCount(6);
  await page.evaluate(() => document.fonts.ready);
  return dialog;
}

const measureHow = (dialog: Locator) =>
  dialog.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const seen = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const words: string[] = [];
    while (seen.nextNode()) {
      const parent = seen.currentNode.parentElement!;
      if (!parent.closest('[aria-hidden="true"]') && parent.checkVisibility()) words.push(...(seen.currentNode.textContent!.match(/[\p{L}\d][^\s]*/gu) ?? []));
    }
    // Nothing sticks out of its panel, cut off or over the edge.
    const out = [...el.querySelectorAll('.how-steps > li *, .key *')]
      .filter((c) => !c.closest('.how-map canvas'))
      .filter((c) => {
        const [a, b] = [c.getBoundingClientRect(), c.closest('.how-steps > li, .key')!.getBoundingClientRect()];
        return a.width > 0 && (a.right > b.right || a.left < b.left || a.bottom > b.bottom);
      })
      .map((c) => c.getAttribute('class'));
    return { scroll: el.scrollHeight, client: el.clientHeight, top: box.top, words, out, inside: box.top >= 0 && box.bottom <= innerHeight };
  });

test('How this works: shows the steps with real parts, fits without scrolling, and the folds keep every fact', async ({ page }) => {
  for (const [width, height] of HOW_SIZES) {
    await page.setViewportSize({ width, height });
    const dialog = await openHow(page);
    for (const swatch of await dialog.locator('.key .swatch').all()) await expect(swatch).toBeVisible();
    await expect(dialog.locator('details[open]')).toHaveCount(0);
    const size = await measureHow(dialog);
    console.log(`How this works ${width}x${height}: ${size.scroll}/${size.client} px, ${size.words.length} words`);
    expect(size.scroll).toBeLessThanOrEqual(size.client);
    expect(size.inside).toBe(true);
    expect(size.words.length, size.words.join(' ')).toBeLessThanOrEqual(60);
    expect(size.out).toEqual([]);
    await page.screenshot({ path: `test-results/screens/map-37-how-${width}.png` });

    if (width === 390) {
      // The list bar, the credit and the search bar do not stand out behind the dialog.
      for (const chrome of ['.side', '.foot', '.find-wrap']) await expect(page.locator(chrome)).toBeHidden();
      await expect(page.locator('.topbar')).toBeVisible();
      // On a small phone the steps and the key still end above the fold, and what scrolls ends in a fade.
      await page.setViewportSize({ width, height: 664 });
      await expect(page.locator('.topbar')).toBeHidden(); // its rim stood out above the dialog
      expect(await dialog.evaluate((el) => el.getBoundingClientRect().bottom - el.querySelector('.key')!.getBoundingClientRect().bottom)).toBeGreaterThan(0);
      const fade = dialog.locator('.more-fade');
      await expect(fade).toBeVisible();
      expect(await fade.evaluate((el) => Math.abs(el.getBoundingClientRect().bottom - el.parentElement!.getBoundingClientRect().bottom))).toBeLessThanOrEqual(1);
      await page.screenshot({ path: 'test-results/screens/map-37-how-390x664.png' });
      await dialog.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      await expect(fade).toHaveCount(0);
      await dialog.evaluate((el) => el.scrollTo(0, 0));
      await page.setViewportSize({ width, height });
    }

    const folds = dialog.locator('details');
    await expect(folds).toHaveCount(4);
    const facts = [['Formitable', 'guess the day it opens'], ['3DBAG'], ['Vercel Web Analytics', 'no email, no password'], []];
    for (const [i, texts] of facts.entries()) {
      await folds.nth(i).locator('summary').click();
      await expect(folds.nth(i).locator('.fold-body')).toBeVisible();
      await expect(dialog.locator('details[open]')).toHaveCount(1); // opening one closes the others
      for (const text of texts) await expect(folds.nth(i)).toContainText(text);
      // The dialog grows down: the line you clicked does not run off with the top edge (it jumped 70 px).
      expect(Math.abs((await measureHow(dialog)).top - size.top)).toBeLessThanOrEqual(2);
      if (i === 0) await page.screenshot({ path: `test-results/screens/map-37-how-${width}-open.png` });
    }
    // Deep in the longest fold the way out is still on screen.
    await dialog.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  // The bars are back once the dialog is closed.
  for (const chrome of ['.topbar', '.side', '.foot', '.find-wrap']) await expect(page.locator(chrome)).toBeVisible();
});

test('How this works: works from the keyboard, and gives the focus back when it closes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 }); // the top bar with the opener is hidden while the dialog is open
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/map/');
  const opener = page.locator('.topbar .about');
  const dialog = page.getByRole('dialog');
  for (const from of ['.key button >> nth=4', 'summary >> nth=1', '.close']) {
    await opener.press('Enter');
    await expect(dialog).toBeFocused();
    await dialog.locator(from).focus();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  }

  await opener.press('Enter');
  for (const [i, key] of (['Enter', 'Space'] as const).entries()) {
    const fold = dialog.locator('details').nth(i);
    await fold.locator('summary').press(key);
    await expect(fold).toHaveAttribute('open', '');
    await fold.locator('summary').press(key);
    await expect(fold).not.toHaveAttribute('open');
  }
  // Every control you can reach is seen: not under the head that stays, going forward or back.
  await dialog.locator('summary').first().press('Enter');
  for (const key of ['Tab', 'Shift+Tab'])
    for (let i = 0; i < 9; i++) {
      await page.keyboard.press(key);
      const covered = await dialog.evaluate((el) => {
        const [at, head] = [document.activeElement!, el.querySelector('.dlg-head')!];
        if (!el.contains(at) || at === el || head.contains(at)) return false;
        const box = at.getBoundingClientRect();
        return box.top < head.getBoundingClientRect().bottom - 1 || box.bottom > el.getBoundingClientRect().bottom;
      });
      expect(covered, `${key} ${i + 1}`).toBe(false);
    }
  // The arrow keys belong to the dialog: the map behind it stays where it is.
  const camera = () => page.evaluate(() => { const v = (window as unknown as { seatedMap: { cam: object; target: object | null } }).seatedMap; return JSON.stringify([v.cam, v.target]); });
  const before = await camera();
  for (const key of ['ArrowDown', 'ArrowRight', '+']) await page.keyboard.press(key);
  expect(await camera()).toBe(before);
  expect(await dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0); // the candles are still
});

test('How this works: a status without a label has its badge in the middle of its button', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const dialog = await openHow(page);
  for (const name of ['closed', 'unknown']) {
    const [button, badge] = [dialog.locator('.key').getByRole('button', { name, exact: true }), dialog.locator('.key .swatch', { hasText: name })];
    const [a, b] = [(await button.boundingBox())!, (await badge.boundingBox())!];
    expect(Math.abs(a.x + a.width / 2 - (b.x + b.width / 2)), name).toBeLessThanOrEqual(1.5);
  }
});

test("How this works: sezlab's credit and an older read still fit without scrolling", async ({ page }) => {
  for (const [width, height] of HOW_SIZES) {
    await page.setViewportSize({ width, height });
    const dialog = await openHow(page, '/map/?art=sez');
    await expect(dialog.locator('.dlg-head a[href="https://sezlab.dev/amsterdam"]')).toBeVisible();
    await expect(dialog.locator('.dlg-head a[href="https://github.com/sponsors/sezkus"]')).toBeVisible();
    const size = await measureHow(dialog);
    console.log(`How this works, sez ${width}x${height}: ${size.scroll}/${size.client} px, ${size.words.length} words`);
    expect(size.scroll).toBeLessThanOrEqual(size.client);
    expect(size.words.length, size.words.join(' ')).toBeLessThanOrEqual(60);
  }

  await page.route('**/map/data.json*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), generatedAt: new Date(Date.now() - 14 * 60_000).toISOString() } });
  });
  const dialog = await openHow(page);
  const line = dialog.locator('summary').first();
  await expect(line).toHaveText('Read 14 min ago from 7 calendars');
  expect((await line.boundingBox())!.height).toBeLessThanOrEqual(41); // one line
  const size = await measureHow(dialog);
  console.log(`How this works, read 14 min ago 390x844: ${size.scroll}/${size.client} px, ${size.words.length} words`);
  expect(size.scroll).toBeLessThanOrEqual(size.client);
});

// A status in the key shows that day on step 2's sign and in step 3's card: one next step each, never two.
test('How this works: a status in the key swaps the sign and the outcome, and nothing moves', async ({ page }) => {
  const outcomes = [
    ['fully booked', 'full', 'full', ['Alert me', 'we check about every 15 minutes'], 1],
    ['not bookable yet', 'later', 'opens 14 Jan', ['Calendar opens 14 Jan', 'Alert me'], 1],
    ['closed', 'closed', 'closed', ['Closed that day'], 0],
    ['unknown', 'unknown', 'unknown', ['Booking page on their site'], 1],
    ['no tables online', 'none', 'no tables', ['Try calling or walking in', 'Alert me'], 1],
    ['tables free', 'open', '18:00–21:30', ['19:15', 'Book 19:15 on Tebi'], 1],
  ] as const;
  for (const [width, height] of [...HOW_SIZES, [360, 740], [320, 568]] as const) {
    await page.setViewportSize({ width, height });
    const dialog = await openHow(page);
    const button = (name: string) => dialog.locator('.key').getByRole('button', { name, exact: true });
    const outcome = dialog.locator('.how-outcome');
    const room = () => dialog.locator('.how-room canvas').first().evaluate((c: HTMLCanvasElement) => c.toDataURL());
    // Open is the default, and only the six statuses are buttons: the marks explain, they do nothing.
    await expect(button('tables free')).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.locator('.key button')).toHaveCount(6);
    const heights = () => dialog.evaluate((el) => [el, ...el.querySelectorAll('.how-steps > li')].map((e) => e.getBoundingClientRect().height));
    const before = await heights();
    const rooms = new Set<string>();
    for (const [name, status, badge, texts, actions] of outcomes) {
      await button(name).click();
      await expect(button(name)).toHaveAttribute('aria-pressed', 'true');
      await expect(dialog.locator('.key [aria-pressed="true"]')).toHaveCount(1);
      await expect(dialog.locator('.how-sign .badge')).toHaveText(badge);
      await expect(outcome).toHaveAttribute('data-status', status);
      for (const text of texts) await expect(outcome).toContainText(text);
      await expect(outcome.locator('.btn')).toHaveCount(actions);
      await expect(dialog.getByRole('status')).toContainText(new RegExp(name, 'i')); // the same, read out
      rooms.add(await room());
      expect(await outcome.evaluate((el) => el.scrollHeight - el.clientHeight), `${name} at ${width}: the outcome fits its place`).toBeLessThanOrEqual(0);
      const size = await measureHow(dialog);
      expect(size.out, `${name} at ${width}`).toEqual([]);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), `${name} at ${width}: sideways`).toBeLessThanOrEqual(0);
      expect(await heights(), `${name} at ${width}`).toEqual(before);
    }
    expect(rooms.size).toBe(6); // each status has its own room
  }
});

// Joel, 23 Nov 2026: "that whole side panel ui/ux needs a serious pass". The list name and count share one line,
// the rarer filters sit under More, and places we cannot read fold into one line at the end.
test('the panel: the list and count on one line, rarer filters under More, unreadable places folded', async ({ page }) => {
  await page.route('**/map/data.json', async (route) => {
    const data = await (await route.fetch()).json();
    data.restaurants[0].readable = false;
    data.restaurants[0].d = data.restaurants[0].d.replace(/./g, '?');
    data.restaurants[0].g.push('seated');
    route.fulfill({ json: data });
  });
  await page.goto('/map/?lens=all');
  const top = page.locator('.list-top');
  await expect(page.locator('.find .chip.lens')).toHaveText('All places');
  await expect(top.locator('h2')).toHaveText(/^\d+ free$/);
  await expect(page.locator('.list-head .sum')).toContainText('read ');
  // More opens the second row of filters, and says how many of them are on.
  await expect(page.locator('.chip', { hasText: 'Hard to get' })).toHaveCount(0);
  await page.locator('.chip.more').click();
  await page.locator('.chip', { hasText: 'Hard to get' }).click();
  await expect(page.locator('.chip.more')).toContainText('More · 1');
  await page.locator('.chip', { hasText: 'Hard to get' }).click();
  // The unreadable place is folded: one line with the count, opened with a click.
  const fold = page.locator('.rows .fold');
  await expect(fold).toHaveText(/Book on their site \(\d+\)/);
  const n = Number((await fold.innerText()).match(/\((\d+)\)/)![1]);
  const rows = await page.locator('.rows .row').count();
  await fold.click();
  await expect(page.locator('.rows .row')).toHaveCount(rows + n);
  await expect(page.locator('.rows .fold')).toHaveAttribute('aria-expanded', 'true');
  // A search shows every match, folded or not.
  await page.locator('.rows .fold').click();
  await page.locator('.search').fill(await page.evaluate(async () => (await (await fetch('/map/data.json')).json()).restaurants[0].name));
  await expect(page.locator('.rows .fold')).toHaveCount(0);
  await expect(page.locator('.rows .row')).not.toHaveCount(0);
});

// Joel, 25 Nov 2026, from a first visitor: "The standard should just be showing everything", "she didn't even know which
// version of the map she was looking at", "she wanted everything to be searched", "the profile needs to be easily changed".
test('the map opens on every restaurant; Showing names the list, ✕ goes back to all, and the search looks everywhere', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true })));
  await page.goto('/map/');
  const all = await page.evaluate(async () => (await (await fetch('/map/data.json')).json()).restaurants.length);
  await expect(page.locator('.list-head .sum')).toContainText(`of ${all} restaurants`);
  await expect(page.locator('.find .chip.lens')).toHaveText('All places');
  await expect(page.locator('.find .chip.all')).toHaveCount(0);
  expect(new URL(page.url()).search).toBe(''); // the default needs no link
  // The curated list is one pick away, named in Showing, kept in the link, and ✕ goes back to every restaurant.
  await page.goto('/map/?lens=seated');
  await expect(page.locator('.find .chip.lens')).toHaveText('Seated curated');
  await expect(page.locator('.list-head .sum')).toContainText('Seated curated picks');
  await page.locator('.find .chip.all').click();
  await expect(page.locator('.find .chip.lens')).toHaveText('All places');
  await expect(page.locator('.list-head .sum')).toContainText(`of ${all} restaurants`);
  expect(new URL(page.url()).searchParams.get('lens')).toBeNull();
  // The search looks at every restaurant, also with a list on.
  await page.goto('/map/?lens=seated');
  const outside = await page.evaluate(async () => (await (await fetch('/map/data.json')).json()).restaurants.find((r: { g: string[] }) => !r.g.includes('seated')).name);
  await page.getByLabel('Find a restaurant').fill(outside);
  await expect(page.locator('.rows .nm', { hasText: outside })).toHaveCount(1);
  await settled(page);
  await shot(page, '30-search');
});

// Joel, 27 Nov 2026: "when I click into a restaurant and I search for something, it doesn't show anything. When it does
// show something, it shows on the other side of the screen ... It should be more intuitive below the search box, no?"
for (const [name, size] of [['a wide screen', { width: 1440, height: 900 }], ['a phone', { width: 390, height: 844 }]] as const) {
  test(`the search answers open right under the search box, also with a card open, on ${name}`, async ({ browser }) => {
    const page = await browser.newPage({ viewport: size, ...(size.width < 900 ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
    await page.addInitScript(() => localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true })));
    await page.goto('/map/?r=bacalar');
    const card = page.locator('.card');
    await expect(card.getByRole('heading', { name: 'Bacalar' })).toBeVisible();
    await expect(page.locator('.hits')).toHaveCount(0);
    // With Bacalar's card open, a search still answers.
    const other = await page.evaluate(async () => (await (await fetch('/map/data.json')).json()).restaurants.find((r: { id: string }) => r.id !== 'bacalar').name);
    const search = page.getByLabel('Find a restaurant');
    const topBefore = (await page.locator('.top').boundingBox())!.height;
    await search.fill(other);
    const hits = page.locator('.hits');
    await expect(hits.locator('.row .nm', { hasText: other }).first()).toBeVisible();
    // Under the box: starts within 12 px of its bottom, at its left edge, and the top bar keeps its height.
    const [box, list] = [(await page.locator('.find').boundingBox())!, (await hits.boundingBox())!];
    expect(list.y - (box.y + box.height)).toBeGreaterThanOrEqual(0);
    expect(list.y - (box.y + box.height)).toBeLessThan(12);
    expect(Math.abs(list.x - box.x)).toBeLessThan(2);
    expect(list.y + list.height).toBeLessThanOrEqual(size.height);
    expect((await page.locator('.top').boundingBox())!.height).toBe(topBefore);
    await settled(page);
    await shot(page, size.width < 900 ? '31b-phone-search-answers' : '31-search-answers');
    // A pick opens that card and puts the answers away; the words stay, and the box opens them again.
    await hits.locator('.row', { hasText: other }).first().click();
    await expect(card.getByRole('heading', { name: other })).toBeVisible();
    await expect(hits).toHaveCount(0);
    await expect(search).toHaveValue(other);
    await search.focus();
    await expect(hits).toBeVisible();
    // Escape closes the answers and leaves the card; a click on the map closes them too.
    await search.press('Escape');
    await expect(hits).toHaveCount(0);
    await expect(card).toBeVisible();
    // On a phone a list's chips leave the box about nine letters, so the hint is one word there (it read "Search: b").
    await page.goto('/map/?lens=seated');
    await expect(search).toHaveAttribute('placeholder', size.width < 900 ? 'Search…' : 'Search: date night, natural wine…');
    // Without a card, a wide screen showed the same rows twice: under the box and in the list at the right (Joel,
    // 27 Nov 2026: yes to hiding the list meanwhile). The list comes back, still searched, when the answers close.
    // A phone keeps its one-line list sheet.
    const side = page.locator('.side');
    await expect(side).toBeVisible();
    await search.fill(other);
    await expect(hits.locator('.row .nm', { hasText: other }).first()).toBeVisible();
    if (size.width < 900) await expect(side).toBeVisible();
    else {
      await expect(side).toBeHidden();
      // The hidden list is no panel: the signs keep the whole width (27 Nov 2026: measured as a panel across the whole
      // screen, it took every sign off the map during a search).
      await expect.poll(() => page.evaluate(() => (window as unknown as { seatedMap: { safe: { right: number } } }).seatedMap.safe.right)).toBe(0);
      await settled(page);
      await shot(page, '31c-search-answers-no-list');
      await search.press('Escape');
      await expect(side).toBeVisible();
      await expect(side.locator('.rows .nm', { hasText: other }).first()).toBeVisible();
    }
    await page.close();
  });
}

// #4b: an empty search box offers a few searches people make, one tap each. Over the map like the answers: the top bar
// keeps its height, and a wide screen keeps its list (the chips repeat nothing in it).
test('an empty search box offers one-tap searches; Escape or a click away closes them, and a tap searches', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/map/');
  const search = page.getByLabel('Find a restaurant');
  const quick = page.getByRole('group', { name: 'Try a search' });
  const side = page.locator('.side');
  await expect(side).toBeVisible();
  const topBefore = (await page.locator('.top').boundingBox())!.height;
  await expect(quick).toHaveCount(0);
  await search.focus();
  await expect(quick).toBeVisible();
  await expect(quick.getByRole('button')).toHaveText(['Tonight', 'Date night', 'Natural wine', 'Tasting menu', 'Walk-in']);
  await expect(page.locator('.hits')).toHaveCount(0);
  await expect(page.locator('.find p')).toHaveCount(0);
  expect((await page.locator('.top').boundingBox())!.height).toBe(topBefore);
  await expect(side).toBeVisible();
  const [box, pop] = [(await page.locator('.find').boundingBox())!, (await quick.boundingBox())!];
  expect(pop.y - (box.y + box.height)).toBeGreaterThanOrEqual(0);
  expect(pop.y - (box.y + box.height)).toBeLessThan(12);
  await shot(page, '34-quick-searches');
  // Escape closes them, nothing else: a card behind stays.
  await search.press('Escape');
  await expect(quick).toHaveCount(0);
  await page.goto('/map/?r=bacalar');
  const bacalar = page.locator('.card').getByRole('heading', { name: 'Bacalar' });
  await expect(bacalar).toBeVisible();
  await search.click();
  await expect(quick).toBeVisible();
  await search.press('Escape');
  await expect(quick).toHaveCount(0);
  await expect(bacalar).toBeVisible();
  // A click on the box opens them again; a click away closes them.
  await search.click();
  await expect(quick).toBeVisible();
  await page.mouse.click(700, 600);
  await expect(quick).toHaveCount(0);
  // A tap searches: the words go in the box and the answers take the chips' place.
  await search.click();
  await quick.getByRole('button', { name: 'Date night' }).click();
  await expect(search).toHaveValue('Date night');
  await expect(quick).toHaveCount(0);
  await expect(page.locator('.hits')).toBeVisible();
});

test('on a phone the one-tap searches fit the screen under the box and leave the chrome as it was', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.addInitScript(() => localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true })));
  await page.goto('/map/');
  const topBefore = (await page.locator('.top').boundingBox())!.height;
  await page.getByLabel('Find a restaurant').focus();
  const quick = page.getByRole('group', { name: 'Try a search' });
  await expect(quick).toBeVisible();
  const pop = (await quick.boundingBox())!;
  expect(pop.x).toBeGreaterThanOrEqual(0);
  expect(pop.x + pop.width).toBeLessThanOrEqual(390);
  expect(pop.height).toBeLessThan(120); // two rows of chips at most
  expect((await page.locator('.top').boundingBox())!.height).toBe(topBefore);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await settled(page);
  await page.screenshot({ path: 'test-results/screens/map-34b-phone-quick-searches.png' });
  await page.close();
});

// #6: the radar's own stats say how fast freed tables go at a place; without enough of them the card keeps its line.
test('the card says how fast freed tables go when the radar saw it, and keeps the general line without', async ({ page }) => {
  await page.route('**/map/data.json', async (route) => {
    const data = await (await route.fetch()).json();
    const r = (id: string) => data.restaurants.find((x: { id: string }) => x.id === id);
    for (const id of ['bacalar', 'scheepskameel', 'zoldering']) r(id).readable = true;
    r('bacalar').goneMin = 12;
    r('scheepskameel').goneMin = 150;
    delete r('zoldering').goneMin; // data from before the field
    route.fulfill({ json: data });
  });
  await page.goto('/map/?r=bacalar');
  await expect(page.locator('.card .seen')).toContainText('freed tables go in ~12 min.');
  await page.goto('/map/?r=scheepskameel');
  await expect(page.locator('.card .seen')).toContainText('freed tables go in ~3 h.');
  await page.goto('/map/?r=zoldering');
  await expect(page.locator('.card .seen')).toContainText('tables can go fast.');
});

// Joel, 27 Nov 2026: "Show an interesting loading UI component, no?" While the AI answer is on its way the host walks
// to a table under the box; "No restaurant matches" waits for the answer, so it is never said too early.
test('while the AI answer is on its way the answers show the host walking to a table; it goes when the answer lands', async ({ page }) => {
  await page.goto('/map/?lens=all');
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/classify?q=*', async (route) => {
    await held;
    await route.fulfill({ json: { q: 'date night', by: 'jev', model: 'jev-1.13.0', matches: [] } });
  });
  await page.getByLabel('Find a restaurant').fill('date night');
  const wait = page.locator('.hits .seeking');
  await expect(wait).toBeVisible();
  await expect(wait).toHaveAttribute('role', 'status');
  await expect(wait.locator('.host')).toBeVisible();
  await expect(page.locator('.hits .empty')).toHaveCount(0); // not known yet
  // It moves: the host stands somewhere else a moment later.
  const x = () => wait.locator('.walk').evaluate((e) => e.getBoundingClientRect().left);
  const first = await x();
  await expect.poll(x).not.toBe(first);
  await shot(page, '32-search-wait');
  release();
  await expect(wait).toHaveCount(0);
  await expect(page.locator('.hits .empty')).toHaveText('No restaurant matches that.');
  // Two letters ask no AI: no wait.
  await page.getByLabel('Find a restaurant').fill('q9');
  await expect(page.locator('.hits .empty')).toBeVisible();
  await expect(wait).toHaveCount(0);
});

test('the AI search: an answer lights its places on the map and in the list, with no status line under the search; a failure keeps the name search', async ({ page }) => {
  await page.goto('/map/?lens=all');
  const ids = await page.evaluate(async () => (await (await fetch('/map/data.json')).json()).restaurants.map((r: { id: string; name: string }) => ({ id: r.id, name: r.name })));
  const [a, b] = [ids[1], ids[4]];
  await page.route('**/api/classify?q=*', (route) =>
    new URL(route.request().url()).searchParams.get('q') === 'sunday brunch'
      ? route.fulfill({ json: { q: 'sunday brunch', by: 'jev', model: 'jev-1.13.0', matches: [{ id: a.id, p: 0.9 }, { id: b.id, p: 0.7 }] } })
      : route.fulfill({ status: 502, json: { error: 'Jev answered 529: busy, try again in a moment. The name search still works.' } }),
  );
  await page.getByLabel('Find a restaurant').fill('Sunday  Brunch');
  for (const n of [a.name, b.name]) await expect(page.locator('.rows .nm', { hasText: n })).toHaveCount(1);
  await expect(page.locator('.rows .row')).toHaveCount(2);
  const bright = () => page.evaluate(() => (window as unknown as { seatedMap: { markers: Array<{ id: string; dim: boolean }> } }).seatedMap.markers.filter((m) => !m.dim).map((m) => m.id).sort());
  await expect.poll(bright).toEqual([a.id, b.id].sort());
  await expect(page.locator('.find p')).toHaveCount(0); // Joel, 27 Nov 2026: "remove all subtext"
  // A failed AI answer leaves the name search: a restaurant's own name still finds it.
  await page.getByLabel('Find a restaurant').fill(a.name);
  await expect(page.locator('.rows .nm', { hasText: a.name })).toHaveCount(1);
  await expect(page.locator('.find p')).toHaveCount(0);
});

// Joel, 19 Nov 2026: "i want north to be north. like google maps". Our art, drawn north up, is the map; sezlab's
// (north-west up) only with ?art=sez. Its images are gitignored; the committed manifest is enough for the projection.
test('the map is north up: due north of the Dam stands straight above it, and the credit names 3DBAG', async ({ page }) => {
  const { readFileSync } = await import('node:fs');
  const { World } = await import('../src/map/world');
  const read = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
  const world = new World(read('src/map/public/sez/manifest.json'), './sez/', read('src/map/public/canal/manifest.json'), './canal/', true);
  const dam = world.project(52.3731, 4.8926);
  const north = world.project(52.3831, 4.8926); // about 1.1 km due north
  const east = world.project(52.3731, 4.9086); // about 1.1 km due east
  expect(north.y).toBeLessThan(dam.y - 100); // up the screen
  expect(Math.abs(north.x - dam.x)).toBeLessThan(Math.abs(north.y - dam.y) * 0.05); // straight up, not north-west
  expect(east.x).toBeGreaterThan(dam.x + 100); // east is to the right
  expect(Math.abs(east.y - dam.y)).toBeLessThan(Math.abs(east.x - dam.x) * 0.6);
  await page.goto('/map/');
  await expect(page.locator('footer.foot')).toContainText('3DBAG');
  expect(new URL(page.url()).searchParams.get('art')).toBeNull(); // the default needs no parameter
});

test("?art=sez shows sezlab's art and stays in the link; an old ?art=ours link opens the default", async ({ page }) => {
  await page.goto('/map/?art=sez');
  await page.getByLabel('Find a restaurant').fill('Bacalar');
  await page.locator('.hits .row').filter({ hasText: 'Bacalar' }).click(); // the answers under the box; the list is away meanwhile
  await expect(page).toHaveURL(/[?&]r=bacalar/);
  await expect(page).toHaveURL(/[?&]art=sez/);
  await expect(page.locator('footer.foot')).toContainText('sezlab');
  await page.goto('/map/?art=ours');
  await expect(page.locator('footer.foot')).toContainText('3DBAG');
});

test('pins too close to tell apart merge into one numbered pin, and a tap on it zooms in there', async ({ page }) => {
  // Four full restaurants a few metres apart: zoomed far out they are pins on one spot.
  await page.route('**/map/data.json', async (route) => {
    const data = await (await route.fetch()).json();
    // Every place full, no stars or hot marks: far out none keeps its name, so no sign stands over the pins.
    for (const r of data.restaurants) {
      r.d = 'f'.repeat(r.d.length);
      r.michelin = null;
      r.hot = null;
    }
    // Four places off the default list (Seated curated): on it, a place keeps its name far out and the name covers the pins.
    const { readFileSync } = await import('node:fs');
    const curated = new Set(JSON.parse(readFileSync('data/map-guides.json', 'utf8')).picks.seated as string[]);
    const off = data.restaurants.filter((r: { id: string }) => !curated.has(r.id)).slice(0, 4);
    expect(off).toHaveLength(4);
    for (const [i, r] of off.entries()) {
      r.lat = 52.3731 + i * 0.00005; // the Dam: mid-screen far out
      r.lng = 4.8926;
    }
    data.restaurants = off; // only these four, so no other sign stands over them
    route.fulfill({ json: data });
  });
  await page.goto('/map/?lens=all');
  await settled(page);
  const canvas = page.locator('canvas.map');
  const clusters = async () => JSON.parse((await canvas.getAttribute('data-clusters')) ?? '[]') as Array<[number, number, number]>;
  const zoom = async () => Number(await canvas.getAttribute('data-zoom'));
  for (let i = 0; i < 6; i++) await page.locator('.zoom button').nth(1).click();
  await expect.poll(zoom).toBe(0.125); // the farthest step, settled
  await expect.poll(async () => (await clusters()).length).toBeGreaterThan(0);
  const [x, y, n] = (await clusters())[0]!;
  expect(n).toBe(4);
  await expect(page.locator('canvas.map')).toHaveCount(1);
  const before = await page.evaluate(() => location.search);
  await page.mouse.click(x, y - 13);
  // One step in, at the pin, and no restaurant opened.
  await expect.poll(zoom).toBe(0.25);
  await expect(page.locator('.card h2')).toHaveCount(0);
  expect(await page.evaluate(() => location.search)).toBe(before);
});

test('Share copies the link, and says what to do when the browser refuses (runtime walk, 19 Nov 2026)', async ({ browser }) => {
  for (const allowed of [true, false]) {
    const ctx = await browser.newContext(allowed ? { permissions: ['clipboard-read', 'clipboard-write'] } : {});
    await ctx.addInitScript((ok) => {
      localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
      localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
      if (!ok) Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) } });
      // A share function that refuses (as in a headless browser): Share falls back to copying.
      Object.defineProperty(navigator, 'share', { value: () => Promise.reject(new DOMException('no target', 'NotAllowedError')) });
    }, allowed);
    const page = await ctx.newPage();
    await page.goto('/map/?r=gitane');
    await page.locator('.card').getByRole('button', { name: 'Share' }).click();
    await expect(page.locator('.card .actions')).toContainText(allowed ? 'Link copied' : 'Copy the address bar');
    if (allowed) expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/[?&]r=gitane&date=/);
    await ctx.close();
  }
});

test('a walk-in place says walk in: no booking button, its website, no calendar (Bon Burger, 20 Nov 2026)', async ({ page }) => {
  await page.route('**/map/data.json', async (route) => {
    const data = await (await route.fetch()).json();
    const r = data.restaurants[0];
    Object.assign(r, { platform: 'walk-in', readable: false, d: '?'.repeat(r.d.length), t: {}, book: {}, site: 'https://example.org/', link: 'https://example.org/' });
    route.fulfill({ json: data });
  });
  await page.goto('/map/');
  const id = await page.evaluate(async () => (await (await fetch('/map/data.json')).json()).restaurants[0].id);
  await page.goto(`/map/?r=${id}&lens=all`);
  const card = page.locator('.card');
  await expect(card).toContainText('Walk-in only: no bookings, just go.');
  await expect(card).not.toContainText('unknown');
  await expect(card).toContainText('It takes no bookings: you walk in.');
  await expect(card.getByRole('link', { name: /Book|Booking page/ })).toHaveCount(0);
  await expect(card.getByRole('link', { name: 'Website' })).toHaveAttribute('href', 'https://example.org/');
  await expect(card.locator('.cal')).toHaveCount(0);
  await shot(page, '30-walk-in-card');
});

// Canberk, Dec 2026: "give a flow where you can put a time (window) and you get whats available". Three free places
// tomorrow: A has a time in the dinner window, B only an earlier one, C is free but its times were never read.
test('a time window: the count, the list groups, the card and the link all follow it', async ({ page }) => {
  let day = '';
  const names: string[] = [];
  await page.route('**/map/data.json', async (route) => {
    const data = await (await route.fetch()).json();
    day = new Date(Date.parse(`${data.start}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10); // tomorrow: no time has gone by
    data.restaurants.forEach((r: { d: string; t: Record<string, string[]>; readable: boolean; name: string; book: Record<string, string> }, i: number) => {
      r.d = `${r.d[0]}${i < 3 ? 'o' : 'f'}${r.d.slice(2)}`;
      delete r.t[day];
      if (i < 3) Object.assign(r, { readable: true });
    });
    data.restaurants[0].t[day] = ['18:00', '20:30'];
    data.restaurants[1].t[day] = ['17:30'];
    names.splice(0, 3, ...data.restaurants.slice(0, 3).map((r: { name: string }) => r.name));
    route.fulfill({ json: data });
  });
  await page.goto('/map/');
  await expect(page.locator('.daypill')).toBeVisible();
  await page.goto(`/map/?date=${day}`);
  await expect(page.locator('.list-head h2')).toHaveText('3 free');
  const chip = page.locator('.list-top .time-chip');
  await expect(chip).toHaveText('Any time ▾');
  await chip.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'When do you want to eat?' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Any time' })).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: /^Dinner/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/[?&]time=1900-2100(&|$)/);
  await expect(chip).toHaveText('19:00–21:00 ▾');
  await expect(chip).toHaveAttribute('data-on', '');
  // Only A is free in the window; B and C stay listed, each under its own head.
  await expect(page.locator('.list-head h2')).toHaveText('1 free');
  await expect(page.locator('.list-head .active')).toContainText('Only: 19:00–21:00');
  const order = await page.locator('.rows .group, .rows .nm').allTextContents();
  expect(order.slice(0, 6)).toEqual(['Free 19:00–21:00', names[0], 'Free, times not read', names[2], 'Free at other times', names[1]]);
  const badge = (n: string) => page.locator('.rows .row', { hasText: n }).locator('.badge');
  await expect(badge(names[0]!)).toHaveText('20:30');
  await expect(badge(names[1]!)).toHaveText('17:30');
  await expect(badge(names[2]!)).toHaveText('free');
  // The signs say the same: A's badge is its time in the window, B's sign recedes.
  const marker = (id: number) => page.evaluate((i) => {
    const m = (window as unknown as { seatedMap: { markers: Array<{ name: string; badge: string; open: boolean; dim: boolean }> } }).seatedMap.markers;
    return m.find((x) => x.name === i)!;
  }, names[id]!);
  expect(await marker(0)).toMatchObject({ badge: '20:30', open: true, dim: false });
  expect(await marker(1)).toMatchObject({ badge: '17:30', open: false, dim: true });
  expect(await marker(2)).toMatchObject({ badge: 'free', open: false, dim: false });
  await settled(page);
  await shot(page, '35c-time-list');
  // Free only keeps the window's matches.
  await page.getByRole('button', { name: 'Free only' }).click();
  await expect(page.locator('.rows .nm')).toHaveText([names[0]!]);
  await page.getByRole('button', { name: 'Free only' }).click();
  // A's card picks its time in the window; the earlier one is lighter, still there.
  await page.locator('.rows .row', { hasText: names[0] }).click();
  const times = page.locator('.card .time');
  await expect(times).toHaveText(['18:00', '20:30']);
  await expect(times.first()).toHaveClass(/\boutside\b/);
  await expect(times.nth(1)).not.toHaveClass(/\boutside\b/);
  await expect(page.locator('.card').getByRole('link', { name: /^Book 20:30 on/ })).toBeVisible();
  await settled(page);
  await shot(page, '35d-time-card');
  // B's card says why: nothing in the window, other times below.
  await page.goto(page.url().replace(/([?&]r=)[^&]+/, `$1${await page.evaluate(async () => (await (await fetch('/map/data.json')).json()).restaurants[1].id)}`));
  await expect(page.locator('.card .state')).toContainText('No table between 19:00 and 21:00; other times below.');
  await expect(page.locator('.card').getByRole('link', { name: /^Book 17:30 on/ })).toBeVisible();
  // A reload keeps the window from the link.
  await page.reload();
  await expect(page).toHaveURL(/[?&]time=1900-2100(&|$)/);
  await page.locator('.card .close').first().click();
  await expect(chip).toHaveText('19:00–21:00 ▾');
  // Show all clears the window with the filters; the link drops it.
  await page.locator('.list-head .active').getByRole('button', { name: 'Show all' }).click();
  await expect(chip).toHaveText('Any time ▾');
  await expect(page.locator('.list-head h2')).toHaveText('3 free');
  await expect.poll(() => new URL(page.url()).searchParams.get('time')).toBeNull();
  // A broken window in a link is ignored.
  await page.goto(`/map/?date=${day}&time=2100-1900`);
  await expect(chip).toHaveText('Any time ▾');
});

test('on a phone a window of your own fits beside the count on one line, and the chrome stays small', async ({ browser }) => {
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.addInitScript(() => {
    localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
    localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
    localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
  });
  await phone.goto('/map/');
  const chip = phone.locator('.list-top .time-chip');
  await chip.click();
  const dialog = phone.getByRole('dialog');
  const [from, to] = [dialog.getByLabel('From'), dialog.getByLabel('To')];
  // From past To pulls To along; To before From pulls From back.
  await from.selectOption('22:00');
  await expect(to).toHaveValue('22:00');
  await to.selectOption('19:30');
  await expect(from).toHaveValue('19:30');
  await to.selectOption('21:30');
  await settled(phone);
  await phone.screenshot({ path: 'test-results/screens/map-35-time-dialog.png' });
  // The five presets wrap inside the dialog: none cut off at its right edge.
  const presets = dialog.locator('.chips');
  const dialogBox = (await dialog.boundingBox())!;
  const buttons = presets.getByRole('button');
  await expect(buttons).toHaveCount(5);
  for (const button of await buttons.all()) {
    const buttonBox = (await button.boundingBox())!;
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width);
  }
  expect(await presets.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Show free tables' }).click();
  await expect(dialog).toBeHidden();
  await expect(phone).toHaveURL(/[?&]time=1930-2130(&|$)/);
  await expect(chip).toHaveText('19:30–21:30 ▾');
  // One row: the count, the window and List share a line, nothing spills out.
  const boxes = await phone.locator('.list-top > *').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width).map((e) => e.getBoundingClientRect()).map((b) => ({ top: b.top, bottom: b.bottom, right: b.right })));
  expect(boxes.length).toBe(3);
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
  await settled(phone);
  await phone.screenshot({ path: 'test-results/screens/map-35b-phone-time.png' });
  await phone.close();
});

test('next-door places both keep a board near in, and a tap on the lower-ranked one opens it (Prinsenstraat, 21 Dec 2026)', async ({ browser }) => {
  // Café de Klepel and Christiaan Smit stand 10.5 world pixels apart: before, one board buried the other's pin.
  type Signs = { boards: Array<[string, number, number, number, number, number]>; pins: Array<[string, number, number]> };
  const ids = ['cafe-de-klepel', 'christiaan-smit'];
  for (const phone of [false, true]) {
    const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
      localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
      localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
    });
    await page.goto('/map/');
    await settled(page);
    const canvas = page.locator('canvas.map');
    const signs = async () => JSON.parse((await canvas.getAttribute('data-signs')) ?? '{"boards":[],"pins":[]}') as Signs;
    for (const z of [2, 4]) {
      await page.evaluate(({ ids, z }) => {
        const view = (window as unknown as { seatedMap: { markers: Array<{ id: string; ax: number; ay: number }>; setHome(x: number, y: number, z: number): void } }).seatedMap;
        const [a, b] = ids.map((id) => view.markers.find((m) => m.id === id)!);
        view.setHome((a!.ax + b!.ax) / 2, (a!.ay + b!.ay) / 2, z);
      }, { ids, z });
      await settled(page);
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const { boards } = await signs();
      const mine = boards.filter(([id]) => ids.includes(id));
      expect(mine.map(([id]) => id).sort(), `z=${z}${phone ? ' phone' : ''}`).toEqual(ids);
      // No two boards on screen overlap.
      for (let i = 0; i < boards.length; i++)
        for (let j = i + 1; j < boards.length; j++) {
          const [, ax, ay, aw, ah] = boards[i]!;
          const [, bx, by, bw, bh] = boards[j]!;
          expect(ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah, `${boards[i]![0]} over ${boards[j]![0]}`).toBe(false);
        }
      if (z === 2) await shot(page, phone ? '37b-prinsenstraat-phone' : '37-prinsenstraat-z2');
      else await shot(page, phone ? '37c-prinsenstraat-phone-z4' : '37a-prinsenstraat-z4');
    }
    // A tap on Christiaan Smit's board opens its card.
    const [, left, top, w, h] = (await signs()).boards.find(([id]) => id === 'christiaan-smit')!;
    const box = (await canvas.boundingBox())!;
    if (phone) await page.touchscreen.tap(box.x + left + w / 2, box.y + top + h / 2);
    else await page.mouse.click(box.x + left + w / 2, box.y + top + h / 2);
    await expect(page.locator('.card h2')).toContainText('Christiaan Smit');
    await page.close();
  }
});
