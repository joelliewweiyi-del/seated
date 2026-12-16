import { describe, expect, it } from 'vitest';
import type { EventKind, RadarEvent } from '../src/server/db';
import { medianMinutes, SCARCITY_MAX_MIN, SCARCITY_MIN_SAMPLES, scarcityMinutes, tableLifetimes } from '../src/server/stats';

const T0 = Date.parse('2026-12-01T18:00:00Z');
let id = 0;
const ev = (kind: EventKind, min: number, o: Partial<RadarEvent> = {}): RadarEvent => ({
  id: ++id,
  at: new Date(T0 + min * 60_000).toISOString(),
  kind,
  restaurantId: 'kas',
  watchId: 1,
  partySize: 2,
  date: '2026-12-05',
  time: '19:00',
  detail: null,
  ...o,
});
/** `n` tables at one restaurant, each open for `lasted` minutes. */
const gone = (n: number, lasted: number, o: Partial<RadarEvent> = {}) =>
  Array.from({ length: n }, (_, i) => [ev('opened', i * 300, { ...o, time: `19:${10 + i}` }), ev('taken', i * 300 + lasted, { ...o, time: `19:${10 + i}` })]).flat();

describe('tableLifetimes', () => {
  it('pairs an opening with the same table taken, by watch, date and time', () => {
    const rows = tableLifetimes([
      ev('opened', 0),
      ev('opened', 1, { time: '20:00' }),
      ev('taken', 7, { watchId: 2 }), // another watch's table: no pair
      ev('taken', 9, { date: '2026-12-06' }), // another day: no pair
      ev('taken', 10),
      ev('taken', 31, { time: '20:00' }),
    ]);
    expect(rows.get('kas')).toEqual({ openings: 2, lifetimes: [10, 30] });
  });

  it('counts a reopened table as a new opening, and a taken table with no opening before it as nothing', () => {
    const rows = tableLifetimes([ev('taken', 0), ev('opened', 5), ev('taken', 15), ev('taken', 20), ev('reopened', 60), ev('taken', 64)]);
    expect(rows.get('kas')).toEqual({ openings: 2, lifetimes: [10, 4] });
  });

  it('gives a restaurant a row at its first opening only: listed tables and errors are not openings', () => {
    const rows = tableLifetimes([ev('listed', 0, { restaurantId: 'a' }), ev('taken', 5, { restaurantId: 'a' }), ev('error', 6, { restaurantId: 'b' })]);
    expect(rows.size).toBe(0);
  });

  it('drops a negative lifetime (a clock that went back)', () => {
    expect(tableLifetimes([ev('opened', 10), ev('taken', 5)]).get('kas')).toEqual({ openings: 1, lifetimes: [] });
  });

  it('keeps only the asked party size, and every size without one', () => {
    const events = [...gone(2, 10), ...gone(3, 20, { watchId: 4, partySize: 4 })];
    expect(tableLifetimes(events, { partySize: 2 }).get('kas')!.lifetimes).toEqual([10, 10]);
    expect(tableLifetimes(events, { partySize: 4 }).get('kas')!.lifetimes).toEqual([20, 20, 20]);
    expect(tableLifetimes(events).get('kas')!.lifetimes).toHaveLength(5);
  });
});

describe('medianMinutes', () => {
  it('is null for none, the middle for an odd count, the upper middle for an even count, in whole minutes', () => {
    expect(medianMinutes([])).toBeNull();
    expect(medianMinutes([30, 2.4, 9])).toBe(9);
    expect(medianMinutes([1, 2, 40, 50])).toBe(40);
    expect(medianMinutes([7.6])).toBe(8);
  });
});

describe('scarcityMinutes', () => {
  it('names a restaurant only with enough tables seen going, fast enough to matter', () => {
    expect(SCARCITY_MIN_SAMPLES).toBe(5);
    expect(SCARCITY_MAX_MIN).toBe(180);
    const events = [
      ...gone(5, 12, { restaurantId: 'fast' }),
      ...gone(4, 12, { restaurantId: 'few' }),
      ...gone(5, 181, { restaurantId: 'slow' }),
      ...gone(5, 180, { restaurantId: 'edge' }),
      ...gone(5, 0.2, { restaurantId: 'instant' }), // rounds to 0: a read glitch, not a pace
    ];
    expect(Object.fromEntries(scarcityMinutes(events, 2))).toEqual({ fast: 12, edge: 180 });
  });

  it('counts only the asked party: tables for four do not make a place look scarce for two', () => {
    const events = [...gone(3, 12, { restaurantId: 'kas' }), ...gone(5, 12, { restaurantId: 'kas', watchId: 9, partySize: 4 })];
    expect(scarcityMinutes(events, 2).size).toBe(0);
    expect(scarcityMinutes(events, 4).get('kas')).toBe(12);
  });
});
