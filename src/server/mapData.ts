// Builds the public map's data: restaurant facts and what their booking calendars say. Nothing personal goes in:
// no settings, no guest details, no watches, no bookings. test/mapData.test.ts holds that line.
import { readFileSync } from 'node:fs';
import type { Store } from './db.js';
import type { DayState, Platform } from './platforms/types.js';
import { CENSUS_DAYS, CENSUS_PARTY, censusDates } from './census.js';
import { addDays, localDate } from './time.js';
import { SCARCITY_DAYS, scarcityMinutes } from './stats.js';

/** One character per day: open, full, closed, none (no table; closed or full, the system does not say), later, unknown. */
export type DayCode = 'o' | 'f' | 'c' | 'n' | 'l' | '?';
const CODE: Record<DayState, DayCode> = { open: 'o', full: 'f', closed: 'c', none: 'n' };

export interface Place {
  lat: number;
  lng: number;
  area: string;
  /** Picks the room drawn for the restaurant: bistro, wine, japanese, fine, cafe, greenhouse, island, brasserie, bar. */
  kind: string;
  /** Roof height in metres of the building at the address (3DBAG), so the map's sign stands on its roof. */
  roof?: number;
  /** MICHELIN Guide distinction, merged in from data/map-michelin.json (press coverage of the current edition). */
  michelin?: Michelin;
  /** The guides that pick this restaurant, merged in from data/map-guides.json. */
  guides?: string[];
  /** Weekdays it serves in a normal week (0 = Sunday), from data/map-hours.json; unknown when absent. */
  openDays?: number[];
  /** Its Instagram handle and its own site's share photo, from data/map-social.json (scripts/map-social.ts). */
  ig?: string | null;
  photo?: string | null;
  /** Its phone number, +31 and nine digits, from data/map-phones.json (scripts/map-phones.ts). */
  phone?: string | null;
}

/** A restaurant guide (press or creator) whose picks the map can show as a lens. */
export interface Guide {
  id: string;
  /** The guide's own title. */
  name: string;
  /** What the lens picker calls it ("Time Out"). */
  short: string;
  by: string;
  url: string;
  date: string;
  /** One line in our own words about the list (never copied from the guide). */
  line: string;
  /** A critic's own verdict per pick, shown on the card with a link to the review: score and year only, never her words. */
  notes?: Record<string, { score: string; year: string; url: string }>;
}

/** A guide is a lens only when it picks at least this many restaurants on the map. */
export const MIN_GUIDE_PICKS = 3;

/** Stars or Bib Gourmand. */
export type Michelin = '3' | '2' | '1' | 'bib';

export interface MapRestaurant {
  id: string;
  name: string;
  area: string;
  lat: number;
  lng: number;
  kind: string;
  /** Roof height in metres, or null when 3DBAG has no building there. */
  roof: number | null;
  michelin: Michelin | null;
  /** Ids of the guides that pick it (see MapData.guides). */
  g: string[];
  platform: string;
  site: string | null;
  hot: number | null;
  why: string | null;
  readable: boolean;
  /** Day codes from `start`, one per day. */
  d: string;
  /** Free times of open days, read within the last 3 hours (TIMES_MAX_AGE_MS). */
  t: Record<string, string[]>;
  /** Booking link per open day, pre-filled where the system allows. */
  book: Record<string, string>;
  /** The booking page without a date. */
  link: string | null;
  /** How many days ahead the calendar seems to open, from the last bookable day. Null = unknown. */
  win: number | null;
  readAt: string | null;
  /** Instagram handle without the @, as the restaurant's own site links it. */
  ig: string | null;
  /** The share photo on the restaurant's own site (og:image), linked from there, never copied. */
  photo: string | null;
  /** The number guests call, +31 and nine digits, as the restaurant's own site gives it; null when we have none. */
  phone: string | null;
  /** Median minutes the radar saw freed tables for 2 last here (stats.ts), only when they go fast; absent in older data. */
  goneMin?: number | null;
}

export interface MapData {
  v: 1;
  generatedAt: string;
  city: string;
  partySize: number;
  start: string;
  days: number;
  /** The guides the map can show as lenses. */
  guides: Guide[];
  restaurants: MapRestaurant[];
}

