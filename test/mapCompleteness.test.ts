// Every restaurant on the live public map is complete and visible: placed on our art, a board of its own when the
// camera is on it, and every data file the card and the AI search read has its entry. The live set is the one
// buildMapData shows (src/server/mapData.ts): Amsterdam, placed, not opted out, never Esra. A new restaurant that
// misses a file fails here before it reaches seated.food (v1.1.1, 22 Dec 2026).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { World, type OursManifest, type SezManifest } from '../src/map/world';
import { layoutSigns, type Rect, type SignMarker, type Spot } from '../src/map/signLayout';
import { loadOptOut, loadPlaces } from '../src/server/mapData';
import { createPlatforms } from '../src/server/platforms/index';
import { loadCuratedRestaurants } from '../src/server/restaurants';
import { platformName } from '../src/shared/platforms';

const json = <T>(f: string) => JSON.parse(readFileSync(f, 'utf8')) as T;
const places = loadPlaces();
const optOut = loadOptOut();
const platforms = createPlatforms();
const live = loadCuratedRestaurants().filter((r) => r.city === 'Amsterdam' && places[r.id] && !optOut.has(r.id) && !/^esra/i.test(r.name));
const readable = (r: (typeof live)[number]) => Boolean(platforms[r.platform]?.calendar && r.platformUid);

const hours = json<{ restaurants: Record<string, { open: string[] }> }>('data/map-hours.json').restaurants;
const extras = json<{ restaurants: Record<string, { vibe?: string[]; note?: string }> }>('data/map-extras.json').restaurants;
const social = json<Record<string, unknown>>('data/map-social.json');
const about = json<Record<string, { text: string }>>('data/map-about.json');

/** Tebi and Frank say "unavailable" for both closed and sold out; only a seasonal programme has no fixed weekdays. */
const NO_FIXED_DAYS = new Set(['tannay']);
/** Sites that refuse to be read by a script, so they have no data/map-about.json entry. None today. */
const ABOUT_BLOCKED = new Set<string>([]);
const TEBI_TOKEN = /^\d+_[0-9a-f]{64}$/;
const GUESTPLAN_UID = /^[0-9a-f]{40}:\d+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('the live map set', () => {
  it('is the 86 restaurants seated.food shows', () => {
    expect(live.length).toBe(86);
  });

  it('every readable Tebi or Frank restaurant knows its opening days (else sold out reads "No tables online")', () => {
    const missing = live.filter((r) => (r.platform === 'tebi' || r.platform === 'frank') && readable(r) && !NO_FIXED_DAYS.has(r.id) && !hours[r.id]?.open.length);
    expect(missing.map((r) => r.id)).toEqual([]);
  });

  it('every restaurant has a vibe for the AI search', () => {
    expect(live.filter((r) => !extras[r.id]?.vibe?.length).map((r) => r.id)).toEqual([]);
  });

  it('every restaurant has a social entry (Instagram, photo or a deliberate null)', () => {
    expect(live.filter((r) => !social[r.id]).map((r) => r.id)).toEqual([]);
  });

  it('every restaurant with a website has what that site says about itself', () => {
    expect(live.filter((r) => r.website && !ABOUT_BLOCKED.has(r.id) && !about[r.id]?.text).map((r) => r.id)).toEqual([]);
  });

  it('every restaurant can be reached: a website or a calendar Seated reads', () => {
    expect(live.filter((r) => !r.website && !readable(r)).map((r) => r.id)).toEqual([]);
  });

  it('reads Toet and Troef on Frank, not their frozen SevenRooms calendars, and keeps closed Meneer de Wit off the map', () => {
    for (const id of ['toet', 'troef']) {
      const r = live.find((x) => x.id === id);
      expect(r?.platform, id).toBe('frank');
      expect(r?.platformUid, id).toMatch(UUID);
    }
    expect(optOut.has('meneer-de-wit-heeft-honger')).toBe(true);
    expect(live.some((r) => r.id === 'meneer-de-wit-heeft-honger')).toBe(false);
  });

  it('reads the four restaurants that left Zenchef on their new systems, not their frozen Zenchef calendars', () => {
    for (const [id, platform, uid] of [
      ['cafe-de-klepel', 'tebi', TEBI_TOKEN],
      ['la-vallade', 'tebi', TEBI_TOKEN],
      ['salmuera', 'frank', UUID],
      ['showw', 'frank', UUID],
    ] as const) {
      const r = live.find((x) => x.id === id);
      expect(r?.platform, id).toBe(platform);
      expect(r?.platformUid, id).toMatch(uid);
    }
  });

  // Franzen and Wils only linked to their site while they had a calendar Seated can read (browser audit, 23 Dec 2026).
  it('reads Franzen on Tebi, and Wils and Vis aan de Schelde on Guestplan', () => {
    for (const [id, platform, uid] of [
      ['franzen', 'tebi', TEBI_TOKEN],
      ['wils', 'guestplan', GUESTPLAN_UID],
      ['vis-aan-de-schelde', 'guestplan', GUESTPLAN_UID],
    ] as const) {
      const r = live.find((x) => x.id === id);
      expect(r?.platform, id).toBe(platform);
      expect(r?.platformUid, id).toMatch(uid);
      expect(r && readable(r), id).toBe(true);
    }
  });

  // The card says "Books through TheFork": a system Seated cannot read reaches the map as its raw id (23 Dec 2026).
  it('names every booking system it cannot read, never by its raw id', () => {
    const ids = new Set(live.filter((r) => !platforms[r.platform]).map((r) => r.platform));
    expect(ids).toContain('thefork');
    expect([...ids].filter((id) => platformName(id) === id)).toEqual([]);
    expect(platformName('thefork')).toBe('TheFork');
  });

  // Seated is a dinner map (Joel, 22 Dec 2026).
  it('keeps the daytime-only Carmen and KIRI off the map and out of every guide', () => {
    const { picks } = json<{ picks: Record<string, string[]> }>('data/map-guides.json');
    for (const id of ['carmen', 'kiri']) {
      expect(optOut.has(id), id).toBe(true);
      expect(live.some((r) => r.id === id), id).toBe(false);
      expect(Object.keys(picks).filter((g) => picks[g]!.includes(id)), id).toEqual([]);
    }
  });

  it('every restaurant serves dinner: no research note says otherwise (word a dinner place\'s lunch note without "lunch only")', () => {
    expect(live.filter((r) => /\b(no dinner|lunch only|breakfast and lunch only)\b/i.test(extras[r.id]?.note ?? '')).map((r) => r.id)).toEqual([]);
  });
});

