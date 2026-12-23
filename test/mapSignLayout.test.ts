// Signs never bury a neighbour: next-door restaurants each keep a board near in, and a pin under a board folds into its
// +n tab. The real places (data/map-places.json) through the real projection, laid out by src/map/signLayout.ts. No browser.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { World, type OursManifest, type SezManifest } from '../src/map/world';
import { layoutSigns, signHits, studBox, type Layout, type LayoutOptions, type Rect, type SignMarker, type Spot } from '../src/map/signLayout';

type M = SignMarker & { name: string; badge: string; ax: number; ay: number };

const sez = JSON.parse(readFileSync('src/map/public/sez/manifest.json', 'utf8')) as SezManifest;
const canal = JSON.parse(readFileSync('src/map/public/canal/manifest.json', 'utf8')) as OursManifest;
const world = new World(sez, './sez/', canal, './canal/', true);
const places = JSON.parse(readFileSync('data/map-places.json', 'utf8')) as Record<string, { lat: number; lng: number; roof?: number }>;
const names = new Map((JSON.parse(readFileSync('data/restaurants.json', 'utf8')) as Array<{ id: string; name: string }>).map((r) => [r.id, r.name]));

// A rank that differs per place but needs no calendar: free-looking places above the rest, like the map's signRank.
const rankOf = (id: string) => 100 + ([...id].reduce((t, c) => t * 31 + c.charCodeAt(0), 7) % 97);
const markers: M[] = Object.entries(places).map(([id, p]) => {
  const a = world.project(p.lat, p.lng, world.covers(p.lat, p.lng) ? p.roof ?? 10 : 0);
  return { id, name: names.get(id) ?? id, badge: '3 free', rank: rankOf(id), dim: false, michelin: null, ax: a.x, ay: a.y };
});
const byId = new Map(markers.map((m) => [m.id, m]));
// Pixelify Sans 13 px is about 7 px a letter, 12 px badges about 6.5: the same formula as measureSign.
const width = (m: M) => Math.ceil(m.name.length * 7) + Math.ceil(m.badge.length * 6.5) + 10 + 20;

const PAIRS = [
  ['cafe-de-klepel', 'christiaan-smit'],
  ['hoi-tin', 'kims-so-korean-food'],
  ['bacalar', 'bon-burger-noord'],
  ['euro-pizza', 'europa'],
  ['ciel-bleu', 'kiri'],
  ['euro-pizza', 'nikotin'],
] as const;
const SCREENS = [
  { name: 'desktop', W: 1440, H: 900, safe: { top: 64, right: 0, bottom: 0, left: 0 } },
  { name: 'phone', W: 390, H: 844, safe: { top: 110, right: 0, bottom: 60, left: 0 } },
];

/** The view render.ts draws: the camera on a point, markers projected and snapped to whole pixels. */
function view(at: { x: number; y: number }, z: number, W: number, H: number, list: M[] = markers): Array<Spot<M>> {
  const spots: Array<Spot<M>> = [];
  for (const m of list) {
    const x = Math.round((m.ax - at.x) * z + W / 2);
    const y = Math.round((m.ay - at.y) * z + H / 2);
    if (x < -120 || y < -60 || x > W + 120 || y > H + 60) continue;
    spots.push({ m, x, y });
  }
  return spots;
}
const opts = (z: number, s: (typeof SCREENS)[number], extra: Partial<LayoutOptions<M>> = {}): LayoutOptions<M> => ({
  z, W: s.W, H: s.H, safe: s.safe, controls: [], selected: null, hovered: null, width, tag: () => 0, ...extra,
});
const rectOf = (b: Layout<M>['boards'][number]): Rect => ({ x: b.left, y: b.top, w: b.w, h: b.h });
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const mid = (a: string, b: string) => ({ x: (byId.get(a)!.ax + byId.get(b)!.ax) / 2, y: (byId.get(a)!.ay + byId.get(b)!.ay) / 2 });