const PLACES_URL = new URL('../../data/map-places.json', import.meta.url);
const OPTOUT_URL = new URL('../../data/map-optout.json', import.meta.url);
const MICHELIN_URL = new URL('../../data/map-michelin.json', import.meta.url);
const GUIDES_URL = new URL('../../data/map-guides.json', import.meta.url);
const HOURS_URL = new URL('../../data/map-hours.json', import.meta.url);
const SOCIAL_URL = new URL('../../data/map-social.json', import.meta.url);
const PHONES_URL = new URL('../../data/map-phones.json', import.meta.url);
/** Two-letter weekdays as in OpenStreetMap's opening_hours, indexed like Date.getUTCDay(). */
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
/** The guide in data/map-guides.json whose picks are every restaurant in data/map-michelin.json. */
export const MICHELIN_LENS = 'michelin';

interface GuidesFile {
  guides: Guide[];
  picks: Record<string, string[]>;
}

/** data/map-guides.json: each guide and its picks (Seated ids). */
export function loadGuides(): Guide[] {
  return (JSON.parse(readFileSync(GUIDES_URL, 'utf8')) as GuidesFile).guides;
}

/** data/map-places.json, with each restaurant's MICHELIN distinction from data/map-michelin.json. They are separate
 * files so that placing restaurants again never drops a distinction. */
export function loadPlaces(): Record<string, Place> {
  const places = JSON.parse(readFileSync(PLACES_URL, 'utf8')) as Record<string, Place>;
  const guide = JSON.parse(readFileSync(MICHELIN_URL, 'utf8')) as { restaurants: Record<string, { michelin: Michelin }> };
  for (const [id, { michelin }] of Object.entries(guide.restaurants)) {
    if (!places[id]) continue;
    places[id].michelin = michelin;
    (places[id].guides ??= []).push(MICHELIN_LENS); // the "MICHELIN" lens (Joel, 15 Nov 2026): its picks are this file
  }
  const { picks } = JSON.parse(readFileSync(GUIDES_URL, 'utf8')) as GuidesFile;
  for (const [guideId, ids] of Object.entries(picks)) {
    for (const id of ids) if (places[id]) (places[id].guides ??= []).push(guideId);
  }
  const hours = JSON.parse(readFileSync(HOURS_URL, 'utf8')) as { restaurants: Record<string, { open: string[] }> };
  for (const [id, { open }] of Object.entries(hours.restaurants)) if (places[id]) places[id].openDays = open.map((d) => WEEKDAYS.indexOf(d));
  const social = JSON.parse(readFileSync(SOCIAL_URL, 'utf8')) as Record<string, { ig: string | null; photo: string | null }>;
  for (const [id, { ig, photo }] of Object.entries(social)) if (places[id]) Object.assign(places[id], { ig, photo });
  const phones = JSON.parse(readFileSync(PHONES_URL, 'utf8')) as { restaurants: Record<string, { phone: string | null }> };
  for (const [id, { phone }] of Object.entries(phones.restaurants)) if (places[id]) places[id].phone = phone;
  return places;
}

/** data/map-optout.json: restaurants that asked to be left off the map. Esra is on it from the start. */
export function loadOptOut(): Set<string> {
  const list = JSON.parse(readFileSync(OPTOUT_URL, 'utf8')) as Array<{ id: string }>;
  return new Set(list.map((x) => x.id));
}

/**
 * Turns per-day states into day codes. A calendar shows only so many days ahead: the days after the last day
 * that takes bookings (open or full) are "later" when the system answered for them with no table.
 * Days the system did not answer for stay unknown.
 */
