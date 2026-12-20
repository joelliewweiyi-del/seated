/** Thumbs on the map: pan, pinch about the fingers' midpoint, flick, tap (thumb navigation fixes, 20 Dec 2026). */

export type Cam = { x: number; y: number; z: number };

export interface GestureHost {
  /** The camera now. */
  readonly cam: Cam;
  readonly reducedMotion: boolean;
  /** The canvas box on screen (getBoundingClientRect). */
  rect(): { left: number; top: number; width: number; height: number };
  /** Keeps a camera over the map and inside the zoom range. */
  clamp(p: Cam): Cam;
  /** Puts the camera at p at once, ending any flight. */
  move(p: Cam): void;
  /** A tap at client px. */
  tap(x: number, y: number): void;
}

export type PointerLike = { pointerId: number; clientX: number; clientY: number; pointerType?: string; timeStamp: number };

/** Below this many px apart two fingers do not scale yet: the ratio of tiny distances would jump. */
export const PINCH_MIN_PX = 10;
/** How far a press may wander and still be a tap: thumbs roll, mice do not. */
export const SLOP = { touch: 12, other: 6 };
/** A lift after a pause this long is a stop, not a flick. */
export const FLICK_PAUSE_MS = 80;
/** Velocity is read over the last this-many ms of the drag. */
const FLICK_WINDOW_MS = 100;
/** Moves within this many px of the last one are a resting thumb's wobble, not motion. */
const REST_PX = 1.5;
/** After a pinch the last thumb must pan this far on its own before its lift may glide: a thumb lifting a moment late never flings. */
export const PAN_AFTER_PINCH_PX = 20;
/** Slower than this (screen px per second) a lift does not glide. */
export const FLICK_MIN_SPEED = 150;
/** Glide friction: speed times this per second (about 0.4 s to a stop). */
export const FRICTION = 0.002;
/** The glide ends below this speed, in world px per second. */
const GLIDE_STOP = 2;

type Pinch = { d0: number; z0: number; wx: number; wy: number };

export class Gestures {
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: Pinch | null = null;
  /**
   * Fingers moved since the last frame. A pinch is applied once a frame, after every finger's move: the browser sends one
   * pointermove per finger, and between them one thumb has moved and the other not, which at a zoom wall would re-anchor
   * on a distance no hand made (a two-thumb pan at the deepest zoom would zoom out a little every frame).
   */
  private pending = false;
  private wasPinch = false;
  private down = { x: 0, y: 0 };
  private maxDist = 0;
  private slop = SLOP.other;
  /** Recent single-finger positions, for the flick. */
  private samples: Array<{ t: number; x: number; y: number }> = [];
  /** Glide velocity, world px per second. */
  private v: { x: number; y: number } | null = null;

  constructor(private host: GestureHost) {}

  /** Fingers on the glass now. */
  get count(): number {
    return this.pointers.size;
  }

  get gliding(): boolean {
    return this.v !== null;
  }

