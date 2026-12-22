// The census feeds the public map: a few times a day, one calendar read per restaurant for the coming weeks.
// It asks each booking system the cheapest question it answers (one call per month on most systems), and reads
// the free times of open days: the next few days on every pass, the later ones a few per pass, oldest first
// (Joel, 24 Nov 2026: "i want the tables / time slots to show for every restaurant"). The radar stays the fast path for watched tables.
import type { DayStateRow, RestaurantRow, Store } from './db.js';
import type { Platform } from './platforms/types.js';
import type { Notifier } from './notify.js';
import { addDays, localDate } from './time.js';

export const CENSUS_PARTY = 2;
/** Nine weeks: far enough to see when the calendars of most hard-to-book places open. */
export const CENSUS_DAYS = 63;
/**
 * The days asked for: the 63 the map shows, plus the rest of the last month. Month calls answer whole months at
 * no extra cost, and those extra days show whether the calendar reaches past the map's last day: without them a
 * sold-out end of the window looks like a calendar that has not opened yet (Vuurtoreneiland, 4 Nov 2026).
 */
export function censusDates(today: string): string[] {
  const last = addDays(today, CENSUS_DAYS - 1);
  const [y, m] = last.split('-').map(Number) as [number, number];
  const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); // day 0 of the next month
  const dates: string[] = [];
  for (let d = today; d <= monthEnd; d = addDays(d, 1)) dates.push(d);
  return dates;
}

/** Free times of open days this close are read on every pass, one slot read each. */
export const TIMES_DAYS = 3;
/**
 * Later open days (up to the map's last day) get this many slot reads per restaurant per pass, the longest unread
 * first; the rest keep their last times. About 60 open days a restaurant: each is read again within about 2 hours,
 * at 8 extra calls per restaurant per 15-minute pass instead of 60.
 */
export const TIMES_FAR_PER_PASS = 8;
const READ_TIMEOUT_MS = 45_000;
/** A restaurant the census could not read for this long gets one push: its booking system has likely moved. */
export const CENSUS_ALERT_MS = 24 * 3600_000;
/** Restaurants named in one alert push; the rest are counted. */
const ALERT_LIST_MAX = 10;

export interface CensusOptions {
  store: Store;
  platforms: Record<string, Platform>;
  /** Restaurant ids that are never read or shown (data/map-optout.json). */
  optOut: Set<string>;
  city?: string;
  now?: () => Date;
  log?: (line: string) => void;
  /** Tells the user once when a restaurant has failed for CENSUS_ALERT_MS. No notifier, no alert. */
  notifier?: Notifier;
  /** Party size read (Track 1, v1.2.0: 2 or 4). Only the 2-person census keeps census_reads and its 24 h alert. */
  party?: number;
  /** False: calendar plus the next TIMES_DAYS days of times only, no far-day rotation (the hourly 4-person pass). */
  farSlots?: boolean;
}

export interface CensusResult {
  restaurants: number;
  failed: number;
}

/** The restaurants the census reads: in the city, on a system with a calendar, with an id, and not opted out. */
export function censusTargets(
  restaurants: RestaurantRow[],
  platforms: Record<string, Platform>,
  optOut: Set<string>,
  city = 'Amsterdam',
): RestaurantRow[] {
  return restaurants.filter(
    (r) => r.city === city && r.platformUid && platforms[r.platform]?.calendar && !optOut.has(r.id) && !/^esra/i.test(r.name),
  );
}

