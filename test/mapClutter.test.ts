// Small life on the map: the candle flicker in the card's room and the boats on the IJ and the Amstel. No browser.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { BOAT_PALETTE, BOAT_ROUTES, BOAT_TICK_MS, boatAt, boatCells, boatsInView, projectBoats } from '../src/map/boats';
import { drawRoom } from '../src/map/room';
import { World, type SezManifest } from '../src/map/world';
import type { Status } from '../src/map/data';

const changed = (a: Uint32Array, b: Uint32Array) => a.reduce((n, v, i) => n + (v !== b[i] ? 1 : 0), 0);

describe('candle flicker', () => {
  const kinds = ['bistro', 'fine', 'wine', 'omakase', 'cafe'];

  it('frame 1 moves only the flames on free tables: a handful of pixels, nothing else in the room', () => {
    for (const kind of kinds) {
      const still = drawRoom({ kind, status: 'open', free: 3, seed: 7 });
      const lit = drawRoom({ kind, status: 'open', free: 3, seed: 7, frame: 1 });
      const n = changed(still.data, lit.data);
      expect(n, kind).toBeGreaterThan(0);
      // At most 3 free tables x (the tip and its old place, and 8 glow dots moved) = 30 pixels.
      expect(n, kind).toBeLessThanOrEqual(30);
    }
  });

  it('frame 0 is the room as it was drawn before, and frame 1 changes nothing without a free table', () => {
    expect(changed(drawRoom({ kind: 'bistro', status: 'open', free: 3, seed: 7 }).data, drawRoom({ kind: 'bistro', status: 'open', free: 3, seed: 7, frame: 0 }).data)).toBe(0);
    for (const status of ['full', 'closed', 'unknown'] as Status[]) {
      const a = drawRoom({ kind: 'bistro', status, free: 0, seed: 7 });
      const b = drawRoom({ kind: 'bistro', status, free: 0, seed: 7, frame: 1 });
      expect(changed(a.data, b.data), status).toBe(0);
    }
  });
});

describe('boats', () => {
  it('use none of the fog tones or the near-me grey, so pixel checks on the map stay true', () => {
    for (const no of ['#6e6878', '#a8a4bc', '#bbb7cb', '#cecbda', '#e3e1ea']) expect(BOAT_PALETTE).not.toContain(no);
    for (const kind of ['launch', 'cargo', 'ferry'] as const) for (const [, , colour] of boatCells(kind)) expect(BOAT_PALETTE).toContain(colour);
  });

  const sez = JSON.parse(readFileSync('src/map/public/sez/manifest.json', 'utf8')) as SezManifest;
  const canal = JSON.parse(readFileSync('src/map/public/canal/manifest.json', 'utf8'));
  const world = new World(sez, './sez/', canal, './canal/', true);
  const boats = projectBoats((lat, lng) => world.project(lat, lng));
  const art = canal.levels[0] as { k: number; x: number; y: number; w: number; h: number };

  it('sail on our art, inside the world, and move from one step to the next', () => {
    expect(boats).toHaveLength(BOAT_ROUTES.length);
    for (const [lat, lng] of BOAT_ROUTES.flatMap((r) => r.path)) expect(world.covers(lat, lng)).toBe(true);
    for (const b of boats) {
      const seen = new Set<string>();
      for (let t = 0; t < 600_000; t += 7 * BOAT_TICK_MS) {
        const p = boatAt(b, t);
        for (const v of [p.x, p.y, p.dx, p.dy]) expect(Number.isFinite(v)).toBe(true);
        // Inside our art's sharpest level (it reaches past his box, world.width x world.height).
        expect(p.x).toBeGreaterThanOrEqual(art.x);
        expect(p.y).toBeGreaterThanOrEqual(art.y);
        expect(p.x).toBeLessThan(art.x + art.w);
        expect(p.y).toBeLessThan(art.y + art.h);
        // On the route: never past its ends.
        const xs = b.pts.map((q) => q.x), ys = b.pts.map((q) => q.y);
        expect(p.x).toBeGreaterThanOrEqual(Math.min(...xs) - 0.001);
        expect(p.x).toBeLessThanOrEqual(Math.max(...xs) + 0.001);
        expect(p.y).toBeGreaterThanOrEqual(Math.min(...ys) - 0.001);
        expect(p.y).toBeLessThanOrEqual(Math.max(...ys) + 0.001);
        seen.add(`${Math.round(p.x)},${Math.round(p.y)}`);
      }
      expect(seen.size).toBeGreaterThan(10);
      // Mid-leg, a step later is a different place.
      const a = boatAt(b, 1000), c = boatAt(b, 1000 + BOAT_TICK_MS);
      expect(Math.hypot(a.x - c.x, a.y - c.y)).toBeGreaterThan(0);
    }
  });

  it('count as on screen over the IJ and the Amstel, and not far away, so a view without boats redraws nothing for them', () => {
    const around = (lat: number, lng: number, half = 1200) => {
      const p = world.project(lat, lng);
      return { x0: p.x - half, y0: p.y - half / 2, x1: p.x + half, y1: p.y + half / 2 };
    };
    for (let t = 0; t < 600_000; t += 30_000) {
      expect(boatsInView(boats, t, around(52.3815, 4.904, 2400))).toBe(true); // the IJ behind Centraal
      expect(boatsInView(boats, t, around(52.3651, 4.9019, 400))).toBe(true); // the Amstel by the Magere Brug
      expect(boatsInView(boats, t, around(52.3584, 4.8686))).toBe(false); // Oud-Zuid, by the Vondelpark
      expect(boatsInView(boats, t, around(52.391, 4.84))).toBe(false); // Sloterdijk
    }
  });
});