  pointerDown(e: PointerLike): void {
    // A mouse has one pointer: any left over is a lost touch or a missed up.
    if (e.pointerType === 'mouse' && this.pointers.size > 0) this.clear();
    this.flush();
    this.stop();
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 1) {
      this.wasPinch = false;
      this.down = { x: e.clientX, y: e.clientY };
      this.maxDist = 0;
      this.slop = e.pointerType === 'touch' ? SLOP.touch : SLOP.other;
      this.samples = [{ t: e.timeStamp, x: e.clientX, y: e.clientY }];
    } else {
      this.wasPinch = true;
      this.startPinch();
    }
  }

  /** False when the pointer is not pressed (a hover). */
  pointerMove(e: PointerLike): boolean {
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return false;
    this.stop();
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size >= 2 && this.pinch) {
      this.pending = true;
      return true;
    }
    this.maxDist = Math.max(this.maxDist, Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y));
    const c = this.host.cam;
    this.host.move(this.host.clamp({ x: c.x - (e.clientX - prev.x) / c.z, y: c.y - (e.clientY - prev.y) / c.z, z: c.z }));
    this.samples.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
    while (this.samples.length > 2 && e.timeStamp - this.samples[0]!.t > FLICK_WINDOW_MS) this.samples.shift();
    return true;
  }

  /** A finger lifts (pointerup), or the browser takes it away (pointercancel, lostpointercapture: cancelled). */
  pointerUp(e: PointerLike, cancelled = false): void {
    if (!this.pointers.has(e.pointerId)) return;
    this.flush();
    this.pointers.delete(e.pointerId);
    if (this.pointers.size >= 2) {
      this.startPinch();
      return;
    }
    if (this.pointers.size === 1) {
      // Two fingers to one: the other thumb pans on from where it is. Its own pan counts from here, for the flick.
      this.pinch = null;
      const [p] = [...this.pointers.values()];
      this.down = { x: p!.x, y: p!.y };
      this.maxDist = 0;
      this.samples = [{ t: e.timeStamp, x: p!.x, y: p!.y }];
      return;
    }
    this.pinch = null;
    if (this.wasPinch) {
      // The zoom stays where the thumbs left it (Joel, 20 Dec 2026: a snap to the next crisp step undid small pinches).
      // Never a tap; a glide only after a real one-thumb pan.
      this.wasPinch = false;
      if (!cancelled && this.maxDist >= PAN_AFTER_PINCH_PX) this.fling(e.timeStamp);
      return;
    }
    if (cancelled) return;
    if (this.maxDist < this.slop) {
      this.host.tap(e.clientX, e.clientY);
      return;
    }
    this.fling(e.timeStamp);
  }

  /** Forget every finger and the glide (window blur, page hidden). */
  clear(): void {
    this.pointers.clear();
    this.pinch = null;
    this.pending = false;
    this.samples = [];
    this.stop();
    this.wasPinch = false;
  }

  /** End the glide. */
  stop(): void {
    this.v = null;
  }

  /** One frame: the pinch since the last frame, or the glide; dt in seconds. True while the camera moves. */
  step(dt: number): boolean {
    if (this.flush()) return true;
    const v = this.v;
    if (!v) return false;
    const c = this.host.cam;
    const want = { x: c.x + v.x * dt, y: c.y + v.y * dt, z: c.z };
    const next = this.host.clamp(want);
    // A wall stops that axis.
    if (next.x !== want.x) v.x = 0;
    if (next.y !== want.y) v.y = 0;
    this.host.move(next);
    const k = Math.pow(FRICTION, dt);
    v.x *= k;
    v.y *= k;
    if (Math.hypot(v.x, v.y) < GLIDE_STOP) this.v = null;
    return true;
  }

  /** Applies the fingers' moves since the last frame. True if there were any. */
  private flush(): boolean {
    if (!this.pending) return false;
    this.pending = false;
    if (this.pinch && this.pointers.size >= 2) this.pinchMove();
    return true;
  }

  private local(p: { x: number; y: number }, r = this.host.rect()): { x: number; y: number } {
    return { x: p.x - r.left - r.width / 2, y: p.y - r.top - r.height / 2 };
  }

  private two(): { mid: { x: number; y: number }; d: number } {
    const [a, b] = [...this.pointers.values()];
    return { mid: { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 }, d: Math.hypot(a!.x - b!.x, a!.y - b!.y) };
  }

  /** Pin the world point under the midpoint of the first two fingers. */
  private startPinch(): void {
    const { mid, d } = this.two();
    const c = this.host.cam;
    const m = this.local(mid);
    this.pinch = { d0: d, z0: c.z, wx: c.x + m.x / c.z, wy: c.y + m.y / c.z };
  }

  private pinchMove(): void {
    const { mid, d } = this.two();
    let p = this.pinch!;
    // Fingers that started (almost) together scale only once they are apart; until then they pan.
    if (p.d0 < PINCH_MIN_PX && d >= PINCH_MIN_PX) {
      this.startPinch();
      p = this.pinch!;
    }
    const m = this.local(mid);
    const wantZ = p.d0 >= PINCH_MIN_PX ? (p.z0 * d) / p.d0 : p.z0;
    // The pinned world point stays under the midpoint: zoom and two-finger pan in one.
    const want = { x: p.wx - m.x / wantZ, y: p.wy - m.y / wantZ, z: wantZ };
    const got = this.host.clamp(want);
    this.host.move(got);
    // Held at a wall (zoom range or map edge): start the pinch again from here, so the thumbs turning back act at once.
    if (got.x !== want.x || got.y !== want.y || got.z !== want.z) this.pinch = { d0: d, z0: got.z, wx: got.x + m.x / got.z, wy: got.y + m.y / got.z };
  }

  private fling(t: number): void {
    const s = this.samples;
    this.samples = [];
    if (this.host.reducedMotion || s.length < 2) return;
    const last = s.at(-1)!;
    // A resting thumb still sends sub-pixel moves: the thumb stopped at the first sample of the still tail.
    let i = s.length - 1;
    while (i > 0 && Math.hypot(s[i - 1]!.x - last.x, s[i - 1]!.y - last.y) <= REST_PX) i--;
    if (t - s[i]!.t > FLICK_PAUSE_MS) return;
    // Speed over the window up to the lift: a still tail damps it.
    const first = s.find((p) => t - p.t <= FLICK_WINDOW_MS) ?? s[0]!;
    const dt = (t - first.t) / 1000;
    if (dt <= 0) return;
    const sx = (last.x - first.x) / dt;
    const sy = (last.y - first.y) / dt;
    if (Math.hypot(sx, sy) < FLICK_MIN_SPEED) return;
    const z = this.host.cam.z;
    this.v = { x: -sx / z, y: -sy / z };
  }
}
