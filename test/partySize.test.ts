// Tables for 2 or 4 (Track 1, v1.2.0). The 4-person census is a second, slimmer pass: it must never touch the
// 2-person health (census_reads), it reads no far-day times, and the page lays its calendars over data.json.
import { describe, expect, it } from 'vitest';
import { CENSUS_DAYS, runCensus, TIMES_DAYS } from '../src/server/census.js';
import { Store, type RestaurantRow } from '../src/server/db.js';
import { buildMapData, buildPartyOverlay, STALE_MS, type Place } from '../src/server/mapData.js';
import type { Notice, Notifier } from '../src/server/notify.js';
import type { Platform } from '../src/server/platforms/types.js';
import { mergePartyOverlay } from '../src/map/data.js';
import { addDays } from '../src/server/time.js';

const NOW = new Date('2026-12-01T10:00:00Z');
const TODAY = '2026-12-01';
const place: Place = { lat: 52.37, lng: 4.89, area: 'Centrum', kind: 'bistro' };

function setup() {
  const store = new Store(':memory:');
  store.seedRestaurants([
    { id: 'a', name: 'Bistro A', platform: 'fake', platformUid: 'a', website: 'https://a.example', city: 'Amsterdam', address: null },
    { id: 'b', name: 'Bistro B', platform: 'fake', platformUid: 'b', website: null, city: 'Amsterdam', address: null },
  ]);
  const calls: string[] = [];
  const failing = new Set<string>();
  const platform = {
    label: 'Fake',
    // Every day open for 2; for 4 only the odd days of the month.
    calendar: async (r: RestaurantRow, dates: string[], party: number) => {
      calls.push(`calendar ${r.id} ${party}`);
      if (failing.has(`${r.id}:${party}`)) throw new Error('Fake 503');
      return new Map(dates.map((d) => [d, party === 4 && Number(d.slice(8)) % 2 === 0 ? 'full' : 'open'] as const));
    },
    getSlots: async (r: RestaurantRow, date: string, party: number) => (calls.push(`slots ${r.id} ${date} ${party}`), [{ time: party === 4 ? '18:00' : '20:00', open: true }]),
    bookingUrl: (r: RestaurantRow, date: string, time: string, party: number) => `https://book.example/${r.id}?date=${date}&time=${time}&p=${party}`,
  } as unknown as Platform;
  const places = { a: place, b: place };
  return { store, platforms: { fake: platform }, calls, failing, places };
}

describe('4-person census', () => {
  it('never writes census_reads, so a failed 4-person read leaves the 2-person map fresh', async () => {
    const s = setup();
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => NOW });
    const before = s.store.censusReads();
    expect(before.get('a')).toMatchObject({ readAt: NOW.toISOString(), error: null });
    s.failing.add('a:4');
    const later = new Date(NOW.getTime() + 3600_000);
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => later, party: 4, farSlots: false });
    expect(s.store.censusReads()).toEqual(before);
    // The 2-person map still shows Bistro A as read.
    const two = buildMapData({ store: s.store, platforms: s.platforms, places: s.places, optOut: new Set(), now: later });
    expect(two.restaurants.find((r) => r.id === 'a')!.d[0]).toBe('o');
  });

  it('never sends the 24 h alert for a failing 4-person read', async () => {
    const s = setup();
    const sent: Notice[] = [];
    const notifier: Notifier = { send: async (n) => (sent.push(n), true) };
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => NOW, notifier });
    s.failing.add('a:4');
    for (let h = 0; h <= 30; h += 6) {
      const at = new Date(NOW.getTime() + h * 3600_000);
      await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => at, notifier, party: 4, farSlots: false });
    }
    expect(sent).toHaveLength(0);
  });

  it('farSlots false reads times for the next TIMES_DAYS days only; the 2-person pass also reads far days', async () => {
    const s = setup();
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => NOW, party: 4, farSlots: false });
    const slots4 = s.calls.filter((c) => c.startsWith('slots a'));
    const near = Array.from({ length: TIMES_DAYS }, (_, i) => addDays(TODAY, i)).filter((d) => Number(d.slice(8)) % 2 === 1);
    expect(slots4).toEqual(near.map((d) => `slots a ${d} 4`));
    expect(s.calls).toContain('calendar a 4');
    s.calls.length = 0;
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => NOW });
    expect(s.calls.filter((c) => c.startsWith('slots a')).some((c) => c.split(' ')[2]! > addDays(TODAY, TIMES_DAYS - 1))).toBe(true);
  });

  it('keeps 2- and 4-person days apart', async () => {
    const s = setup();
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => NOW });
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => NOW, party: 4, farSlots: false });
    const two = buildMapData({ store: s.store, platforms: s.platforms, places: s.places, optOut: new Set(), now: NOW });
    const four = buildMapData({ store: s.store, platforms: s.platforms, places: s.places, optOut: new Set(), now: NOW, party: 4 });
    expect(four.partySize).toBe(4);
    const a2 = two.restaurants.find((r) => r.id === 'a')!;
    const a4 = four.restaurants.find((r) => r.id === 'a')!;
    expect(a2.d[1]).toBe('o'); // 2 Dec: open for two
    expect(a4.d[1]).toBe('f'); // and full for four
    expect(a2.t[TODAY]).toEqual(['20:00']);
    expect(a4.t[TODAY]).toEqual(['18:00']);
    expect(a4.book[TODAY]).toContain('p=4');
    expect(a4.link).toContain('p=4');
  });
});