/** The invariants every frame keeps; returns the layout for more checks. */
function check(spots: Array<Spot<M>>, o: LayoutOptions<M>, label: string): Layout<M> {
  const L = layoutSigns(spots, o);
  const s = o.safe;
  const shown = spots.filter((d) => !(d.y < s.top || d.y > o.H - s.bottom + 20 || d.x < s.left || d.x > o.W - s.right));
  // 1. Every marker in view is a board, a free-standing pin, in a numbered pin, or counted in a board's +n.
  const ids = [...L.boards.map((b) => b.d.m.id), ...L.pins.map((d) => d.m.id), ...L.clusters.flatMap((g) => g.members.map((d) => d.m.id))];
  expect(new Set(ids).size, `${label}: a marker counted twice`).toBe(ids.length);
  const folded = L.boards.reduce((t, b) => t + b.folded, 0);
  expect(ids.length + folded, `${label}: markers lost`).toBe(shown.length);
  for (const d of L.pins) for (const b of L.boards) expect(overlap(studBox(d.x, d.y, 0), rectOf(b)), `${label}: ${d.m.id} buried under ${b.d.m.id}`).toBe(false);
  // 2. No two boards overlap.
  for (let i = 0; i < L.boards.length; i++)
    for (let j = i + 1; j < L.boards.length; j++)
      expect(overlap(rectOf(L.boards[i]!), rectOf(L.boards[j]!)), `${label}: ${L.boards[i]!.d.m.id} over ${L.boards[j]!.d.m.id}`).toBe(false);
  // 3. Each post rises from its own board, standing on the board's own width, under it.
  for (const b of L.boards) {
    expect(b.d.x, `${label}: ${b.d.m.id} post left of its board`).toBeGreaterThanOrEqual(b.left);
    expect(b.d.x, `${label}: ${b.d.m.id} post right of its board`).toBeLessThanOrEqual(b.left + b.w);
    expect(b.top + b.h, `${label}: ${b.d.m.id} board below its roof`).toBeLessThanOrEqual(b.d.y);
  }
  return L;
}

describe('sign layout over the real close pairs', () => {
  for (const s of SCREENS)
    for (const [a, b] of PAIRS)
      for (const z of [1, 2, 3, 4])
        it(`${s.name} z=${z}: ${a} and ${b} keep the invariants${z === 4 || (z === 2 && a === 'cafe-de-klepel') ? ' and both have a board' : ''}`, () => {
          const L = check(view(mid(a, b), z, s.W, s.H), opts(z, s), `${s.name} z=${z} ${a}/${b}`);
          const boards = new Set(L.boards.map((x) => x.d.m.id));
          // 4. Klepel and Smit both named at z=2; every pair both named at the closest zoom.
          if (z === 4 || (z === 2 && a === 'cafe-de-klepel')) {
            expect(boards.has(a), `${a} has no board`).toBe(true);
            expect(boards.has(b), `${b} has no board`).toBe(true);
          }
        });

  it('far out (z < 1) the real city keeps the invariants: no pin is drawn under a board', () => {
    for (const z of [0.125, 0.25, 0.5]) for (const s of SCREENS) check(view(mid('cafe-de-klepel', 'christiaan-smit'), z, s.W, s.H), opts(z, s), `${s.name} z=${z}`);
  });

  it('a board steps clear of the zoom buttons', () => {
    const s = SCREENS[0]!;
    const spots = view(mid('cafe-de-klepel', 'christiaan-smit'), 2, s.W, s.H);
    const klepel = spots.find((d) => d.m.id === 'cafe-de-klepel')!;
    const controls = [{ x: klepel.x - 20, y: klepel.y - 40, w: 40, h: 20 }];
    const L = check(spots, opts(2, s, { controls }), 'controls');
    for (const b of L.boards) expect(overlap(rectOf(b), controls[0]!), b.d.m.id).toBe(false);
  });
});

