import { describe, expect, it } from 'vitest';
import { Gestures, type Cam, type GestureHost, type PointerLike } from '../src/map/touch';
import { ZOOMS, stepZoom } from '../src/map/render';

// A 400 x 800 phone canvas at the page's top-left, over a 10,000 px square world.
const W = 400;
const H = 800;
function setup(start: Cam = { x: 5000, y: 5000, z: 1 }, reducedMotion = false) {
  const calls = { tap: [] as Array<{ x: number; y: number }>, moves: 0 };
  const host: GestureHost & { cam: Cam; reducedMotion: boolean } = {
    cam: { ...start },
    reducedMotion,
    rect: () => ({ left: 0, top: 0, width: W, height: H }),
    clamp: (p) => ({ x: Math.max(0, Math.min(10000, p.x)), y: Math.max(0, Math.min(10000, p.y)), z: Math.max(ZOOMS[0]!, Math.min(ZOOMS.at(-1)!, p.z)) }),
    move: (p) => {
      host.cam = p;
      calls.moves++;
    },
    tap: (x, y) => calls.tap.push({ x, y }),
  };
  return { g: new Gestures(host), host, calls };
}
let t = 0;
const ev = (pointerId: number, x: number, y: number, pointerType = 'touch', dt = 16): PointerLike => ({ pointerId, clientX: x, clientY: y, pointerType, timeStamp: (t += dt) });
/** The world point under a client point. */
const worldAt = (cam: Cam, x: number, y: number) => ({ x: cam.x + (x - W / 2) / cam.z, y: cam.y + (y - H / 2) / cam.z });

describe('two-thumb pinch', () => {
  it('keeps the world point between the thumbs under them, off-centre', () => {
    const { g, host } = setup();
    g.pointerDown(ev(1, 50, 100));
    g.pointerDown(ev(2, 150, 100));
    const pinned = worldAt(host.cam, 100, 100);
    // Spread to double the distance around the same midpoint.
    g.pointerMove(ev(1, 0, 100));
    g.pointerMove(ev(2, 200, 100));
    g.step(1 / 60); // the frame
    expect(host.cam.z).toBeCloseTo(2);
    const now = worldAt(host.cam, 100, 100);
    expect(now.x).toBeCloseTo(pinned.x);
    expect(now.y).toBeCloseTo(pinned.y);
  });

  it('pans when both thumbs move together', () => {
    const { g, host } = setup();
    g.pointerDown(ev(1, 100, 300));
    g.pointerDown(ev(2, 200, 300));
    const pinned = worldAt(host.cam, 150, 300);
    g.pointerMove(ev(1, 160, 360));
    g.pointerMove(ev(2, 260, 360));
    g.step(1 / 60); // the frame
    expect(host.cam.z).toBeCloseTo(1);
    const now = worldAt(host.cam, 210, 360);
    expect(now.x).toBeCloseTo(pinned.x);
    expect(now.y).toBeCloseTo(pinned.y);
    expect(host.cam.x).toBeCloseTo(5000 - 60);
  });

  it('clamps to the world and the zoom range', () => {
    const { g, host } = setup({ x: 10, y: 10, z: 1 });
    g.pointerDown(ev(1, 190, 400));
    g.pointerDown(ev(2, 210, 400));
    g.pointerMove(ev(1, 0, 400));
    g.pointerMove(ev(2, 400, 400)); // 20x the distance: past the deepest zoom
    g.step(1 / 60); // the frame
    expect(host.cam.z).toBe(ZOOMS.at(-1));
    g.pointerMove(ev(1, 2000, 2000));
    g.pointerMove(ev(2, 2400, 2000)); // drag far down-right: the camera would leave the world
    g.step(1 / 60); // the frame
    expect(host.cam.x).toBeGreaterThanOrEqual(0);
    expect(host.cam.y).toBeGreaterThanOrEqual(0);
  });

  it('does not blow up when the thumbs start on the same pixel', () => {
    const { g, host } = setup();
    g.pointerDown(ev(1, 200, 400));
    g.pointerDown(ev(2, 200, 400));
    g.pointerMove(ev(1, 203, 400)); // 3 px apart: pans only
    g.step(1 / 60); // the frame
    for (const v of Object.values(host.cam)) expect(Number.isFinite(v)).toBe(true);
    expect(host.cam.z).toBe(1);
    g.pointerMove(ev(2, 180, 400)); // 23 px apart: pinch starts from here
    g.step(1 / 60); // the frame
    expect(host.cam.z).toBe(1);
    g.pointerMove(ev(1, 226, 400)); // 46 px: double
    g.step(1 / 60); // the frame
    expect(host.cam.z).toBeCloseTo(2);
    for (const v of Object.values(host.cam)) expect(Number.isFinite(v)).toBe(true);
  });
});