describe('4-person freshness', () => {
  it('comes from day_states.read_at, not census_reads', async () => {
    const s = setup();
    // A fresh 2-person read, a 4-person read 7 hours older.
    const old = new Date(NOW.getTime() - STALE_MS - 3600_000);
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => old, party: 4, farSlots: false });
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => NOW });
    const four = buildMapData({ store: s.store, platforms: s.platforms, places: s.places, optOut: new Set(), now: NOW, party: 4 });
    const a4 = four.restaurants.find((r) => r.id === 'a')!;
    expect(a4.readAt).toBe(old.toISOString());
    expect(a4.d).toBe('?'.repeat(CENSUS_DAYS)); // stale: unknown, though census_reads is fresh
    // A new 4-person read makes it fresh again.
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => NOW, party: 4, farSlots: false });
    const again = buildMapData({ store: s.store, platforms: s.platforms, places: s.places, optOut: new Set(), now: NOW, party: 4 });
    expect(again.restaurants.find((r) => r.id === 'a')!.readAt).toBe(NOW.toISOString());
    expect(again.restaurants.find((r) => r.id === 'a')!.d[0]).toBe('o');
  });

  it('counts only radar watches of the same party size as live tables', async () => {
    const s = setup();
    const w = s.store.createWatch({ restaurantId: 'b', partySize: 2, weekdays: null, autoBook: false, dateFrom: null, dateTo: null, timeFrom: '18:00', timeTo: '22:00' }, NOW.toISOString());
    s.store.addSighting(w.id, addDays(TODAY, 4), '19:30', 'https://x', NOW.toISOString());
    const four = buildMapData({ store: s.store, platforms: s.platforms, places: s.places, optOut: new Set(), now: NOW, party: 4 });
    expect(four.restaurants.find((r) => r.id === 'b')!.t[addDays(TODAY, 4)]).toBeUndefined(); // a table for two is not one for four
    const two = buildMapData({ store: s.store, platforms: s.platforms, places: s.places, optOut: new Set(), now: NOW });
    expect(two.restaurants.find((r) => r.id === 'b')!.t[addDays(TODAY, 4)]).toEqual(['19:30']);
  });
});

describe('party overlay', () => {
  it('carries only calendar facts, and the merge swaps them over the base without losing a base fact', async () => {
    const s = setup();
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => NOW });
    await runCensus({ store: s.store, platforms: s.platforms, optOut: new Set(), now: () => NOW, party: 4, farSlots: false });
    const base = buildMapData({ store: s.store, platforms: s.platforms, places: s.places, optOut: new Set(), now: NOW });
    const overlay = buildPartyOverlay(buildMapData({ store: s.store, platforms: s.platforms, places: s.places, optOut: new Set(), now: NOW, party: 4 }));
    expect(Object.keys(overlay).sort()).toEqual(['days', 'generatedAt', 'partySize', 'restaurants', 'start', 'v']);
    for (const r of overlay.restaurants) expect(Object.keys(r).sort()).toEqual(['book', 'd', 'id', 'link', 'readAt', 't', 'win']);
    const merged = mergePartyOverlay(base, overlay);
    expect(merged.partySize).toBe(4);
    expect(merged.guides).toBe(base.guides);
    for (const r of merged.restaurants) {
      const b = base.restaurants.find((x) => x.id === r.id)!;
      const o = overlay.restaurants.find((x) => x.id === r.id)!;
      const { d, t, book, link, win, readAt, ...facts } = r;
      const { d: _d, t: _t, book: _b, link: _l, win: _w, readAt: _r, ...baseFacts } = b;
      expect(facts).toEqual(baseFacts);
      expect({ d, t, book, link, win, readAt }).toEqual({ d: o.d, t: o.t, book: o.book, link: o.link, win: o.win, readAt: o.readAt });
    }
    expect(base.restaurants[0]!.d).not.toBe(merged.restaurants[0]!.d); // the base is not changed in place
  });

  it('falls back to the base for another day, and shows a restaurant missing from the overlay as unknown', () => {
    const base = {
      v: 1, generatedAt: NOW.toISOString(), city: 'Amsterdam', partySize: 2, start: TODAY, days: 3, guides: [],
      restaurants: [
        { id: 'a', d: 'ooo', t: { [TODAY]: ['20:00'] }, book: { [TODAY]: 'x' }, link: 'l', win: 30, readAt: 'r' },
        { id: 'new', d: 'ooo', t: {}, book: {}, link: 'l2', win: 30, readAt: 'r' },
      ],
    } as never;
    const overlay = { v: 1 as const, generatedAt: '', partySize: 4, start: TODAY, days: 3, restaurants: [{ id: 'a', d: 'fff', t: {}, book: {}, link: 'l4', win: null, readAt: 'r4' }] };
    expect(mergePartyOverlay(base, { ...overlay, start: addDays(TODAY, -1) })).toBe(base);
    const m = mergePartyOverlay(base, overlay);
    expect(m.restaurants[0]).toMatchObject({ d: 'fff', link: 'l4', readAt: 'r4' });
    expect(m.restaurants[1]).toMatchObject({ d: '???', t: {}, book: {}, win: null, readAt: null, link: 'l2' });
  });
});
