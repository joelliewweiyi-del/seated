import { expect, test, type CDPSession, type Page } from '@playwright/test';

// Thumbs on a phone (thumb navigation fixes, 20 Dec 2026): real touch events through Chromium's input pipeline, so
// touch-action, pointer capture and one pointermove per finger act as on a phone. Animations are on, as on Joel's phone
// (the first version of this spec ran with reduced motion and one exact 2x pinch, and missed that a pinch of a third
// snapped back to where it started). The gesture rules themselves are in test/mapTouch.test.ts.

type Cam = { x: number; y: number; z: number };
type MapHandle = { cam: Cam; target: Cam | null; pending(): number; flyTo(x: number, y: number, z: number): void };
const W = 390;
const H = 844;
/** One frame: each CDP touch step lands in its own frame, as a thumb's do. */
const frame = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
/** The camera after the next two frames: Chromium hands pointermove over once per frame. */
const cam = (page: Page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
    return { ...(window as unknown as { seatedMap: MapHandle }).seatedMap.cam };
  });
const flying = (page: Page) => page.evaluate(() => !!(window as unknown as { seatedMap: MapHandle }).seatedMap.target);
const worldAt = (c: Cam, x: number, y: number) => ({ x: c.x + (x - W / 2) / c.z, y: c.y + (y - H / 2) / c.z });
/** Screen px between where world point w is drawn now and the client point (x, y). */
const drift = (c: Cam, w: { x: number; y: number }, x: number, y: number) => {
  const now = worldAt(c, x, y);
  return Math.hypot(now.x - w.x, now.y - w.y) * c.z;
};
type Pt = { x: number; y: number; id: number };
/**
 * The thumbs' clock, in seconds: each touch event is 16 ms after the last, as on a phone at 60 Hz. Headless Chromium
 * draws this map at 4 to 10 frames a second, so real time would make every swipe a slow drag that never glides; the
 * pointer events carry this clock as their timeStamp (CDP `timestamp`, checked 20 Dec 2026).
 */
let clock = 0;
/** touchStart and touchMove list the thumbs that land or move, touchEnd the ones that lift (checked 20 Dec 2026). */
const touch = (cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: Pt[]) =>
  cdp.send('Input.dispatchTouchEvent', { type, touchPoints, timestamp: (clock += 0.016) });
/** The thumbs hold still for ms. */
async function pause(page: Page, ms: number): Promise<void> {
  clock += ms / 1000;
  await page.waitForTimeout(ms);
}

async function phone(page: Page): Promise<CDPSession> {
  clock = Date.now() / 1000;
  await page.addInitScript(() => {
    localStorage.setItem('seated.map.hello', JSON.stringify({ seen: true }));
    localStorage.setItem('seated.map.where', JSON.stringify({ asked: true }));
    localStorage.setItem('seated.map.you', JSON.stringify({ answers: {}, key: null, welcomed: true }));
  });
  await page.goto('/map/');
  await page.waitForFunction(() => {
    const m = (window as unknown as { seatedMap?: MapHandle }).seatedMap;
    return !!m && m.pending() === 0 && !m.target;
  });
  return page.context().newCDPSession(page);
}

/** Flies to the middle of the map at zoom z and waits until the flight ends: the demo's phone view starts at the east
 * edge, where a glide east stops at the wall. */
async function zoomTo(page: Page, z: number): Promise<void> {
  await page.evaluate((z) => {
    const m = (window as unknown as { seatedMap: MapHandle & { bounds: { x0: number; y0: number; x1: number; y1: number } } }).seatedMap;
    m.flyTo((m.bounds.x0 + m.bounds.x1) / 2, (m.bounds.y0 + m.bounds.y1) / 2, z);
  }, z);
  await expect.poll(() => flying(page)).toBe(false);
}

/**
 * A human pinch around (cx, cy): thumb 1 lands, thumb 2 a frame later; `steps` frames from `from` to `to` px apart,
 * easing out, the midpoint creeping a few px; checks the street under the midpoint every frame. Then thumb 1 lifts,
 * thumb 2 rolls 2 px over 2 frames and lifts. Returns the zoom at the last two-thumb frame.
 */