export function dayCodes(states: Map<string, DayState>, dates: string[], openDays?: number[]): { codes: DayCode[]; lastBookable: string | null } {
  const codes = dates.map((d) => (states.has(d) ? CODE[states.get(d)!] : '?'));
  let last = -1;
  codes.forEach((c, i) => {
    if (c === 'o' || c === 'f') last = i;
  });
  // Nothing bookable at all in nine weeks: a closed season or a dead calendar. Do not guess an opening.
  if (last === -1) return { codes: codes.map((c) => c === 'n' ? '?' : c), lastBookable: null };
  // Only answered days within the booking window are evidence of a regular day off.
  const weekdays: number[][] = Array.from({ length: 7 }, () => []);
  for (let i = 0; i <= last; i++) {
    if (codes[i] !== '?') weekdays[new Date(`${dates[i]}T12:00:00Z`).getUTCDay()]!.push(i);
  }
  for (const days of weekdays) {
    if (days.length >= 3 && !days.some((i) => codes[i] === 'o' || codes[i] === 'f')) {
      for (const i of days) if (codes[i] === 'n') codes[i] = 'c';
    }
  }
  // Known opening days settle the rest (Joel, 17 Nov 2026: KID read "no tables" on a sold-out Tuesday). Tebi says
  // Unavailable both when closed and when sold out; a day the restaurant opens is full, a day it does not is closed.
  if (openDays?.length) {
    for (let i = 0; i <= last; i++) {
      if (codes[i] === 'n') codes[i] = openDays.includes(new Date(`${dates[i]}T12:00:00Z`).getUTCDay()) ? 'f' : 'c';
    }
  }
  // Today, "closed" often means online booking has shut for the day, not the restaurant (Joel, 20 Nov 2026: Guestplan
  // said isOpen false for Choux on a Friday it serves). On a weekday it opens, today is "no tables online".
  const today = new Date(`${dates[0]}T12:00:00Z`).getUTCDay();
  if (codes[0] === 'c' && openDays?.includes(today)) codes[0] = 'n';
  for (let i = last + 1; i < codes.length; i++) if (codes[i] === 'n' || codes[i] === 'c') codes[i] = 'l';
  return { codes, lastBookable: dates[last]! };
}

/**
 * A calendar whose last good read is older than this shows unknown: a read that keeps failing (Guestplan answered 403
 * from 10 to 15 Nov 2026) must not leave days-old free tables on the map. The radar's own open tables still count.
 */
export const STALE_MS = 6 * 3600_000;
/** Free times older than this are not shown; far days are read again within about 2 hours (TIMES_FAR_PER_PASS). */
export const TIMES_MAX_AGE_MS = 3 * 3600_000;

const readDay = (at: string | null | undefined) => (at ? localDate(new Date(at)) : null);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

export interface MapDataInput {
  store: Store;
  platforms: Record<string, Platform>;
  places: Record<string, Place>;
  optOut: Set<string>;
  /** The guides to list in data.json (their picks come with the places). */
  guides?: Guide[];
  city?: string;
  now?: Date;
  /** Party size of the calendars shown (2 or 4). */
  party?: number;
}