describe('sign layout rules', () => {
  const s = SCREENS[0]!;
  const fake = (id: string, rank: number, extra: Partial<M> = {}): M => ({ id, name: `Place ${id}`, badge: '3 free', rank, dim: false, michelin: null, ax: 0, ay: 0, ...extra });

  it('places at the very same spot stack on one post, the same way whatever order they come in (5)', () => {
    const ms = [fake('a', 200), fake('b', 200), fake('c', 150)];
    const spots = ms.map((m) => ({ m, x: 700, y: 500 }));
    const one = check(spots, opts(2, s), 'same spot');
    const two = layoutSigns([...spots].reverse(), opts(2, s));
    expect(one.boards.map((b) => b.d.m.id).sort()).toEqual(['a', 'b', 'c']);
    const slots = (L: Layout<M>) => Object.fromEntries(L.boards.map((b) => [b.d.m.id, [b.left, b.top]]));
    expect(slots(two)).toEqual(slots(one));
    // The higher rank (then the id) keeps the lowest board; the others climb above it.
    const top = slots(one);
    expect(top.a![1]).toBeGreaterThan(top.b![1]!);
    expect(top.b![1]).toBeGreaterThan(top.c![1]!);
  });

  it('pointing at a neighbour or opening it never moves the other boards (6)', () => {
    for (const [a, b] of PAIRS)
      for (const z of [1, 2, 4]) {
        const spots = view(mid(a, b), z, s.W, s.H);
        const base = layoutSigns(spots, opts(z, s));
        const slots = (L: Layout<M>) => new Map(L.boards.map((x) => [x.d.m.id, `${x.left},${x.top}`]));
        const was = slots(base);
        for (const extra of [{ hovered: b }, { selected: b }, { hovered: a }, { selected: a, hovered: b }]) {
          const now = slots(layoutSigns(spots, opts(z, s, extra)));
          for (const [id, at] of was) expect(now.get(id), `${a}/${b} z=${z} ${JSON.stringify(extra)}: ${id} moved`).toBe(at);
        }
      }
  });

  it('far out, a pin under a board is not drawn but counted on the board as +n (7)', () => {
    const big = fake('big', 400);
    const small = fake('small', 100, { pin: true });
    const L = check([{ m: big, x: 500, y: 500 }, { m: small, x: 505, y: 498 }], opts(0.5, s), 'burial');
    expect(L.pins.map((d) => d.m.id)).toEqual([]);
    expect(L.boards.map((b) => [b.d.m.id, b.folded])).toEqual([['big', 1]]);
    // A pin clear of the board stays a pin and counts nowhere else.
    const clear = check([{ m: big, x: 500, y: 500 }, { m: small, x: 500, y: 700 }], opts(0.5, s), 'clear');
    expect(clear.pins.map((d) => d.m.id)).toEqual(['small']);
    expect(clear.boards[0]!.folded).toBe(0);
    expect(clear.boards[0]!.foldedAt).toBeNull();
  });

  it('a tap on +n zooms in on the hidden pins, not on the tab at the board corner', () => {
    const big = fake('big', 400);
    const pins = [fake('p1', 100, { pin: true }), fake('p2', 90, { pin: true })];
    const L = layoutSigns([{ m: big, x: 500, y: 500 }, { m: pins[0]!, x: 470, y: 480 }, { m: pins[1]!, x: 480, y: 490 }], opts(0.5, s));
    const b = L.boards.find((x) => x.d.m.id === 'big')!;
    expect(b.folded).toBe(2);
    expect(b.foldedAt).toEqual({ x: 475, y: 485 });
  });

  it("a board's taps cover the board and its post, never the ground beside the post (8)", () => {
    for (const [x, y, left, top, w] of [[500, 500, 420, 468, 160], [500, 500, 492, 418, 120]] as const) {
      const hits = signHits(x, y, { left, top, w, h: 22 });
      for (const r of hits) {
        const inBoard = r.x >= left && r.x + r.w <= left + w && r.y >= top && r.y + r.h <= top + 22;
        const inPost = r.x >= x - 5 && r.x + r.w <= x + 5 && r.y >= top + 22 && r.y + r.h <= y;
        expect(inBoard || inPost, JSON.stringify(r)).toBe(true);
      }
      // A point 8 px beside the post, under the board, is free for a neighbour.
      const at = (px: number, py: number) => hits.some((r) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h);
      expect(at(x + 8, y - 4)).toBe(false);
      expect(at(x, y - 4)).toBe(true);
    }
  });

  it('near in, a board steps clear of an off-lens pin instead of hiding it', () => {
    const named = fake('named', 400);
    const off = fake('off', 100, { pin: true });
    const L = check([{ m: named, x: 500, y: 500 }, { m: off, x: 510, y: 492 }], opts(2, s), 'off-lens');
    expect(L.pins.map((d) => d.m.id)).toEqual(['off']);
    expect(L.boards.map((b) => b.d.m.id)).toEqual(['named']);
  });

  it('framed further out than the first step, a place at the edge of a phone keeps its name: the board hangs inward', () => {
    const s = SCREENS[1]!;
    const at = (id: string, x: number): Spot<M> => ({ m: { ...byId.get(id)!, id, rank: 500 }, x, y: 400 });
    const L = check([at('cafe-de-klepel', 28), at('alba', s.W - 28)], opts(0.07, s), 'framed');
    expect(L.boards.map((b) => b.d.m.id).sort()).toEqual(['alba', 'cafe-de-klepel']);
    for (const b of L.boards) {
      expect(b.left).toBeGreaterThanOrEqual(0);
      expect(b.left + b.w).toBeLessThanOrEqual(s.W);
    }
  });
});