async function humanPinch(page: Page, cdp: CDPSession, cx: number, cy: number, from: number, to: number, steps: number): Promise<number> {
  const a = (k: number, d: number): Pt => ({ x: cx + k * 0.3 - d / 2, y: cy + k * 0.6 - d * 0.1, id: 1 });
  const b = (k: number, d: number): Pt => ({ x: cx + k * 0.3 + d / 2, y: cy + k * 0.6 + d * 0.1, id: 2 });
  await touch(cdp, 'touchStart', [a(0, from)]);
  await frame(page);
  await touch(cdp, 'touchStart', [b(0, from)]);
  const c0 = await cam(page);
  const pinned = worldAt(c0, cx, cy);
  let p1 = a(0, from);
  let p2 = b(0, from);
  for (let k = 1; k <= steps; k++) {
    const d = from + (to - from) * (1 - Math.pow(1 - k / steps, 2));
    p1 = a(k, d);
    p2 = b(k, d);
    await touch(cdp, 'touchMove', [p1, p2]);
    const c = await cam(page);
    expect(drift(c, pinned, (p1.x + p2.x) / 2, (p1.y + p2.y) / 2)).toBeLessThan(2);
  }
  const end = await cam(page);
  expect(end.z / c0.z).toBeCloseTo(to / from, 2);
  await touch(cdp, 'touchEnd', [p1]);
  await frame(page);
  await touch(cdp, 'touchMove', [{ ...p2, x: p2.x + 1, y: p2.y + 1 }]);
  await frame(page);
  await touch(cdp, 'touchMove', [{ ...p2, x: p2.x + 2, y: p2.y + 1 }]);
  await frame(page);
  await touch(cdp, 'touchEnd', [{ ...p2, x: p2.x + 2, y: p2.y + 1 }]);
  return end.z;
}

/** Waits long enough for any settle flight or glide (both well under 1 s) and returns the camera then. */
async function rest(page: Page): Promise<Cam> {
  await page.waitForTimeout(700);
  expect(await flying(page)).toBe(false);
  return cam(page);
}

test.use({ viewport: { width: W, height: H }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, reducedMotion: 'no-preference' });

test('a small pinch in (x1.35) and out (x0.75) stays where the thumbs left it, the street under them pinned', async ({ page }) => {
  const cdp = await phone(page);
  await zoomTo(page, 1);
  const zIn = await humanPinch(page, cdp, 130, 560, 100, 135, 12);
  expect(zIn).toBeCloseTo(1.35, 2);
  let after = await rest(page);
  // No snap back to 1 (or on to 2) once the thumbs are off.
  expect(after.z).toBe(zIn);
  await zoomTo(page, 1);
  const zOut = await humanPinch(page, cdp, 270, 300, 160, 120, 12);
  expect(zOut).toBeCloseTo(0.75, 2);
  after = await rest(page);
  expect(after.z).toBe(zOut);
  await expect(page.locator('.card')).toHaveCount(0);
});

test('in, out, in, out at four spots: no drift, no snap back, no stuck thumb, no card', async ({ page }) => {
  const cdp = await phone(page);
  await zoomTo(page, 0.5);
  const spots: Array<[number, number, number, number, number]> = [
    [110, 230, 90, 130, 10], // in
    [280, 640, 150, 105, 13], // out
    [200, 430, 80, 150, 15], // in
    [90, 740, 140, 100, 11], // out, near the bottom corner
  ];
  let z = (await cam(page)).z;
  for (const [cx, cy, from, to, steps] of spots) {
    const zEnd = await humanPinch(page, cdp, cx, cy, from, to, steps);
    expect(zEnd / z).toBeCloseTo(to / from, 2);
    const after = await rest(page);
    expect(after.z).toBe(zEnd);
    z = zEnd;
  }
  // A plain one-thumb drag afterwards pans 1:1: no thumb was left behind to turn it into a pinch.
  const before = await cam(page);
  await touch(cdp, 'touchStart', [{ x: 200, y: 400, id: 9 }]);
  for (let k = 1; k <= 4; k++) {
    await touch(cdp, 'touchMove', [{ x: 200 + k * 10, y: 400, id: 9 }]);
    await frame(page);
  }
  const dragged = await cam(page);
  expect(dragged.z).toBe(before.z);
  expect(dragged.x).toBeCloseTo(before.x - 40 / before.z, 3);
  await pause(page, 150); // a pause: the lift is a stop, not a flick
  await touch(cdp, 'touchEnd', [{ x: 240, y: 400, id: 9 }]);
  await expect(page.locator('.card')).toHaveCount(0);
});