describe('lifting thumbs after a pinch', () => {
  it('one thumb up: no jump, the other pans on; last thumb up leaves the zoom exactly where it was, no tap', () => {
    const { g, host, calls } = setup();
    g.pointerDown(ev(1, 100, 200));
    g.pointerDown(ev(2, 200, 200));
    g.pointerMove(ev(1, 60, 220));
    g.pointerMove(ev(2, 240, 220));
    g.step(1 / 60); // the frame
    const before = { ...host.cam };
    expect(before.z).toBeCloseTo(1.8);
    g.pointerUp(ev(1, 60, 220));
    expect(host.cam).toEqual(before);
    // The remaining thumb drags 30 px right: the camera moves exactly that, from where it was.
    g.pointerMove(ev(2, 270, 220));
    expect(host.cam.x).toBeCloseTo(before.x - 30 / before.z);
    expect(host.cam.y).toBeCloseTo(before.y);
    const panned = { ...host.cam };
    g.pointerUp(ev(2, 270, 220, 'touch', 200));
    // 1.8 is between the crisp steps 1 and 2: it stays 1.8 (a snap would have pulled it to 2).
    expect(host.cam).toEqual(panned);
    expect(calls.tap).toEqual([]);
  });

  it('a pinch with no movement never taps and moves nothing', () => {
    const { g, host, calls } = setup();
    g.pointerDown(ev(1, 100, 200));
    g.pointerDown(ev(2, 200, 200));
    g.pointerUp(ev(2, 200, 200));
    g.pointerUp(ev(1, 100, 200));
    expect(calls.tap).toEqual([]);
    expect(host.cam).toEqual({ x: 5000, y: 5000, z: 1 });
  });
});

/** Screen px between where a world point is drawn now and the client point (x, y). */
const drift = (cam: Cam, w: { x: number; y: number }, x: number, y: number) => {
  const now = worldAt(cam, x, y);
  return Math.hypot(now.x - w.x, now.y - w.y) * cam.z;
};

/**
 * A human pinch: two thumbs around (cx, cy) go from `from` px apart to `to` px apart over `frames` frames, the midpoint
 * creeping a few px as real thumbs do; then thumb 1 lifts and thumb 2 rolls 2 px over 2 frames before it lifts too.
 * Checks the world point under the midpoint at every frame. Returns the zoom at the last two-thumb frame.
 */
