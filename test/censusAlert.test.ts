// A restaurant the map census cannot read for a day has likely moved booking system (Formitable to Zenchef, Tebi,
// Guestplan...). The map shows it as unknown after 6 h; the owner hears about it once, after 24 h.
import { describe, expect, it } from 'vitest';
import { CENSUS_ALERT_MS, runCensus } from '../src/server/census.js';
import { Store, type RestaurantRow } from '../src/server/db.js';
import type { Notice, Notifier } from '../src/server/notify.js';
import type { Platform } from '../src/server/platforms/types.js';

const HOUR = 3600_000;

function setup() {
  const store = new Store(':memory:');
  store.seedRestaurants([
    { id: 'a', name: 'Bistro A', platform: 'fake', platformUid: 'a', website: null, city: 'Amsterdam', address: null },
    { id: 'b', name: 'Bistro B', platform: 'fake', platformUid: 'b', website: null, city: 'Amsterdam', address: null },
  ]);
  const failing = new Set<string>();
  const platform = {
    calendar: async (r: RestaurantRow, dates: string[]) => {
      if (failing.has(r.id)) throw new Error('Fake 503');
      return new Map(dates.map((d) => [d, 'full'] as const));
    },
    getSlots: async () => [],
  } as unknown as Platform;
  const sent: Notice[] = [];
  let accept = true;
  const notifier: Notifier = { send: async (n) => (accept ? (sent.push(n), true) : false) };
  let now = new Date('2026-12-01T10:00:00Z');
  const pass = () => runCensus({ store, platforms: { fake: platform }, optOut: new Set(), notifier, now: () => now });
  const advance = (ms: number) => (now = new Date(now.getTime() + ms));
  return { store, failing, sent, pass, advance, setAccept: (v: boolean) => (accept = v) };
}

describe('census failure alert', () => {
  it('says nothing while a restaurant has failed for less than 24 hours', async () => {
    const { failing, sent, pass, advance } = setup();
    await pass(); // good read
    failing.add('a');
    for (let i = 0; i < 23; i++) {
      advance(HOUR);
      await pass();
    }
    expect(sent).toHaveLength(0);
  });

  it('sends one combined low push once restaurants cross 24 hours, naming each with its error and the fix', async () => {
    const { failing, sent, pass, advance } = setup();
    await pass();
    failing.add('a');
    failing.add('b');
    advance(HOUR);
    await pass();
    advance(CENSUS_ALERT_MS);
    await pass();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: 'Map census failing: 2 restaurants', priority: 'low', tags: ['warning'] });
    expect(sent[0]!.body).toContain('Bistro A: Fake 503');
    expect(sent[0]!.body).toContain('Bistro B: Fake 503');
    expect(sent[0]!.body).toContain('Check where Reserve goes on their website.');
  });

  it('counts from the last good read, and names a single restaurant in the title', async () => {
    const { failing, sent, pass, advance } = setup();
    await pass();
    failing.add('a');
    advance(CENSUS_ALERT_MS);
    await pass(); // first failure, but the last good read is 24 h old
    expect(sent.map((n) => n.title)).toEqual(['Map census failing: Bistro A']);
  });

  it('does not repeat the alert on later failing passes', async () => {
    const { failing, sent, pass, advance } = setup();
    await pass();
    failing.add('a');
    advance(CENSUS_ALERT_MS);
    await pass();
    for (let i = 0; i < 10; i++) {
      advance(HOUR);
      await pass();
    }
    expect(sent).toHaveLength(1);
  });

  it('alerts again for a new 24-hour outage after a good read', async () => {
    const { store, failing, sent, pass, advance } = setup();
    await pass();
    failing.add('a');
    advance(CENSUS_ALERT_MS);
    await pass();
    failing.delete('a');
    advance(HOUR);
    await pass();
    expect(store.censusReads().get('a')).toMatchObject({ error: null, errorSince: null, alertedAt: null });
    failing.add('a');
    advance(HOUR);
    await pass();
    expect(sent).toHaveLength(1); // the new outage is one hour old
    advance(CENSUS_ALERT_MS);
    await pass();
    expect(sent).toHaveLength(2);
  });

  it('tries again on the next pass when the push did not go out', async () => {
    const { store, failing, sent, pass, advance, setAccept } = setup();
    await pass();
    failing.add('a');
    advance(CENSUS_ALERT_MS);
    setAccept(false);
    await pass();
    expect(store.censusReads().get('a')!.alertedAt).toBeNull();
    setAccept(true);
    advance(HOUR);
    await pass();
    expect(sent).toHaveLength(1);
    expect(store.censusReads().get('a')!.alertedAt).not.toBeNull();
  });

  it('keeps the start of the outage across failing passes', async () => {
    const { store, failing, pass, advance } = setup();
    failing.add('a'); // never read well
    await pass();
    const since = store.censusReads().get('a')!.errorSince;
    advance(HOUR);
    await pass();
    expect(store.censusReads().get('a')).toMatchObject({ errorSince: since, readAt: null });
  });
});
