import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// Friends: one opens the other's ?friend= link, and from then on each sees what the other saved, their tips and the
// night they are down. The demo server runs the real supabase/schema.sql in PGlite, so nothing touches the real project.
// Joel and Noam each have their own browser context and address, as two people on two phones would.
const run = Date.now().toString(36);
let ip = 10;

const SIZES = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];
type Size = (typeof SIZES)[number];
const isPhone = (s: Size) => s.width <= 900;

/** Every tile in view is painted, the camera has arrived and the signs stand. */
const settled = (page: Page) =>
  expect.poll(() => page.evaluate(() => {
    const v = (window as unknown as { seatedMap: { pending(): number; target: unknown; revealing: unknown } }).seatedMap;
    return v.pending() === 0 && !v.target && !v.revealing;
  }), { timeout: 30_000 }).toBe(true);

/** The card, the invite and the dock for the UI review: test-results/screens/v130-r2-<surface>-<width>.png. */
const shot = async (page: Page, name: string, size: Size) => {
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  await page.screenshot({ path: `test-results/screens/v130-r2-${name}-${size.width}.png` });
};

/** One person on one device. `type`: they chose a character in the welcome before; without it this is a first visit. */
async function person(browser: Browser, size: Size, opts: { type?: string; saved?: string[] } = {}): Promise<Page> {
  const ctx = await browser.newContext({
    extraHTTPHeaders: { 'x-forwarded-for': `10.7.${run.length}.${ip++}` },
    viewport: size,
    ...(isPhone(size) ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}),
  });
  await ctx.addInitScript(({ type, saved }) => {
    localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
    localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
    // Only what this device had before: a reload keeps what the page stored since, the key too.
    if (type && !localStorage.getItem('seated.map.you')) localStorage.setItem('seated.map.you', JSON.stringify({ answers: { type }, key: null, welcomed: true }));
    if (saved && !localStorage.getItem('seated.map.saved')) localStorage.setItem('seated.map.saved', JSON.stringify({ ids: saved }));
    // No share sheet in a test: a link goes to the clipboard, recorded here.
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void ((window as unknown as { __copied: string }).__copied = t) }, configurable: true });
  }, opts);
  return ctx.newPage();
}

const dialog = (page: Page) => page.getByRole('dialog');
const dock = (page: Page) => page.locator('.crew');
const strip = (page: Page) => page.locator('.fr-strip');
const copied = (page: Page) => page.evaluate(() => (window as unknown as { __copied: string }).__copied);
const path = (url: string) => url.replace(/^https?:\/\/[^/]+/, '');
const noSideScroll = async (page: Page, size: Size) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);

