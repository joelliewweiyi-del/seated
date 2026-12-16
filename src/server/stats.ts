import type { RadarEvent } from './db.js';

/** The map's "freed tables go in ~N min" line reads this many days of radar events. */
export const SCARCITY_DAYS = 30;
/** Fewer tables seen going than this says nothing: no line. */
export const SCARCITY_MIN_SAMPLES = 5;
/** A median over three hours is no rush: no line. */
export const SCARCITY_MAX_MIN = 180;

/** How long freed tables last per restaurant: each opening paired with the same table's `taken`. Events oldest first. */
export function tableLifetimes(events: RadarEvent[], opts: { partySize?: number } = {}): Map<string, { openings: number; lifetimes: number[] }> {
  const rows = new Map<string, { openings: number; lifetimes: number[] }>();
  const openSince = new Map<string, string>();
  for (const e of events) {
    if (opts.partySize !== undefined && e.partySize !== opts.partySize) continue;
    const key = `${e.watchId}|${e.date}|${e.time}`;
    if (e.kind === 'opened' || e.kind === 'reopened') {
      let row = rows.get(e.restaurantId);
      if (!row) rows.set(e.restaurantId, (row = { openings: 0, lifetimes: [] }));
      row.openings++;
      openSince.set(key, e.at);
    } else if (e.kind === 'taken' && openSince.has(key)) {
      const minutes = (Date.parse(e.at) - Date.parse(openSince.get(key)!)) / 60_000;
      openSince.delete(key);
      if (minutes >= 0) rows.get(e.restaurantId)?.lifetimes.push(minutes);
    }
  }
  return rows;
}

/** The middle lifetime in whole minutes (the upper one of an even count), or null without any. */
export function medianMinutes(lifetimes: number[]): number | null {
  if (lifetimes.length === 0) return null;
  const s = [...lifetimes].sort((a, b) => a - b);
  return Math.round(s[Math.floor(s.length / 2)]!);
}

/** Restaurant id to the median minutes its freed tables last, only where enough were seen going and they go fast. */
export function scarcityMinutes(events: RadarEvent[], partySize: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const [id, { lifetimes }] of tableLifetimes(events, { partySize })) {
    if (lifetimes.length < SCARCITY_MIN_SAMPLES) continue;
    const median = medianMinutes(lifetimes);
    if (median !== null && median > 0 && median <= SCARCITY_MAX_MIN) out.set(id, median);
  }
  return out;
}