export function buildMapData({ store, platforms, places, optOut, guides = [], city = 'Amsterdam', now = new Date(), party = CENSUS_PARTY }: MapDataInput): MapData {
  const start = localDate(now);
  // Day codes are worked out over every day read (to the end of the last month), then cut to the days shown.
  const dates = censusDates(start);
  const byRestaurant = new Map<string, Map<string, { state: DayState; times: string[] | null }>>();
  // Freshness of another party size comes from its own rows: census_reads is the 2-person health (census.ts).
  const partyRead = new Map<string, string>();
  for (const row of store.dayStates(party, start)) {
    if (row.readAt > (partyRead.get(row.restaurantId) ?? '')) partyRead.set(row.restaurantId, row.readAt);
    const m = byRestaurant.get(row.restaurantId) ?? new Map();
    // Times read more than TIMES_MAX_AGE_MS ago are not shown: the census reads far days in turns (census.ts).
    const at = row.timesAt ?? row.readAt;
    const fresh = now.getTime() - Date.parse(at) <= TIMES_MAX_AGE_MS;
    m.set(row.date, { state: row.state, times: fresh ? row.times : null });
    byRestaurant.set(row.restaurantId, m);
  }
  // The radar's open tables for a party of the same size are fresher than the census: they win.
  const live = new Map<string, Map<string, Set<string>>>();
  for (const w of store.listWatches('watching').filter((x) => x.partySize === party)) {
    for (const s of store.openSightings(w.id)) {
      const m = live.get(w.restaurantId) ?? new Map<string, Set<string>>();
      m.set(s.date, (m.get(s.date) ?? new Set()).add(s.time));
      live.set(w.restaurantId, m);
    }
  }
  const reads = store.censusReads();
  const scarcity = scarcityMinutes(store.eventsSince(new Date(now.getTime() - SCARCITY_DAYS * 86_400_000).toISOString()), CENSUS_PARTY);

  const restaurants: MapRestaurant[] = [];
  for (const r of store.listRestaurants()) {
    const place = places[r.id];
    if (r.city !== city || !place || optOut.has(r.id) || /^esra/i.test(r.name)) continue;
    const platform = platforms[r.platform];
    const readable = Boolean(platform?.calendar && r.platformUid);
    const lastGood = party === CENSUS_PARTY ? reads.get(r.id)?.readAt : partyRead.get(r.id);
    const stale = !lastGood || now.getTime() - Date.parse(lastGood) > STALE_MS;
    const known = stale ? new Map() : (byRestaurant.get(r.id) ?? new Map());
    const states = new Map<string, DayState>([...known].map(([d, v]) => [d, v.state]));
    const times: Record<string, string[]> = {};
    for (const [d, v] of known) if (v.times?.length) times[d] = v.times;
    for (const [d, set] of live.get(r.id) ?? []) {
      states.set(d, 'open');
      times[d] = [...new Set([...(times[d] ?? []), ...set])].sort();
    }
    const all = dayCodes(states, dates, place.openDays);
    const codes = all.codes.slice(0, CENSUS_DAYS);
    const lastBookable = all.lastBookable;
    const book: Record<string, string> = {};
    if (platform && r.platformUid) {
      codes.forEach((c, i) => {
        if (c === 'o') book[dates[i]!] = platform.bookingUrl(r, dates[i]!, times[dates[i]!]?.[0] ?? '19:00', party);
      });
    }
    restaurants.push({
      id: r.id,
      name: r.name,
      area: place.area,
      lat: place.lat,
      lng: place.lng,
      kind: place.kind,
      roof: place.roof ?? null,
      michelin: place.michelin ?? null,
      g: place.guides ?? [],
      platform: platform?.label ?? r.platform,
      site: r.website,
      hot: r.hot ?? null,
      why: r.hotWhy ?? null,
      readable,
      d: codes.join(''),
      t: times,
      book,
      link: platform && r.platformUid ? platform.bookingUrl(r, start, '19:00', party) : r.website,
      win: lastBookable ? daysBetween(readDay(lastGood) ?? start, lastBookable) : null,
      readAt: lastGood ?? null,
      ig: place.ig ?? null,
      photo: place.photo ?? null,
      phone: place.phone ?? null,
      goneMin: scarcity.get(r.id) ?? null,
    });
  }
  // Only guides with enough picks on the map are listed; a restaurant names only listed guides.
  const count = new Map<string, number>();
  for (const r of restaurants) for (const g of r.g) count.set(g, (count.get(g) ?? 0) + 1);
  const onMap = new Set(restaurants.map((r) => r.id));
  const listed = guides
    .filter((g) => (count.get(g.id) ?? 0) >= MIN_GUIDE_PICKS)
    .map((g) => (g.notes ? { ...g, notes: Object.fromEntries(Object.entries(g.notes).filter(([id]) => onMap.has(id))) } : g));
  const ids = new Set(listed.map((g) => g.id));
  for (const r of restaurants) r.g = r.g.filter((g) => ids.has(g));
  return {
    v: 1,
    generatedAt: now.toISOString(),
    city,
    partySize: party,
    start,
    days: CENSUS_DAYS,
    guides: listed,
    restaurants,
  };
}

/** The calendar facts of one party size, without what data.json already carries (names, places, guides, photos). */
export type PartyFacts = Pick<MapRestaurant, 'id' | 'd' | 't' | 'book' | 'link' | 'win' | 'readAt'>;

/** data-4.json: the 4-person calendars, laid over data.json by id in the page (src/map/data.ts). */
export interface PartyOverlay {
  v: 1;
  generatedAt: string;
  partySize: number;
  start: string;
  days: number;
  restaurants: PartyFacts[];
}

export function buildPartyOverlay(full: MapData): PartyOverlay {
  return {
    v: 1,
    generatedAt: full.generatedAt,
    partySize: full.partySize,
    start: full.start,
    days: full.days,
    restaurants: full.restaurants.map(({ id, d, t, book, link, win, readAt }) => ({ id, d, t, book, link, win, readAt })),
  };
}
