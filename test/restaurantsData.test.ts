import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { censusTargets } from '../src/server/census';
import { Store } from '../src/server/db';
import type { Platform } from '../src/server/platforms/types';
import { loadCuratedRestaurants } from '../src/server/restaurants';

// Only `calendar` matters to censusTargets: the census reads systems that have one.
const withCalendar = { calendar: async () => [] } as unknown as Platform;

describe('data/restaurants.json (Dec 2026 moves)', () => {
  const store = new Store(':memory:');
  store.seedRestaurants(loadCuratedRestaurants());
  const rows = new Map(store.listRestaurants().map((r) => [r.id, r]));
  const targets = new Set(censusTargets(store.listRestaurants(), { tebi: withCalendar }, new Set()).map((r) => r.id));

  it('reads Gitane and Massalia on Tebi, with a real ledger id, in the census', () => {
    for (const id of ['gitane', 'restobar-massalia']) {
      const r = rows.get(id);
      expect(r?.platform, id).toBe('tebi');
      expect(r?.platformUid, id).toMatch(/^\d+_[0-9a-f]{64}$/);
      expect(targets.has(id), id).toBe(true);
    }
  });

  it('reads Christiaan Smit on Tebi in the census, placed on the map in Seated curated (Joel, 21 Dec 2026)', () => {
    const r = rows.get('christiaan-smit');
    expect(r?.platform).toBe('tebi');
    expect(r?.platformUid).toMatch(/^\d+_[0-9a-f]{64}$/);
    expect(targets.has('christiaan-smit')).toBe(true);
    const places = JSON.parse(readFileSync('data/map-places.json', 'utf8')) as Record<string, unknown>;
    const guides = JSON.parse(readFileSync('data/map-guides.json', 'utf8')) as { picks: Record<string, string[]> };
    expect(places['christiaan-smit']).toBeDefined();
    expect(guides.picks.seated).toContain('christiaan-smit');
  });

  it('keeps Meneer de Wit Heeft Honger out of the census and off the map: closed for good (Dec 2026)', () => {
    const r = rows.get('meneer-de-wit-heeft-honger');
    expect(r).toMatchObject({ platform: 'other', platformUid: null });
    expect(targets.has('meneer-de-wit-heeft-honger')).toBe(false);
    const optOut = JSON.parse(readFileSync('data/map-optout.json', 'utf8')) as Array<{ id: string }>;
    const guides = JSON.parse(readFileSync('data/map-guides.json', 'utf8')) as { picks: Record<string, string[]> };
    expect(optOut.map((o) => o.id)).toContain('meneer-de-wit-heeft-honger');
    expect(Object.values(guides.picks).flat()).not.toContain('meneer-de-wit-heeft-honger');
  });

  it('reads Toet and Troef on Frank in the census: their SevenRooms calendars are frozen (Dec 2026)', () => {
    const withFrank = new Set(censusTargets(store.listRestaurants(), { frank: withCalendar }, new Set()).map((r) => r.id));
    for (const id of ['toet', 'troef']) {
      const r = rows.get(id);
      expect(r?.platform, id).toBe('frank');
      expect(r?.platformUid, id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(withFrank.has(id), id).toBe(true);
    }
  });
});
