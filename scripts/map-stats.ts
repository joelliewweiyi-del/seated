// How ready the public map's data is (v1.2.0): the live restaurants (the set buildMapData shows), how many each booking
// system reads, and how many have a photo, an Instagram, a phone, a price, vibes and opening days. With a Supabase token
// it adds the characters and lists of the map's backend (read-only counts); without one it says so and goes on.
// Vercel Web Analytics has no documented read API, so visits are not here.
//   npx tsx scripts/map-stats.ts
//   SUPABASE_ACCESS_TOKEN=$(op item get "Supabase CLI:supabase" --vault bara-dev --fields password --reveal) npx tsx scripts/map-stats.ts
import { readFileSync } from 'node:fs';
import { loadOptOut, loadPlaces } from '../src/server/mapData.js';
import { createPlatforms } from '../src/server/platforms/index.js';
import { loadCuratedRestaurants } from '../src/server/restaurants.js';

const SEATED_PROJECT = 'vczosuhhqvzombqtlscc'; // as in scripts/api-schema.ts (importing it would run it)

export interface StatsInput {
  live: Array<{ id: string; platform: string; readable: boolean }>;
  social: Record<string, { ig: string | null; photo: string | null }>;
  phones: Record<string, { phone: string | null }>;
  extras: Record<string, { price: unknown; vibe?: string[] }>;
  hours: Record<string, { open: string[] }>;
}

export interface Readiness {
  live: number;
  readable: number;
  /** Readable restaurants per booking system, most first. */
  byPlatform: Array<[string, number]>;
  photos: number;
  ig: number;
  phones: number;
  prices: number;
  vibes: number;
  hours: number;
}

/** Counts over the live restaurants only: an entry for a restaurant off the map counts for nothing. */
export function readiness(x: StatsInput): Readiness {
  const has = (f: (id: string) => unknown) => x.live.filter((r) => f(r.id)).length;
  const by = new Map<string, number>();
  for (const r of x.live) if (r.readable) by.set(r.platform, (by.get(r.platform) ?? 0) + 1);
  return {
    live: x.live.length,
    readable: x.live.filter((r) => r.readable).length,
    byPlatform: [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    photos: has((id) => x.social[id]?.photo),
    ig: has((id) => x.social[id]?.ig),
    phones: has((id) => x.phones[id]?.phone),
    prices: has((id) => x.extras[id]?.price),
    vibes: has((id) => x.extras[id]?.vibe?.length),
    hours: has((id) => x.hours[id]?.open.length),
  };
}

export function formatReadiness(s: Readiness): string {
  const row = (label: string, n: number) => `  ${label.padEnd(10)} ${String(n).padStart(3)} / ${s.live}`;
  return [
    `Live map   ${s.live}`,
    `Readable   ${s.readable}   ${s.byPlatform.map(([p, n]) => `${p} ${n}`).join(', ')}`,
    row('Photos', s.photos),
    row('Instagram', s.ig),
    row('Phones', s.phones),
    row('Prices', s.prices),
    row('Vibes', s.vibes),
    row('Hours', s.hours),
  ].join('\n');
}

/** Read-only counts from the map's Supabase project, or why there are none. */
async function supabase(): Promise<string> {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!token) return 'Supabase   skipped: SUPABASE_ACCESS_TOKEN is not set (1Password bara-dev, "Supabase CLI:supabase").';
  const sql = `select (select count(*) from seated.accounts)::int as characters,
    (select count(*) from seated.lists)::int as lists,
    (select count(*) from seated.lists where public and not hidden and cardinality(places) >= 3)::int as community`;
  try {
    const res = await fetch(`https://api.supabase.com/v1/projects/${SEATED_PROJECT}/database/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: sql, read_only: true }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return `Supabase   skipped: answered ${res.status}. A 401 needs a new token in 1Password; a paused project wakes from the dashboard.`;
    const [c] = (await res.json()) as Array<{ characters: number; lists: number; community: number }>;
    return `Supabase   ${c!.characters} characters, ${c!.lists} lists, ${c!.community} in Community (public, 3+ places)`;
  } catch (err) {
    return `Supabase   skipped: not reachable (${err instanceof Error ? err.message : err}). Nothing to do offline.`;
  }
}

async function main() {
  const json = <T>(f: string) => JSON.parse(readFileSync(f, 'utf8')) as T;
  const places = loadPlaces();
  const optOut = loadOptOut();
  const platforms = createPlatforms();
  // The live set, as buildMapData shows it: Amsterdam, placed, not opted out, never Esra.
  const live = loadCuratedRestaurants()
    .filter((r) => r.city === 'Amsterdam' && places[r.id] && !optOut.has(r.id) && !/^esra/i.test(r.name))
    .map((r) => ({ id: r.id, platform: r.platform, readable: Boolean(platforms[r.platform]?.calendar && r.platformUid) }));
  const s = readiness({
    live,
    social: json('data/map-social.json'),
    phones: json<{ restaurants: StatsInput['phones'] }>('data/map-phones.json').restaurants,
    extras: json<{ restaurants: StatsInput['extras'] }>('data/map-extras.json').restaurants,
    hours: json<{ restaurants: StatsInput['hours'] }>('data/map-hours.json').restaurants,
  });
  console.log(formatReadiness(s));
  console.log(await supabase());
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