describe('every live restaurant is visible on our art', () => {
  const sez = json<SezManifest>('src/map/public/sez/manifest.json');
  const canal = json<OursManifest>('src/map/public/canal/manifest.json');
  const world = new World(sez, './sez/', canal, './canal/', true);
  const names = new Map(live.map((r) => [r.id, r.name]));

  it('stands on drawn art, never on fog', () => {
    expect(live.filter((r) => !world.covers(places[r.id]!.lat, places[r.id]!.lng)).map((r) => r.id)).toEqual([]);
  });

  it('shows Hakata Senpachi, booked on its own site, on drawn art next door to Vis aan de Schelde', () => {
    const r = live.find((x) => x.id === 'hakata-senpachi');
    expect(r).toMatchObject({ platform: 'thefork', platformUid: null, website: 'https://hakatasenpachi.com/' });
    expect(world.covers(places['hakata-senpachi']!.lat, places['hakata-senpachi']!.lng)).toBe(true);
  });

  type M = SignMarker & { name: string; badge: string; ax: number; ay: number };
    const markers: M[] = live.map((r) => {
    const p = places[r.id]!;
    const a = world.project(p.lat, p.lng, p.roof ?? 10);
    return { id: r.id, name: names.get(r.id)!, badge: '3 free', rank: 100, dim: false, michelin: null, ax: a.x, ay: a.y };
  });
  // The same width formula as test/mapSignLayout.test.ts and measureSign: Pixelify 13 px names, 12 px badges.
  const width = (m: M) => Math.ceil(m.name.length * 7) + Math.ceil(m.badge.length * 6.5) + 10 + 20;
  const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const SCREENS = [
    { name: 'desktop', W: 1440, H: 900, safe: { top: 64, right: 402, bottom: 0, left: 0 } },
    { name: 'phone', W: 390, H: 844, safe: { top: 110, right: 0, bottom: 60, left: 0 } },
  ];

  for (const s of SCREENS)
    for (const z of [1, 2, 4])
      it(`${s.name} z=${z}: the camera on any restaurant shows its own whole board, clear of every other board`, () => {
        const problems: string[] = [];
        // The camera centres the restaurant in the map left free by the panels (centred() in App.tsx).
        const cx = (s.safe.left + s.W - s.safe.right) / 2;
        const cy = (s.safe.top + s.H - s.safe.bottom) / 2 + 24;
        for (const c of markers) {
          const spots: Array<Spot<M>> = [];
          for (const m0 of markers) {
            // Worst case: the restaurant in view has the lowest rank, every neighbour the highest.
            const m = m0.id === c.id ? { ...m0, rank: 1 } : { ...m0, rank: 999 };
            const x = Math.round((m.ax - c.ax) * z + cx);
            const y = Math.round((m.ay - c.ay) * z + cy);
            if (x < -120 || y < -60 || x > s.W + 120 || y > s.H + 60) continue;
            spots.push({ m, x, y });
          }
          const L = layoutSigns(spots, { z, W: s.W, H: s.H, safe: s.safe, controls: [], selected: null, hovered: null, width, tag: () => 0 });
          const own = L.boards.find((b) => b.d.m.id === c.id);
          if (!own) {
            problems.push(`${c.id}: no board`);
            continue;
          }
          if (own.w < width(c)) problems.push(`${c.id}: board cut to ${own.w} of ${width(c)} px`);
          if (own.left < s.safe.left || own.left + own.w > s.W - s.safe.right || own.top < s.safe.top || own.top + own.h > s.H - s.safe.bottom)
            problems.push(`${c.id}: board off screen`);
          const rect = { x: own.left, y: own.top, w: own.w, h: own.h };
          for (const b of L.boards) if (b !== own && overlap(rect, { x: b.left, y: b.top, w: b.w, h: b.h })) problems.push(`${c.id}: board under ${b.d.m.id}`);
        }
        expect(problems).toEqual([]);
      });
});