/** Opens a restaurant's card from the search; on a phone it opens small. */
async function openCard(page: Page, name: string) {
  const search = page.getByLabel('Find a restaurant');
  await search.fill(name);
  await page.locator('.hits .row', { hasText: name }).first().click();
  await expect(page.locator('.card h2')).toHaveText(name);
  await search.fill('');
  await search.press('Escape'); // the quick searches open on an empty box
  await search.blur();
}
async function wholeCard(page: Page, size: Size) {
  if (isPhone(size)) await page.locator('.card.mini .more').click();
  await expect(page.locator('.card .title-actions')).toBeVisible();
}
/** On a phone the whole card keeps its ✕, and the day's state clear of the solid actions that stick over its text. */
async function cardInReach(page: Page) {
  const closeBtn = page.locator('.card').getByRole('button', { name: 'Close', exact: true });
  await expect(closeBtn).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.card .state b')).toContainText('tables free');
  const at = await page.evaluate(() => {
    const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
    const close = box('.card > .close');
    return {
      stateTop: box('.card .state b').top,
      stateBottom: box('.card .state b').bottom,
      sheetTop: box('.card-scroll').top,
      actionsTop: box('.card .actions').top,
      // What a tap on the ✕ reaches.
      hit: document.elementFromPoint(close.left + close.width / 2, close.top + close.height / 2)?.getAttribute('aria-label'),
      actions: getComputedStyle(document.querySelector('.card .actions')!).backgroundColor,
    };
  });
  expect(at.stateTop).toBeGreaterThanOrEqual(at.sheetTop);
  expect(at.stateBottom).toBeLessThanOrEqual(at.actionsTop);
  expect(at.hit).toBe('Close');
  expect(at.actions).toMatch(/^rgb\(/); // no alpha: solid
}
/** The dock on a phone: one row of 44 px at most, and with the top bar and the list bar still under a quarter of the screen. */
async function slimDock(page: Page) {
  const h = await page.evaluate(() => {
    const px = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().height;
    return { crew: px('.crew'), chrome: px('.top') + px('.side > *') + px('.foot') + px('.crew') };
  });
  expect(h.crew).toBeLessThanOrEqual(44);
  expect(h.chrome).toBeLessThan(844 * 0.27); // 22% without the dock (map.spec.ts), and its 44 px
}
const camera = (page: Page) =>
  page.evaluate(() => {
    const v = (window as unknown as { seatedMap: { cam: { x: number; y: number; z: number }; target: { x: number; y: number; z: number } | null } }).seatedMap;
    return v.target ?? v.cam;
  });
const onMap = (page: Page) => page.evaluate(() => (window as unknown as { seatedMap: { hits: Array<{ id: string }> } }).seatedMap.hits.map((h) => h.id));
const closeCard = (page: Page) => page.locator('.card').getByRole('button', { name: 'Close', exact: true }).click();

async function makeCharacter(page: Page, name: string) {
  await page.getByRole('button', { name: 'You', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Make my character' }).click();
  await dialog(page).getByLabel('Name on your lists').fill(name);
  await dialog(page).getByRole('button', { name: 'Save my character' }).click();
  await expect(dialog(page).getByLabel('Your Seated key')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: `You: ${name}` })).toBeVisible();
}

type Place = { id: string; saved: boolean; been: boolean; note: string };
/** What the server holds for this device's character: the sync worked only if it is there, not just on the page. */
async function onServer(page: Page, request: APIRequestContext): Promise<Place[]> {
  const key = await page.evaluate(() => JSON.parse(localStorage.getItem('seated.map.you')!).key as string);
  const res = await request.post('/map-api/rpc/get_me', { data: { p_key: key } });
  const me = (await res.json()) as { saved: Place[] };
  return me.saved.map(({ id, saved, been, note }) => ({ id, saved, been, note })).sort((a, b) => a.id.localeCompare(b.id));
}

test('without a friend nothing of friends shows: no dock, no Friends list, no heads on a card, with or without a character', async ({ browser }) => {
  for (const size of SIZES) {
    const page = await person(browser, size, { type: 'fashion-baddie' });
    await page.goto('/map/?lens=friends'); // even through a link to the lens
    await expect(page.locator('.chip.lens')).toHaveText('All places');
    const nothing = async () => {
      await expect(dock(page)).toHaveCount(0);
      await expect(strip(page)).toHaveCount(0);
      await page.locator('.chip.lens').click();
      await expect(dialog(page).locator('.choice', { hasText: 'My list' })).toBeVisible();
      await expect(dialog(page).locator('.choice', { hasText: 'Friends' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await openCard(page, 'Alba');
      await expect(page.locator('.fr-thumb')).toHaveCount(0);
      await wholeCard(page, size);
      await expect(page.locator('.fr-card')).toHaveCount(0);
    };
    await nothing();
    // The card is as it was: no "been", no tip, and the ♡ says where the list lives.
    await expect(page.locator('.been-btn')).toHaveCount(0);
    await expect(page.locator('.tip')).toHaveCount(0);
    await expect(page.locator('.card .save')).toHaveAttribute('title', 'Add to your list, on this device');
    await closeCard(page);
    await makeCharacter(page, `Solo ${run}`);
    await nothing();
    await expect(page.locator('.card .save')).toHaveAttribute('title', 'Save to your character');
    await page.context().close();
  }
});

for (const size of SIZES)
  test(`two friends at ${size.width}: the invite, the dock, the places you both saved, picks to vote on, tips on a card, and the way out`, async ({ browser, request }) => {
    test.setTimeout(120_000);
    const data = (await (await request.get('/map/data.json')).json()) as { start: string; days: number; restaurants: Array<{ id: string; d: string }> };
    const days = (id: string) => data.restaurants.find((r) => r.id === id)!.d;
    // A coming day both places are free, so there are two picks to send.
    const at = [...days('alba')].findIndex((c, i) => i > 0 && c === 'o' && days('cafe-de-klepel')[i] === 'o');
    expect(at).toBeGreaterThan(0);
    const night = new Date(Date.parse(`${data.start}T12:00:00Z`) + at * 86_400_000).toISOString().slice(0, 10);
    const errors: string[] = [];

    // ── Joel: a character, two places, one of them eaten at, a tip, and his link ──
    const joel = await person(browser, size, { type: 'fashion-baddie' });
    joel.on('pageerror', (e) => errors.push(`Joel: ${e.message}`));
    await joel.goto(`/map/?date=${night}`);
    await makeCharacter(joel, 'Joel');
    await openCard(joel, 'Alba');
    await wholeCard(joel, size);
    await joel.locator('.card').getByRole('button', { name: 'My list' }).click();
    await joel.getByRole('button', { name: 'Mark Alba as been' }).click();
    const tip = joel.getByLabel('Your tip for friends about Alba');
    await tip.fill('Order the crab toast');
    await tip.press('Enter');
    await expect(joel.locator('.tip-status')).toHaveText('Saved');
    await expect(joel.locator('.card .save')).toHaveAttribute('title', 'Saved to your character');
    await closeCard(joel);
    await openCard(joel, 'Café de Klepel'); // saved last, so on its own it would lead his list
    await wholeCard(joel, size);
    await joel.locator('.card').getByRole('button', { name: 'My list' }).click();
    await closeCard(joel);
    await expect.poll(() => onServer(joel, request)).toEqual([
      { id: 'alba', saved: true, been: true, note: 'Order the crab toast' },
      { id: 'cafe-de-klepel', saved: true, been: false, note: '' },
    ]);
    await expect(dock(joel)).toHaveCount(0); // nobody to tell yet
    await joel.locator('.chip.lens').click();
    await expect(dialog(joel).locator('.choice', { hasText: 'My list' })).toContainText('On your character');
    await joel.keyboard.press('Escape');
    await joel.getByRole('button', { name: 'You: Joel' }).click();
    await dialog(joel).getByRole('button', { name: 'Add a friend' }).click();
    await expect(dialog(joel).locator('.fr-said')).toContainText('Link copied');
    const joelsLink = await copied(joel);
    expect(joelsLink).toMatch(/\/map\/\?friend=[0-9A-Za-z]+$/);
    await dialog(joel).getByRole('button', { name: 'Close', exact: true }).click();

    // ── Noam: a first visit, with one place saved on this phone, opens the link ──
    const noam = await person(browser, size, { saved: ['alba'] });
    noam.on('pageerror', (e) => errors.push(`Noam: ${e.message}`));
    await noam.goto(path(joelsLink));
    const invite = noam.getByRole('dialog', { name: 'Joel wants to eat with you' });
    await expect(invite).toBeVisible();
    await expect(invite.locator('.fr-two .avatar')).toHaveCount(2);
    await expect(noam.locator('.zoom')).toBeAttached(); // the map is in: the welcome would have opened by now
    await expect(dialog(noam)).toHaveCount(1);
    await expect(noam).not.toHaveURL(/friend=/);
    await noSideScroll(noam, size);
    // One tap is enough: a name and a look are there.
    const join = invite.getByRole('button', { name: 'Join Joel' });
    const name = invite.getByLabel('Your name, 2 to 24 letters');
    await expect(join).toBeEnabled();
    await expect(join).toHaveCSS('opacity', '1');
    await expect(name).toHaveValue(/^[A-Z][a-z]+$/);
    await shot(noam, 'invite', size);
    // The die gives another look and another name; the first letter you type replaces it, and then it is yours to keep.
    const first = await name.inputValue();
    const face = () => invite.locator('.fr-two .avatar').last().innerHTML();
    const before = await face();
    const die = invite.getByRole('button', { name: 'Another look and name' });
    await die.click();
    await expect(name).not.toHaveValue(first);
    await expect.poll(async () => (await face()) !== before || (await die.click(), false)).toBe(true); // the same look by chance: again
    await name.click();
    await noam.keyboard.type('No');
    await expect(name).toHaveValue('No');
    await die.click();
    await expect(name).toHaveValue('No');
    await name.clear();
    await name.fill('Noam');
    await join.click();
    await expect(dialog(noam)).toHaveCount(0);
    await expect(noam.locator('.toast')).toHaveText('You and Joel are now friends');
    await expect(noam.locator('.toast .avatar')).toHaveCount(2);
    await expect(noam.getByRole('button', { name: 'You: Noam' })).toBeVisible();
    await shot(noam, 'toast', size);
    // The place saved on this phone before the character went with it, with no reload in between.
    await expect.poll(() => onServer(noam, request)).toEqual([{ id: 'alba', saved: true, been: false, note: '' }]);
    await expect(noam.locator('.toast')).toHaveCount(0, { timeout: 8000 });

    // ── Joel comes back: Noam is his friend, and he is down that night ──
    await joel.reload();
    const down = dock(joel).getByRole('button', { name: /^Down / });
    await expect(down).toHaveAttribute('aria-pressed', 'false');
    await joel.locator('.chip.lens').click();
    await expect(dialog(joel).locator('.choice', { hasText: 'Friends' })).toContainText('1 friend');
    await joel.keyboard.press('Escape');
    // Coming back to the page failed to read his friends: that trouble is not about his night, so it does not stay in the
    // dock once the night is taken.
    await joel.route('**/get_friends', (r) => r.abort());
    const failed = joel.waitForEvent('requestfailed', (r) => r.url().endsWith('/get_friends'));
    await joel.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await failed;
    const taken = joel.waitForResponse((r) => r.url().endsWith('/set_down') && r.ok());
    await down.click();
    await taken;
    await expect(dock(joel).locator('.crew-trouble')).toHaveCount(0);
    await joel.unroute('**/get_friends');
    await expect(down).toHaveAttribute('aria-pressed', 'true');
    await expect(down).toHaveText(/^Down .+ ✓$/);
    const tell = dock(joel).getByRole('button', { name: 'Tell friends ↗' });
    await expect(tell).toBeInViewport({ ratio: 1 });
    // Beside your own pill, never over it.
    expect(Math.abs((await tell.boundingBox())!.y - (await down.boundingBox())!.y)).toBeLessThanOrEqual(1);
    if (isPhone(size)) await slimDock(joel);
    await noSideScroll(joel, size);
    await shot(joel, 'dock', size);

    // ── Noam comes back: Joel is down; one tap shows the places they share, on that night ──
    await noam.reload();
    const joelDown = dock(noam).getByRole('button', { name: /^Joel / });
    await expect(joelDown).toHaveText(/^Joel · [^?]+$/); // a fact, not a question
    if (isPhone(size)) await slimDock(noam);
    await shot(noam, 'dock-friend', size);
    await joelDown.click();
    await expect(noam.locator('.chip.lens')).toHaveText('Friends');
    await expect(noam).toHaveURL(new RegExp(`date=${night}`));
    await expect(strip(noam).getByRole('button', { name: /^Joel/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(strip(noam).getByRole('button', { name: /^Joel/ })).toContainText('1 in common');
    const send = strip(noam).getByRole('button', { name: 'Send 2 picks' });
    await expect(send).toBeInViewport({ ratio: 1 });
    // The map moved to their places (openFriends frames them): both of them, however far apart.
    await expect.poll(() => onMap(noam)).toEqual(expect.arrayContaining(['alba', 'cafe-de-klepel']));
    await expect(noam.locator('.list-head .sum')).toContainText('of 2 with Joel');
    await noSideScroll(noam, size);
    await shot(noam, 'overlap', size);
    // Alba leads: you both saved it, though Joel saved the other one later.
    if (isPhone(size)) await noam.locator('.list-head .row').click();
    await expect(noam.locator('.rows .nm')).toHaveText([/Alba/, /Café de Klepel/]);
    // Joel's head beside your ♥, on the place you both saved alone.
    await expect(noam.locator('.rows .fr-mutual')).toHaveCount(1);
    await expect(noam.locator('.rows .nm').first().locator('.fr-mutual')).toHaveAttribute('aria-label', 'Joel saved this');
    if (isPhone(size)) await noam.locator('.list-head .row').click();

    // Another pill in the strip: a place of theirs is in sight, so the map stays; from far away it slides there, at the same zoom.
    await settled(noam);
    const still = await camera(noam);
    await strip(noam).getByRole('button', { name: 'All friends' }).click();
    await expect(noam.locator('.list-head .sum')).toContainText('of 2 in “Friends”');
    expect(await camera(noam)).toEqual(still);
    await noam.evaluate(() => (window as unknown as { seatedMap: { setHome(x: number, y: number, z: number): void } }).seatedMap.setHome(0, 0, 0.5));
    await strip(noam).getByRole('button', { name: /^Joel/ }).click();
    await settled(noam);
    expect((await camera(noam)).z).toBe(0.5);
    await expect.poll(async () => (await onMap(noam)).some((id) => id === 'alba' || id === 'cafe-de-klepel')).toBe(true);

    // ── A card: who saved it, and the tip ──
    await openCard(noam, 'Alba');
    if (isPhone(size)) {
      await expect(noam.locator('.card.mini .fr-thumb')).toHaveAttribute('aria-label', 'Joel saved this');
      expect((await noam.locator('.side').boundingBox())!.height).toBeLessThanOrEqual(size.height * 0.25);
      await shot(noam, 'mini', size);
    }
    await wholeCard(noam, size);
    // One friend with a tip: the tip is the line, with nothing to open and his head once.
    const line = noam.locator('.fr-line');
    await expect(line).toHaveText('Joel: “Order the crab toast”Been ✓');
    await expect(line.locator('.avatar')).toHaveCount(1);
    await expect(noam.locator('.fr-line[aria-expanded]')).toHaveCount(0);
    await expect(line).toBeInViewport();
    await expect(noam.locator('.been-word')).toBeVisible({ visible: !isPhone(size) });
    if (isPhone(size)) await cardInReach(noam);
    await shot(noam, 'card', size);
    await closeCard(noam);

    // ── Send picks: a plan to vote on, live for anyone with the link ──
    await send.click();
    await expect(noam.locator('.chip.lens')).toHaveText('Dinner picks');
    await expect(noam.locator('.plan-bar')).toContainText('Link copied.');
    const planLink = await copied(noam);
    // Behind an open dialog the bar is away: it stood over the dialog's own buttons.
    await noam.getByRole('button', { name: 'You: Noam' }).click();
    await expect(noam.locator('.plan-bar')).toBeHidden();
    await noam.keyboard.press('Escape');
    await expect(noam.locator('.plan-bar')).toBeVisible();
    await noam.locator('.plan-bar').getByRole('button', { name: 'Close' }).click();
    expect(planLink).toMatch(/\?plan=[0-9a-z]{8}$/);
    await joel.goto(path(planLink));
    await expect(joel.locator('.chip.lens')).toHaveText('Dinner picks');
    if (isPhone(size)) await joel.locator('.list-head .row').click();
    await expect(joel.locator('.rows .vote-pill')).toHaveCount(2);

    // ── You: Joel is there, and out in two taps ──
    await noam.getByRole('button', { name: 'You: Noam' }).click();
    // A name and a look from the invite, no taste yet: one way on, said once.
    await expect(dialog(noam).locator('.hello p')).toHaveText('Friends with Joel. Answer two questions for your picks.');
    await expect(dialog(noam).getByRole('button', { name: 'Find my tables' })).toBeVisible();
    await expect(dialog(noam).getByRole('button', { name: /Choose/ })).toHaveCount(0);
    await expect(dialog(noam).getByRole('button', { name: 'Change my character' })).toBeVisible();
    const friends = dialog(noam).locator('.fr-list');
    await expect(friends.locator('li')).toHaveCount(1);
    await expect(friends).toContainText('Joel');
    await expect(friends).toContainText('2 saved');
    await dialog(noam).getByRole('button', { name: 'Add a friend' }).click();
    await expect(dialog(noam).locator('.fr-said')).toContainText('Link copied');
    const noamsLink = await copied(noam);
    await friends.scrollIntoViewIfNeeded();
    await noSideScroll(noam, size);
    await shot(noam, 'you', size);
    await friends.getByRole('button', { name: 'Remove Joel' }).click();
    await expect(friends.locator('li')).toHaveCount(1); // one tap removes nobody
    await expect(friends.getByRole('button', { name: 'Yes, remove Joel' })).toHaveText('Sure?');
    await friends.getByRole('button', { name: 'Yes, remove Joel' }).click();
    await expect(friends).toHaveCount(0);
    await dialog(noam).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dock(noam)).toHaveCount(0);

    // Sharing stopped on both sides, and Joel cannot come back through the link Noam gave out before.
    await joel.goto('/map/');
    await expect(joel.getByRole('button', { name: 'You: Joel' })).toBeVisible();
    await expect(dock(joel)).toHaveCount(0);
    await joel.goto(path(noamsLink));
    await expect(joel.getByRole('dialog', { name: "This friend link isn't active anymore" })).toBeVisible();
    await shot(joel, 'dead-link', size);
    await dialog(joel).getByRole('button', { name: 'Close', exact: true }).click();
    // Joel's own link is his to end: Reset link, in two taps, and the old one is dead for whoever still has it.
    await joel.getByRole('button', { name: 'You: Joel' }).click();
    await dialog(joel).getByRole('button', { name: 'Add a friend' }).click();
    await dialog(joel).getByRole('button', { name: 'Reset link' }).click();
    const sure = dialog(joel).getByRole('button', { name: 'Yes, reset your friend link' });
    await expect(sure).toHaveText('Sure?');
    await expect(dialog(joel).locator('.fr-said')).not.toHaveText('Old link disabled'); // one tap ends nothing
    await sure.click();
    await expect(dialog(joel).locator('.fr-said')).toHaveText('Old link disabled');
    await noam.goto(path(joelsLink));
    await expect(noam.getByRole('dialog', { name: "This friend link isn't active anymore" })).toBeVisible();

    expect(errors).toEqual([]);
    await noam.context().close();
    await joel.context().close();
  });

test('on a phone three friends who are down stay one slim row, and their tips open with the ✕ and the free tables in sight', async ({ browser, request }) => {
  const size = SIZES[2]!;
  const data = (await (await request.get('/map/data.json')).json()) as { start: string; restaurants: Array<{ id: string; d: string }> };
  const at = [...data.restaurants.find((r) => r.id === 'alba')!.d].findIndex((c, i) => i > 0 && c === 'o');
  const night = new Date(Date.parse(`${data.start}T12:00:00Z`) + at * 86_400_000).toISOString().slice(0, 10);
  const headers = { 'x-forwarded-for': `10.8.${run.length}.${ip++}` };
  const call = async <T>(fn: string, args: object) => {
    const res = await request.post(`/map-api/rpc/${fn}`, { data: args, headers });
    expect(res.ok(), `${fn}: ${await res.text()}`).toBe(true);
    return (await res.json()) as T;
  };
  const make = async (name: string, skin: number) =>
    (await call<{ key: string }>('create_account', { p_name: name, p_avatar: { skin, hair: skin % 4, hairColour: skin, top: skin, extra: 0 }, p_answers: {}, p_profile: null })).key;

  const me = await make('Noam', 0);
  const { code } = await call<{ code: string }>('friend_link', { p_key: me, p_rotate: false });
  const tips = ['Order the crab toast', 'Sit at the bar, ask for the wine that is not on the list', 'Skip dessert'];
  for (const [i, name] of ['Joel', 'Canberk', 'Sterre'].entries()) {
    const key = await make(name, i + 1);
    await call('add_friend', { p_key: key, p_code: code });
    await call('save_place', { p_key: key, p_restaurant: 'alba', p_saved: true, p_been: i === 0, p_note: tips[i] });
    await call('set_down', { p_key: key, p_day: night });
  }

  const page = await person(browser, size);
  await page.addInitScript((key) => localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key, welcomed: true })), me);
  await page.goto(`/map/?date=${night}`);
  const friends = dock(page).locator('.crew-friend');
  await expect(friends).toHaveCount(3);
  await expect(dock(page).locator('.crew-friend.same')).toHaveCount(3);
  // The first in words, the others as heads that keep their name for a screen reader.
  await expect(friends.first()).toHaveText(/^Canberk · /);
  await expect(dock(page).getByRole('button', { name: /^Sterre · / })).toBeInViewport({ ratio: 1 });
  expect((await friends.last().boundingBox())!.width).toBeLessThan(44);
  await slimDock(page);
  await noSideScroll(page, size);
  await shot(page, 'dock-three', size);
  // "Tell friends" comes into the same row, in the friends' room, and they are back once it is closed.
  await dock(page).getByRole('button', { name: /^Down / }).click();
  await expect(dock(page).getByRole('button', { name: 'Tell friends ↗' })).toBeInViewport({ ratio: 1 });
  await slimDock(page);
  await shot(page, 'dock-three-tell', size);
  await dock(page).getByRole('button', { name: 'Close' }).click();
  await expect(friends.last()).toBeInViewport({ ratio: 1 });

  await openCard(page, 'Alba');
  await wholeCard(page, size);
  await cardInReach(page);
  const line = page.locator('.fr-line');
  await expect(line).toContainText('3 tips');
  await line.click();
  const closeBtn = page.locator('.card').getByRole('button', { name: 'Close', exact: true });
  await expect(closeBtn).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.fr-tips li')).toHaveCount(3);
  await cardInReach(page);
  // Two rows and a bit: the rest scrolls inside, and none of it is under the actions.
  const box = await page.locator('.fr-tips').evaluate((el) => ({ h: el.clientHeight, all: el.scrollHeight, bottom: el.getBoundingClientRect().bottom, actions: document.querySelector('.card .actions')!.getBoundingClientRect().top }));
  expect(box.all).toBeGreaterThan(box.h);
  expect(box.bottom).toBeLessThanOrEqual(box.actions);
  // The card scrolled to show the tips: "+ List" slid up beside the ✕, never under it.
  const x = (await closeBtn.boundingBox())!;
  const add = (await page.locator('.card').getByRole('button', { name: '+ List' }).boundingBox())!;
  expect(add.x < x.x + x.width && x.x < add.x + add.width && add.y < x.y + x.height && x.y < add.y + add.height, `+ List ${JSON.stringify(add)} under the ✕ ${JSON.stringify(x)}`).toBe(false);
  // A fade says there is a third tip; at the last one it is gone.
  const tipsBox = page.locator('.fr-tips');
  await expect(tipsBox).toHaveCSS('mask-image', /linear-gradient/);
  await shot(page, 'card-three', size);
  await tipsBox.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(tipsBox).toHaveCSS('mask-image', 'none');
  // Down at the end of the card the ✕ is still there, and it closes.
  await page.locator('.card-scroll').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(closeBtn).toBeInViewport({ ratio: 1 });
  await closeBtn.click();
  await expect(page.locator('.card')).toHaveCount(0);
  await page.context().close();
});