test('one thumb drags, a second joins and pinches, the first lifts, the second drags on and flicks: no jump anywhere', async ({ page }) => {
  const cdp = await phone(page);
  await zoomTo(page, 1);
  // Thumb 1 drags up-right; the street under it stays under it.
  await touch(cdp, 'touchStart', [{ x: 140, y: 520, id: 1 }]);
  const c0 = await cam(page);
  const grip = worldAt(c0, 140, 520);
  let p1 = { x: 140, y: 520, id: 1 };
  for (let k = 1; k <= 5; k++) {
    p1 = { x: 140 + k * 6, y: 520 - k * 4, id: 1 };
    await touch(cdp, 'touchMove', [p1]);
    await frame(page);
  }
  expect(drift(await cam(page), grip, p1.x, p1.y)).toBeLessThan(1);
  // Thumb 2 lands: nothing moves.
  let at = await cam(page);
  let p2 = { x: 260, y: 420, id: 2 };
  await touch(cdp, 'touchStart', [p2]);
  expect(await cam(page)).toEqual(at);
  // Pinch out a little while both slide down-left: the point between them stays between them, no frame jumps.
  const mid0 = worldAt(at, (p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
  const s1 = { ...p1 };
  const s2 = { ...p2 };
  for (let k = 1; k <= 12; k++) {
    p1 = { x: s1.x - k * 5, y: s1.y + k * 3.8, id: 1 };
    p2 = { x: s2.x - k * 3, y: s2.y + k * 2.2, id: 2 };
    const prev = await cam(page);
    await touch(cdp, 'touchMove', [p1, p2]);
    const c = await cam(page);
    expect(drift(c, mid0, (p1.x + p2.x) / 2, (p1.y + p2.y) / 2)).toBeLessThan(2);
    expect(Math.hypot(c.x - prev.x, c.y - prev.y) * c.z).toBeLessThan(12);
  }
  at = await cam(page);
  expect(at.z).toBeGreaterThan(1.05);
  // Thumb 1 lifts: nothing moves, and nothing pulls the zoom back.
  await touch(cdp, 'touchEnd', [p1]);
  await pause(page, 300);
  expect(await cam(page)).toEqual(at);
  // Thumb 2 drags on left and flicks off: the street under it stays under it, then the view glides on, same zoom.
  const grip2 = worldAt(at, p2.x, p2.y);
  for (let k = 1; k <= 5; k++) {
    p2 = { ...p2, x: p2.x - 25 };
    await touch(cdp, 'touchMove', [p2]);
    await frame(page);
  }
  const c5 = await cam(page);
  expect(drift(c5, grip2, p2.x, p2.y)).toBeLessThan(1);
  // The last 25 px and the lift, with no read in between: a read takes frames, and a pause before a lift is a stop.
  p2 = { ...p2, x: p2.x - 25 };
  await touch(cdp, 'touchMove', [p2]);
  await frame(page);
  await touch(cdp, 'touchEnd', [p2]);
  const liftedX = c5.x + 25 / c5.z;
  const g1 = await cam(page);
  await page.waitForTimeout(150);
  const g2 = await cam(page);
  expect(g1.x).toBeGreaterThan(liftedX); // thumb went left, the camera goes on right
  expect(g2.x).toBeGreaterThan(g1.x);
  const done = await rest(page);
  expect(done.z).toBe(at.z);
  await expect(page.locator('.card')).toHaveCount(0);
});

test('past the deepest zoom, the first frame the thumbs turn back zooms out: no dead zone', async ({ page }) => {
  const cdp = await phone(page);
  await zoomTo(page, 2);
  const c = { x: 195, y: 470 };
  const at = (d: number): Pt[] => [{ x: c.x - d / 2, y: c.y, id: 1 }, { x: c.x + d / 2, y: c.y, id: 2 }];
  await touch(cdp, 'touchStart', [at(100)[0]!]);
  await frame(page);
  await touch(cdp, 'touchStart', [at(100)[1]!]);
  // 100 to 200 px apart is 2 to 4, the wall; then 40 px further, held at 4.
  for (let d = 110; d <= 240; d += 10) {
    await touch(cdp, 'touchMove', at(d));
    await frame(page);
  }
  expect((await cam(page)).z).toBe(4);
  // Back 20 px, 5 a frame: each frame zooms out at once.
  let last = 4;
  for (let d = 235; d >= 220; d -= 5) {
    await touch(cdp, 'touchMove', at(d));
    const z = (await cam(page)).z;
    expect(z).toBeCloseTo((4 * d) / 240, 2);
    expect(z).toBeLessThan(last);
    last = z;
  }
  await touch(cdp, 'touchEnd', at(220));
  expect((await rest(page)).z).toBe(last);
});

test('past the widest zoom, the first frame the thumbs turn back zooms in', async ({ page }) => {
  const cdp = await phone(page);
  await zoomTo(page, 0.25);
  const c = { x: 195, y: 470 };
  const at = (d: number): Pt[] => [{ x: c.x - d / 2, y: c.y, id: 1 }, { x: c.x + d / 2, y: c.y, id: 2 }];
  await touch(cdp, 'touchStart', [at(240)[0]!]);
  await frame(page);
  await touch(cdp, 'touchStart', [at(240)[1]!]);
  // 240 to 120 px is 0.25 to 0.125, the wall; then 40 px further, held.
  for (let d = 230; d >= 80; d -= 10) {
    await touch(cdp, 'touchMove', at(d));
    await frame(page);
  }
  expect((await cam(page)).z).toBe(0.125);
  await touch(cdp, 'touchMove', at(100));
  expect((await cam(page)).z).toBeCloseTo((0.125 * 100) / 80, 3);
  await touch(cdp, 'touchEnd', at(100));
});

test('a one-thumb flick glides on in its direction and a new thumb stops it dead', async ({ page }) => {
  const cdp = await phone(page);
  await zoomTo(page, 1);
  const c0 = await cam(page);
  let p = { x: 300, y: 600, id: 1 };
  await touch(cdp, 'touchStart', [p]);
  for (let k = 1; k <= 6; k++) {
    p = { x: p.x - 22, y: p.y - 14, id: 1 };
    await touch(cdp, 'touchMove', [p]);
    await frame(page);
  }
  // No read before the lift (a pause makes it a stop): where the drag left the view follows from the thumb.
  await touch(cdp, 'touchEnd', [p]);
  const lifted = { x: c0.x + 132 / c0.z, y: c0.y + 84 / c0.z };
  await page.waitForTimeout(120);
  const mid = await cam(page);
  // Thumb went up-left: the view goes on down-right.
  expect(mid.x).toBeGreaterThan(lifted.x + 5);
  expect(mid.y).toBeGreaterThan(lifted.y + 3);
  // A thumb lands mid-glide: the view stops there and stays.
  await touch(cdp, 'touchStart', [{ x: 200, y: 400, id: 2 }]);
  const held = await cam(page);
  await page.waitForTimeout(200);
  expect(await cam(page)).toEqual(held);
  // Lifted again with no move: a tap on the ground, no glide.
  await touch(cdp, 'touchEnd', [{ x: 200, y: 400, id: 2 }]);
  expect(await rest(page)).toEqual(held);
});

test('+ and - from a pinched zoom (x1.35) go to the crisp steps either side: 2 and back to 1', async ({ page }) => {
  const cdp = await phone(page);
  await zoomTo(page, 1);
  const z = await humanPinch(page, cdp, 195, 470, 100, 135, 10);
  expect(z).toBeCloseTo(1.35, 2);
  expect((await rest(page)).z).toBe(z);
  await page.keyboard.press('+');
  await expect.poll(async () => (await flying(page)) || (await cam(page)).z).toBe(2);
  await page.keyboard.press('-');
  await expect.poll(async () => (await flying(page)) || (await cam(page)).z).toBe(1);
});

test('lists still scroll under a thumb though the page itself never pans', async ({ page }) => {
  const cdp = await phone(page);
  await page.locator('.list-head .row').click();
  await expect(page.locator('.rows')).toBeVisible();
  const top = () => page.locator('.list').evaluate((e) => e.scrollTop);
  expect(await top()).toBe(0);
  // Real touch events: Input.synthesizeScrollGesture scrolls no page at all on Linux Chromium 153 (26 Dec 2026).
  let p = { x: 195, y: 700, id: 1 };
  await touch(cdp, 'touchStart', [p]);
  for (let k = 1; k <= 15; k++) {
    p = { ...p, y: p.y - 20 };
    await touch(cdp, 'touchMove', [p]);
    await frame(page);
  }
  await touch(cdp, 'touchEnd', [p]);
  await expect.poll(top).toBeGreaterThan(100);
  expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
});

/** A one-thumb flick up-left from (300, 600); the glide is running when it returns. */
async function flickNow(page: Page, cdp: CDPSession): Promise<void> {
  let p = { x: 300, y: 600, id: 1 };
  await touch(cdp, 'touchStart', [p]);
  for (let k = 1; k <= 6; k++) {
    p = { x: p.x - 22, y: p.y - 14, id: 1 };
    await touch(cdp, 'touchMove', [p]);
    await frame(page);
  }
  await touch(cdp, 'touchEnd', [p]);
  const a = await cam(page);
  await expect.poll(async () => (await cam(page)).x).not.toBe(a.x); // still gliding
}

test('+ and the mouse wheel mid-glide stop the glide and land on zoom 2', async ({ page }) => {
  const cdp = await phone(page);
  for (const how of ['key', 'wheel'] as const) {
    await zoomTo(page, 1);
    await flickNow(page, cdp);
    if (how === 'key') await page.keyboard.press('+');
    else {
      await page.mouse.move(195, 422);
      await page.mouse.wheel(0, -120);
    }
    await expect.poll(async () => (await flying(page)) || (await cam(page)).z).toBe(2);
    const end = await cam(page);
    await page.waitForTimeout(300);
    expect(await cam(page)).toEqual(end); // no glide left over
  }
});

test('a lost finger (lost capture, window blur, page hidden) never turns the next one-thumb drag into a pinch', async ({ page }) => {
  const cdp = await phone(page);
  const recoveries = {
    lost: () => document.querySelector('canvas.map')!.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 999, pointerType: 'touch' })),
    blur: () => window.dispatchEvent(new Event('blur')),
    hidden: () => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    },
  };
  for (const how of Object.keys(recoveries) as Array<keyof typeof recoveries>) {
    await zoomTo(page, 1);
    // A phantom finger: a press whose up never comes (iOS dropped the touch).
    await page.evaluate(() =>
      document.querySelector('canvas.map')!.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 999, pointerType: 'touch', clientX: 60, clientY: 200, bubbles: true, isPrimary: false })),
    );
    await page.evaluate(`(${recoveries[how].toString()})()`);
    const c0 = await cam(page);
    let p = { x: 300, y: 500, id: 1 };
    await touch(cdp, 'touchStart', [p]);
    for (let k = 1; k <= 5; k++) {
      p = { x: p.x - 20, y: p.y, id: 1 };
      await touch(cdp, 'touchMove', [p]);
      await frame(page);
    }
    const c1 = await cam(page);
    expect(c1.z, how).toBe(c0.z); // a pinch with the phantom would have zoomed
    expect(c1.x - c0.x, how).toBeCloseTo(100 / c0.z, 0);
    await pause(page, 150);
    await touch(cdp, 'touchEnd', [p]);
  }
});

test('Safari page gestures are cancelled and the page never overscrolls or pans', async ({ page }) => {
  await phone(page);
  const got = await page.evaluate(() => {
    const map = document.querySelector('canvas.map')!;
    const prevented = ['gesturestart', 'gesturechange'].map((type) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      map.dispatchEvent(e);
      return e.defaultPrevented;
    });
    const css = (el: Element) => getComputedStyle(el);
    return {
      prevented,
      html: css(document.documentElement).overscrollBehaviorY,
      body: css(document.body).overscrollBehaviorY,
      app: css(document.querySelector('.app')!).touchAction,
    };
  });
  expect(got).toEqual({ prevented: [true, true], html: 'none', body: 'none', app: 'none' });
});