function humanPinch(g: Gestures, host: { cam: Cam }, cx: number, cy: number, from: number, to: number, frames = 12): number {
  const z0 = host.cam.z;
  const a = (k: number, d: number) => ({ x: cx + k * 0.25 - d / 2, y: cy + k * 0.5 - d * 0.1 });
  const b = (k: number, d: number) => ({ x: cx + k * 0.25 + d / 2, y: cy + k * 0.5 + d * 0.1 });
  let p1 = a(0, from);
  let p2 = b(0, from);
  g.pointerDown(ev(1, p1.x, p1.y));
  g.pointerDown(ev(2, p2.x, p2.y, 'touch', 40)); // the second thumb lands a moment later
  const pinned = worldAt(host.cam, (p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
  for (let k = 1; k <= frames; k++) {
    // Ease out: fast at first, slowing as the thumbs settle.
    const f = 1 - Math.pow(1 - k / frames, 2);
    const d = from + (to - from) * f;
    p1 = a(k, d);
    p2 = b(k, d);
    // Each frame brings one pointermove per thumb.
    g.pointerMove(ev(1, p1.x, p1.y, 'touch', 8));
    g.pointerMove(ev(2, p2.x, p2.y, 'touch', 8));
    g.step(1 / 60); // the frame
    expect(drift(host.cam, pinned, (p1.x + p2.x) / 2, (p1.y + p2.y) / 2)).toBeLessThan(0.01);
  }
  const zEnd = host.cam.z;
  expect(zEnd / z0).toBeCloseTo(to / from, 6);
  g.pointerUp(ev(1, p1.x, p1.y));
  g.pointerMove(ev(2, p2.x + 1, p2.y + 1));
  g.pointerMove(ev(2, p2.x + 2, p2.y + 1));
  g.pointerUp(ev(2, p2.x + 2, p2.y + 1));
  return zEnd;
}

describe('human pinches rest where the thumbs leave them', () => {
  it('a 35% pinch in (1 to 1.35) stays at 1.35, the street under the thumbs pinned', () => {
    const { g, host, calls } = setup();
    const z = humanPinch(g, host, 120, 560, 100, 135);
    expect(z).toBeCloseTo(1.35, 6);
    expect(host.cam.z).toBe(z);
    expect(g.count).toBe(0);
    expect(g.gliding).toBe(false);
    expect(calls.tap).toEqual([]);
  });

  it('a 25% pinch out (1 to 0.75) stays at 0.75', () => {
    const { g, host, calls } = setup();
    const z = humanPinch(g, host, 290, 300, 160, 120);
    expect(z).toBeCloseTo(0.75, 6);
    expect(host.cam.z).toBe(z);
    expect(calls.tap).toEqual([]);
  });

  it('in, out, in, out at four spots: each rests where it ended, nothing drifts, sticks, glides or taps', () => {
    const { g, host, calls } = setup({ x: 5000, y: 5000, z: 0.5 });
    const spots: Array<[number, number, number, number]> = [
      [100, 200, 90, 130], // in
      [300, 650, 150, 105], // out
      [210, 420, 80, 150], // in
      [60, 760, 140, 100], // out, near a corner
    ];
    let z = host.cam.z;
    for (const [cx, cy, from, to] of spots) {
      const zEnd = humanPinch(g, host, cx, cy, from, to, 10 + (cx % 6));
      expect(zEnd / z).toBeCloseTo(to / from, 6);
      expect(host.cam.z).toBe(zEnd);
      expect(g.count).toBe(0);
      expect(g.gliding).toBe(false);
      z = zEnd;
    }
    expect(z).toBeCloseTo(0.5 * (130 / 90) * (105 / 150) * (150 / 80) * (100 / 140), 6);
    expect(calls.tap).toEqual([]);
  });
});

describe('one thumb, two thumbs, one thumb, flick', () => {
  it('moves the camera continuously through every hand-over and glides off the last thumb', () => {
    const { g, host, calls } = setup();
    // One thumb drags: the world point under it stays under it.
    g.pointerDown(ev(1, 150, 500));
    const grip = worldAt(host.cam, 150, 500);
    for (let k = 1; k <= 5; k++) g.pointerMove(ev(1, 150 + k * 6, 500 - k * 4));
    expect(drift(host.cam, grip, 180, 480)).toBeLessThan(0.01);
    // The second thumb lands mid-drag: nothing moves.
    let at = { ...host.cam };
    g.pointerDown(ev(2, 260, 420));
    expect(host.cam).toEqual(at);
    // Pinch in while both slide down-left: the point between them stays between them.
    const mid0 = worldAt(host.cam, 220, 450);
    let p1 = { x: 180, y: 480 };
    let p2 = { x: 260, y: 420 };
    for (let k = 1; k <= 10; k++) {
      p1 = { x: 180 - k * 4 - k, y: 480 + k * 3 + k * 0.8 };
      p2 = { x: 260 - k * 4 + k, y: 420 + k * 3 - k * 0.8 };
      const before = { ...host.cam };
      g.pointerMove(ev(1, p1.x, p1.y, 'touch', 8));
      g.pointerMove(ev(2, p2.x, p2.y, 'touch', 8));
      g.step(1 / 60); // the frame
      expect(drift(host.cam, mid0, (p1.x + p2.x) / 2, (p1.y + p2.y) / 2)).toBeLessThan(0.01);
      // No frame jumps: a 1-px-ish finger step never moves the view by more than a few screen px.
      expect(Math.hypot(host.cam.x - before.x, host.cam.y - before.y) * host.cam.z).toBeLessThan(12);
    }
    expect(host.cam.z).toBeGreaterThan(1);
    // Thumb 1 lifts: nothing moves.
    at = { ...host.cam };
    g.pointerUp(ev(1, p1.x, p1.y));
    expect(host.cam).toEqual(at);
    // Thumb 2 drags on and flicks off left: the world point under it stays under it, then the view glides on.
    const grip2 = worldAt(host.cam, p2.x, p2.y);
    let x = p2.x;
    for (let k = 1; k <= 6; k++) g.pointerMove(ev(2, (x -= 20), p2.y, 'touch', 16));
    expect(drift(host.cam, grip2, x, p2.y)).toBeLessThan(0.01);
    const z = host.cam.z;
    g.pointerUp(ev(2, x, p2.y, 'touch', 16));
    expect(g.gliding).toBe(true);
    const x0 = host.cam.x;
    while (g.step(1 / 60));
    expect(host.cam.x).toBeGreaterThan(x0);
    expect(host.cam.z).toBe(z);
    expect(calls.tap).toEqual([]);
  });

  it('after a pinch, the last thumb lifting with a small roll never glides; a real pan of 20 px or more may', () => {
    for (const [px, glides] of [[12, false], [120, true]] as const) {
      const { g } = setup();
      g.pointerDown(ev(1, 100, 200));
      g.pointerDown(ev(2, 200, 200));
      g.pointerUp(ev(2, 200, 200));
      // Fast either way: 4 frames.
      for (let i = 1; i <= 4; i++) g.pointerMove(ev(1, 100 - (i * px) / 4, 200));
      g.pointerUp(ev(1, 100 - px, 200));
      expect(g.gliding).toBe(glides);
    }
  });
});

describe('walls answer the thumbs turning back at once', () => {
  it('past the deepest zoom, the first frame back zooms out', () => {
    const { g, host } = setup({ x: 5000, y: 5000, z: 2 });
    g.pointerDown(ev(1, 150, 400));
    g.pointerDown(ev(2, 250, 400)); // 100 px apart
    // Out to 200 px: z 4, the wall. Then 40 px further: held at 4.
    for (let d = 110; d <= 240; d += 10) {
      g.pointerMove(ev(1, 200 - d / 2, 400));
      g.pointerMove(ev(2, 200 + d / 2, 400));
      g.step(1 / 60); // the frame
    }
    expect(host.cam.z).toBe(4);
    // Back 20 px, 5 px a frame: every frame zooms out from 4 at the thumbs' own ratio.
    for (let d = 235; d >= 220; d -= 5) {
      g.pointerMove(ev(1, 200 - d / 2, 400));
      g.pointerMove(ev(2, 200 + d / 2, 400));
      g.step(1 / 60); // the frame
      expect(host.cam.z).toBeCloseTo((4 * d) / 240, 6);
    }
  });

  it('past the widest zoom, the first frame back zooms in', () => {
    const { g, host } = setup({ x: 5000, y: 5000, z: 0.25 });
    g.pointerDown(ev(1, 100, 400));
    g.pointerDown(ev(2, 300, 400)); // 200 px apart
    for (let d = 190; d >= 60; d -= 10) {
      g.pointerMove(ev(1, 200 - d / 2, 400));
      g.pointerMove(ev(2, 200 + d / 2, 400));
      g.step(1 / 60); // the frame
    }
    expect(host.cam.z).toBe(ZOOMS[0]);
    g.pointerMove(ev(1, 200 - 70 / 2, 400));
    g.pointerMove(ev(2, 200 + 70 / 2, 400));
    g.step(1 / 60); // the frame
    expect(host.cam.z).toBeCloseTo((0.125 * 70) / 60, 6);
  });

  it('two thumbs panning past the map edge move back the first frame they turn', () => {
    const { g, host } = setup({ x: 50, y: 5000, z: 1 });
    g.pointerDown(ev(1, 150, 400));
    g.pointerDown(ev(2, 250, 400));
    // Drag right 200 px: the camera hits x = 0 after 50.
    for (let k = 1; k <= 10; k++) {
      g.pointerMove(ev(1, 150 + k * 20, 400));
      g.pointerMove(ev(2, 250 + k * 20, 400));
      g.step(1 / 60); // the frame
    }
    expect(host.cam.x).toBe(0);
    g.pointerMove(ev(1, 340, 400));
    g.pointerMove(ev(2, 440, 400));
    g.step(1 / 60); // the frame
    expect(host.cam.x).toBeCloseTo(10, 6);
  });
});

describe('a pinch reads both thumbs once a frame', () => {
  it('a two-thumb pan at the deepest zoom stays at the deepest zoom (the browser sends one move per thumb)', () => {
    const { g, host } = setup({ x: 5000, y: 5000, z: 4 });
    g.pointerDown(ev(1, 150, 400));
    g.pointerDown(ev(2, 250, 400));
    for (let k = 1; k <= 20; k++) {
      // The leading thumb's move comes first: for a moment the thumbs are 30 px further apart than the hand made them.
      g.pointerMove(ev(2, 250 + k * 30, 400));
      g.pointerMove(ev(1, 150 + k * 30, 400));
      g.step(1 / 60);
    }
    expect(host.cam.z).toBe(4);
    expect(host.cam.x).toBeCloseTo(5000 - 600 / 4, 6);
  });

  it('a thumb that moves and lifts within one frame still counts its last move', () => {
    const { g, host } = setup();
    g.pointerDown(ev(1, 100, 400));
    g.pointerDown(ev(2, 200, 400));
    g.pointerMove(ev(1, 50, 400));
    g.pointerMove(ev(2, 250, 400));
    g.pointerUp(ev(2, 250, 400)); // no frame in between
    expect(host.cam.z).toBeCloseTo(2, 6);
  });
});

describe('zoom buttons, wheel and double tap from a pinched zoom', () => {
  it('step to the crisp zoom above or below', () => {
    expect(stepZoom(1.35, 1)).toBe(2);
    expect(stepZoom(1.35, -1)).toBe(1);
    expect(stepZoom(0.75, 1)).toBe(1);
    expect(stepZoom(0.75, -1)).toBe(0.5);
    // On a step: the next one.
    expect(stepZoom(1, 1)).toBe(2);
    expect(stepZoom(1, -1)).toBe(0.5);
    // A hair under a step counts as on it: + never moves only a hair.
    expect(stepZoom(0.99, 1)).toBe(2);
    expect(stepZoom(2.02, -1)).toBe(1);
    // Two steps, and the ends.
    expect(stepZoom(1.35, 2)).toBe(3);
    expect(stepZoom(1.35, -2)).toBe(0.5);
    expect(stepZoom(4, 1)).toBe(4);
    expect(stepZoom(0.125, -1)).toBe(0.125);
    expect(stepZoom(0.14, -1)).toBe(0.125);
    // Framed further out than the first step (FRAME_MIN): − never zooms in, + goes to the first step.
    expect(stepZoom(0.07, -1)).toBe(0.07);
    expect(stepZoom(0.07, 1)).toBe(0.125);
  });
});

describe('taps with a fat thumb', () => {
  it('a thumb rolling within 10 px is still a tap on touch', () => {
    const { g, calls } = setup();
    g.pointerDown(ev(1, 200, 400));
    // Up to 8 px out: past a mouse's slop, inside a thumb's.
    for (const [x, y] of [[204, 400], [193, 396], [207, 404], [197, 405], [203, 401]]) g.pointerMove(ev(1, x!, y!));
    g.pointerUp(ev(1, 203, 401));
    expect(calls.tap).toEqual([{ x: 203, y: 401 }]);
  });

  it('the same wobble with a mouse is a drag (6 px slop)', () => {
    const { g, calls } = setup();
    g.pointerDown(ev(1, 200, 400, 'mouse'));
    g.pointerMove(ev(1, 208, 400, 'mouse'));
    g.pointerUp(ev(1, 200, 400, 'mouse'));
    expect(calls.tap).toEqual([]);
  });

  it('a 20 px drag is not a tap, even when it comes back to where it started', () => {
    const { g, calls } = setup();
    g.pointerDown(ev(1, 200, 400));
    g.pointerMove(ev(1, 220, 400));
    g.pointerMove(ev(1, 200, 400));
    g.pointerUp(ev(1, 200, 400, 'touch', 200));
    expect(calls.tap).toEqual([]);
  });
});

describe('lost pointers', () => {
  it('pointercancel and lost capture forget the finger: the next one-thumb drag pans, never pinches', () => {
    for (const how of ['cancel', 'lost'] as const) {
      const { g, host, calls } = setup();
      g.pointerDown(ev(1, 100, 100));
      // iOS drops the touch: only a cancel (or lostpointercapture) arrives, no pointerup.
      g.pointerUp(ev(1, 100, 100), true);
      expect(g.count).toBe(0);
      expect(calls.tap).toEqual([]);
      g.pointerDown(ev(how === 'cancel' ? 2 : 3, 200, 400));
      g.pointerMove(ev(how === 'cancel' ? 2 : 3, 250, 400));
      expect(host.cam.z).toBe(1);
      expect(host.cam.x).toBeCloseTo(5000 - 50);
    }
  });

  it('a second up for the same finger (pointerup, then lostpointercapture) does nothing', () => {
    const { g, calls } = setup();
    g.pointerDown(ev(1, 100, 100));
    g.pointerUp(ev(1, 100, 100));
    g.pointerUp(ev(1, 100, 100), true);
    expect(calls.tap).toHaveLength(1);
  });

  it('a mouse press clears a stale touch', () => {
    const { g, host } = setup();
    g.pointerDown(ev(7, 300, 300)); // a touch whose up never came
    g.pointerDown(ev(1, 100, 100, 'mouse'));
    expect(g.count).toBe(1);
    g.pointerMove(ev(1, 140, 100, 'mouse'));
    expect(host.cam).toMatchObject({ x: 5000 - 40, z: 1 });
  });

  it('clear (window blur) forgets fingers mid-pinch and leaves the zoom where it was', () => {
    const { g, host, calls } = setup();
    g.pointerDown(ev(1, 100, 200));
    g.pointerDown(ev(2, 200, 200));
    g.pointerMove(ev(2, 230, 200));
    g.step(1 / 60); // the frame
    const at = { ...host.cam };
    g.clear();
    expect(g.count).toBe(0);
    expect(host.cam).toEqual(at);
    g.pointerUp(ev(1, 100, 200));
    expect(calls.tap).toEqual([]);
  });
});

describe('flick', () => {
  function flick(g: Gestures, pauseMs = 0) {
    g.pointerDown(ev(1, 300, 400));
    for (let i = 1; i <= 6; i++) g.pointerMove(ev(1, 300 - i * 20, 400)); // 20 px per 16 ms: 1250 px/s left
    g.pointerUp(ev(1, 180, 400, 'touch', 16 + pauseMs));
  }

  it('glides on in the flick direction and slows to a stop', () => {
    const { g, host } = setup();
    flick(g);
    expect(g.gliding).toBe(true);
    const x0 = host.cam.x;
    let frames = 0;
    let lastStep = Infinity;
    while (g.step(1 / 60) && frames < 600) {
      frames++;
      const step = host.cam.x - x0;
      expect(step).toBeGreaterThan(0); // finger went left, the camera goes right
      lastStep = step;
    }
    expect(g.gliding).toBe(false);
    expect(frames).toBeGreaterThan(10);
    expect(frames).toBeLessThan(120); // under 2 s
    expect(lastStep).toBeGreaterThan(100);
    expect(lastStep).toBeLessThan(400);
  });

  it('a new press stops the glide at once', () => {
    const { g, host } = setup();
    flick(g);
    g.step(1 / 60);
    g.pointerDown(ev(2, 200, 200));
    const at = { ...host.cam };
    expect(g.gliding).toBe(false);
    expect(g.step(1 / 60)).toBe(false);
    expect(host.cam).toEqual(at);
  });

  it('no glide with reduced motion, or after a pause', () => {
    const reduced = setup(undefined, true);
    flick(reduced.g);
    expect(reduced.g.gliding).toBe(false);
    const paused = setup();
    flick(paused.g, 120);
    expect(paused.g.gliding).toBe(false);
  });

  it('a wall stops the glide on that axis', () => {
    const { g, host } = setup({ x: 9990, y: 5000, z: 1 });
    flick(g);
    while (g.step(1 / 60));
    expect(host.cam.x).toBe(10000);
  });
});

describe('flick pause with a resting thumb', () => {
  it('a fast drag, then a thumb held still with sub-pixel wobble for 80 ms, never glides', () => {
    const { g } = setup();
    g.pointerDown(ev(1, 300, 400));
    for (let i = 1; i <= 6; i++) g.pointerMove(ev(1, 300 - i * 20, 400)); // 1250 px/s left
    // The digitizer still reports the resting thumb: ±0.4 px, every 16 ms, ~80 ms in all.
    for (const w of [0.4, -0.3, 0.2, -0.4, 0]) g.pointerMove(ev(1, 180 + w, 400 + w));
    g.pointerUp(ev(1, 180, 400, 'touch', 10)); // 90 ms after the thumb stopped
    expect(g.gliding).toBe(false);
  });
});

describe('three thumbs', () => {
  it('lifting the first of three does not jump, the other two pinch about their midpoint, and no lift taps', () => {
    const { g, host, calls } = setup();
    g.pointerDown(ev(1, 100, 300));
    g.pointerDown(ev(2, 200, 300));
    g.pointerDown(ev(3, 300, 300));
    g.pointerMove(ev(1, 110, 310));
    g.pointerMove(ev(2, 210, 310));
    g.step(1 / 60); // the frame
    const before = { ...host.cam };
    g.pointerUp(ev(1, 110, 310));
    expect(host.cam).toEqual(before); // 0 px jump
    const pinned = worldAt(host.cam, 255, 305); // midpoint of thumbs 2 (210,310) and 3 (300,300)
    g.pointerMove(ev(2, 180, 313));
    g.pointerMove(ev(3, 330, 297)); // spread about the same midpoint
    g.step(1 / 60); // the frame
    const now = worldAt(host.cam, 255, 305);
    expect(Math.hypot(now.x - pinned.x, now.y - pinned.y) * host.cam.z).toBeLessThan(0.01);
    expect(host.cam.z).toBeGreaterThan(before.z);
    g.pointerUp(ev(2, 180, 313));
    g.pointerUp(ev(3, 330, 297));
    expect(calls.tap).toEqual([]);
  });
});