function withTimeout<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${READ_TIMEOUT_MS / 1000} s`)), READ_TIMEOUT_MS);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/**
 * Reads one restaurant. Throws on errors; the caller keeps the last answer. `before` is what the last passes found
 * (times and when they were read), so the far days not read this pass keep their times.
 */
export async function readRestaurant(
  platform: Platform,
  r: RestaurantRow,
  today: string,
  before: DayStateRow[] = [],
  party = CENSUS_PARTY,
  farSlots = true,
): Promise<DayStateRow[]> {
  const dates = censusDates(today);
  const states = await withTimeout(platform.calendar!(r, dates, party), 'calendar');
  const prev = new Map(before.map((b) => [b.date, b]));
  const near = addDays(today, TIMES_DAYS - 1);
  const shown = addDays(today, CENSUS_DAYS - 1);
  const open = dates.filter((d) => states.get(d) === 'open' && d <= shown);
  const far = open
    .filter((d) => d > near)
    .sort((a, b) => (prev.get(a)?.timesAt ?? '').localeCompare(prev.get(b)?.timesAt ?? '') || a.localeCompare(b))
    .slice(0, farSlots ? TIMES_FAR_PER_PASS : 0);
  const toRead = new Set([...open.filter((d) => d <= near), ...far]);
  const rows: DayStateRow[] = [];
  for (const date of dates) {
    const state = states.get(date);
    if (!state) continue;
    let times: string[] | null = null;
    let timesAt: string | null = null;
    if (toRead.has(date)) {
      // A failed slot read leaves the times unknown; the day stays open, as the calendar said.
      times = await withTimeout(platform.getSlots(r, date, party), 'slots')
        .then((slots) => slots.filter((s) => s.open).map((s) => s.time))
        .catch(() => null);
    } else if (state === 'open' && prev.get(date)?.times) {
      times = prev.get(date)!.times;
      timesAt = prev.get(date)!.timesAt ?? null;
    }
    rows.push({ date, state, times, timesAt });
  }
  return rows;
}

export async function runCensus(o: CensusOptions): Promise<CensusResult> {
  const now = o.now ?? (() => new Date());
  const today = localDate(now());
  const targets = censusTargets(o.store.listRestaurants(), o.platforms, o.optOut, o.city);
  const party = o.party ?? CENSUS_PARTY;
  // census_reads is keyed by restaurant only: it is the 2-person health. Another party size never writes it, so a
  // failed 4-person read never makes the 2-person map stale or sets off its alert.
  const main = party === CENSUS_PARTY;
  let failed = 0;
  for (const r of targets) {
    const at = now().toISOString();
    try {
      const rows = await readRestaurant(o.platforms[r.platform]!, r, today, o.store.dayStates(party, today, r.id), party, o.farSlots ?? true);
      o.store.saveDayStates(r.id, party, at, rows, today);
      if (main) o.store.markCensusRead(r.id, at, null);
    } catch (err) {
      failed++;
      if (main) o.store.markCensusRead(r.id, at, err instanceof Error ? err.message : String(err));
    }
  }
  o.store.forgetDayStatesBefore(today);
  o.log?.(`[census] ${targets.length} restaurants read for the map${main ? '' : ` (${party} people)`}, ${failed} failed`);
  if (o.notifier && main) await alertFailing(o, targets, now());
  return { restaurants: targets.length, failed };
}

/**
 * One low push for every restaurant that has failed for 24 hours and was not yet named. Marked told only when the
 * push went out, so a failed push is tried again on the next pass. A good read resets it for the next outage.
 */
async function alertFailing(o: CensusOptions, targets: RestaurantRow[], at: Date): Promise<void> {
  const reads = o.store.censusReads();
  const failing = targets.flatMap((r) => {
    const c = reads.get(r.id);
    const since = c?.readAt ?? c?.errorSince;
    if (!c || c.error === null || c.alertedAt !== null || !since) return [];
    return at.getTime() - Date.parse(since) >= CENSUS_ALERT_MS ? [{ r, error: c.error }] : [];
  });
  if (failing.length === 0) return;
  const n = failing.length;
  const lines = failing.slice(0, ALERT_LIST_MAX).map((f) => `${f.r.name}: ${f.error}`);
  if (n > ALERT_LIST_MAX) lines.push(`+${n - ALERT_LIST_MAX} more`);
  const sent = await o.notifier!.send({
    title: `Map census failing: ${n === 1 ? failing[0]!.r.name : `${n} restaurants`}`,
    body: `No good read for 24 hours, so the map shows them as unknown.\n${lines.join('\n')}\nCheck where Reserve goes on their website.`,
    priority: 'low',
    tags: ['warning'],
  });
  if (sent) o.store.markCensusAlerted(failing.map((f) => f.r.id), at.toISOString());
}
