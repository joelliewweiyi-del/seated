import { describe, expect, it, vi } from 'vitest';
import { LOUD, QUIET, Store, type WatchInput } from '../src/server/db';
import { AUTOBOOK_WINDOW_MS, POLITE_FLOOR_SECONDS, pollInterval, Radar, QUIET_REOPEN_MS, READ_LIMIT_MS, REPEAT_AFTER_MIN } from '../src/server/radar';
import { demoPlatform } from '../src/server/platforms/demo';
import { memoryNotifier } from '../src/server/notify';
import type { BookResult, Platform, Slot } from '../src/server/platforms/types';

// Tuesday 6 Oct 2026, 12:00 in Amsterdam.
const START = new Date('2026-10-06T10:00:00Z');
const FRI = '2026-10-09';
const SAT = '2026-10-10';

function setup({
  autoBookEnabled = false,
  platform,
  quietHours = null,
}: { autoBookEnabled?: boolean; platform?: Platform; quietHours?: { from: string; to: string } | null } = {}) {
  const store = new Store(':memory:');
  store.seedRestaurants([
    { id: 'klepel', name: 'Café de Klepel', platform: 'formitable', platformUid: 'd94c781e', website: null, city: 'Amsterdam', address: null },
    { id: 'alba', name: 'Alba', platform: 'formitable', platformUid: 'b1754a7d', website: null, city: 'Amsterdam', address: null },
  ]);
  store.saveSettings({ guestFirstName: 'Ada', guestLastName: 'Lovelace', guestEmail: 'ada@example.com', guestPhone: '+31600000000' });
  const demo = demoPlatform();
  const notifier = memoryNotifier({ quiet: true });
  let now = START;
  const radar = new Radar({
    store,
    platforms: { formitable: platform ?? demo, zenchef: platform ?? demo },
    notifier,
    horizonDays: 14,
    autoBookEnabled,
    quietHours,
    now: () => now,
  });
  const watch = (over: Partial<WatchInput> = {}) =>
    store.createWatch(
      {
        restaurantId: 'klepel',
        partySize: 2,
        dateFrom: null,
        dateTo: null,
        weekdays: null,
        timeFrom: '19:00',
        timeTo: '21:00',
        autoBook: false,
        ...over,
      },
      now.toISOString(),
    );
  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  return { store, demo, notifier, radar, watch, advance };
}

const MIN = 60_000;
/** Pushes about open tables. "Gone" notices are separate, quiet pushes. */
const openPushes = (sent: Array<{ title: string }>) => sent.filter((n) => !/^(\d+ tables )?[Gg]one/.test(n.title));

describe('alerts', () => {
  it('pushes once when a matching table opens, then stays quiet while it stays open', async () => {
    const { demo, notifier, radar, watch } = setup();
    watch();
    await radar.tick({ all: true });
    expect(notifier.sent).toHaveLength(0);

    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]!.title).toBe('Table open: Café de Klepel');
    expect(notifier.sent[0]!.body).toContain('Fri 9 Oct 19:30');
    expect(notifier.sent[0]!.url).toContain('date=2026-10-09');

    // The same table on the next three checks is not news. Repeats would train the user to ignore pushes.
    await radar.tick({ all: true });
    await radar.tick({ all: true });
    await radar.tick({ all: true });
    expect(notifier.sent).toHaveLength(1);
  });

  it('ignores tables outside the time window', async () => {
    const { demo, notifier, radar, watch } = setup();
    watch({ timeFrom: '19:00', timeTo: '20:00' });
    demo.open('klepel', FRI, '17:30');
    demo.open('klepel', FRI, '21:30');
    await radar.tick({ all: true });
    expect(notifier.sent).toHaveLength(0);
  });

  it('puts several new tables in one push instead of a burst of pushes', async () => {
    const { demo, notifier, radar, watch } = setup();
    watch();
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    demo.open('klepel', SAT, '20:00');
    demo.open('klepel', FRI, '19:00');
    demo.open('klepel', FRI, '19:15');
    await radar.tick({ all: true });
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]!.title).toBe('3 tables open: Café de Klepel');
    // The tap goes to the earliest table.
    expect(notifier.sent[0]!.url).toContain('date=2026-10-09');
  });

  it('pushes again when a table comes back later: a cancellation is a new chance', async () => {
    const { demo, notifier, radar, watch, advance } = setup();
    watch();
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    demo.close('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    advance(QUIET_REOPEN_MS + MIN);
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(openPushes(notifier.sent)).toHaveLength(2);
  });

  it('stays quiet when a table flickers closed and open within the quiet window (someone else was mid-checkout)', async () => {
    const { demo, notifier, radar, watch, advance } = setup();
    watch();
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    demo.close('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    demo.open('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(openPushes(notifier.sent)).toHaveLength(1);
    // The flicker still shows up as a "gone" notice, but a silent one: no sound, no vibration.
    expect(notifier.sent.filter((n) => n.title.startsWith('Gone')).map((n) => n.priority)).toEqual(['low']);
  });

  it('keeps open tables open when a read fails, so a network blip does not cause a repeat push', async () => {
    const demo = demoPlatform();
    let failing = false;
    const flaky: Platform = {
      ...demo,
      getSlots: (r, d, p) => (failing ? Promise.reject(new Error('timeout')) : demo.getSlots(r, d, p)),
    };
    const { store, notifier, radar, watch } = setup({ platform: flaky });
    const w = watch();
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });

    failing = true;
    const report = await radar.tick({ all: true });
    expect(report.failedRequests).toBeGreaterThan(0);
    expect(store.openSightings(w.id)).toHaveLength(1);
    expect(store.getRestaurant('klepel')!.lastError).toMatch(/timeout/);

    failing = false;
    await radar.tick({ all: true });
    expect(notifier.sent).toHaveLength(1);
  });

  it('does not check paused watches', async () => {
    const { store, demo, notifier, radar, watch } = setup();
    const w = watch();
    store.updateWatch(w.id, { status: 'paused' });
    demo.open('klepel', FRI, '19:30');
    const report = await radar.tick({ all: true });
    expect(report.requests).toBe(0);
    expect(notifier.sent).toHaveLength(0);
  });

  it('reads each restaurant, date and party size once, even with several watches on it', async () => {
    const { radar, watch } = setup();
    watch({ weekdays: [5] });
    watch({ weekdays: [5], timeFrom: '12:00', timeTo: '14:00' });
    const report = await radar.tick({ all: true });
    // Two Fridays in the 14-day horizon; the second watch reuses the first watch's reads.
    expect(report.requests).toBe(2);
  });
});

describe('auto-book', () => {
  it('books once, marks the watch booked and never books it again', async () => {
    const { store, demo, notifier, radar, watch } = setup({ autoBookEnabled: true });
    const w = watch({ autoBook: true });
    demo.open('klepel', FRI, '19:30');
    demo.open('klepel', SAT, '20:00');
    const report = await radar.tick({ all: true });

    expect(report.bookings).toBe(1);
    expect(demo.bookings).toEqual([{ restaurantId: 'klepel', date: FRI, time: '19:30', partySize: 2 }]);
    expect(store.getWatch(w.id)!.status).toBe('booked');
    expect(notifier.sent.map((n) => n.title)).toEqual(['Booked: Café de Klepel']);

    // More tables open. The watch already has its table, so nothing happens.
    demo.open('klepel', FRI, '20:30');
    await radar.tick({ all: true });
    expect(demo.bookings).toHaveLength(1);
  });

  it('never re-books a watch that already holds a table, even if its status was reset (the June 2026 duplicate booking)', async () => {
    const { store, demo, radar, watch } = setup({ autoBookEnabled: true });
    const w = watch({ autoBook: true });
    store.addBooking({
      watchId: w.id,
      restaurantId: 'klepel',
      restaurantName: 'Café de Klepel',
      date: SAT,
      time: '19:00',
      partySize: 2,
      status: 'booked',
      reference: 'OLD1',
      paymentUrl: null,
      error: null,
      createdAt: START.toISOString(),
    });
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(demo.bookings).toHaveLength(0);
    expect(store.getWatch(w.id)!.status).toBe('booked');
  });

  it('only alerts when the server switch is off, even if the watch opted in', async () => {
    const { demo, notifier, radar, watch } = setup({ autoBookEnabled: false });
    watch({ autoBook: true });
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(demo.bookings).toHaveLength(0);
    expect(notifier.sent[0]!.title).toBe('Table open: Café de Klepel');
  });

  it('does not book without the guest details, and says why in the push', async () => {
    const { store, demo, notifier, radar, watch } = setup({ autoBookEnabled: true });
    store.saveSettings({ guestPhone: '' });
    watch({ autoBook: true });
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(demo.bookings).toHaveLength(0);
    expect(notifier.sent[0]!.body).toContain('missing in Settings');
  });

  it('only auto-books slots marked auto-bookable (never a SHORT sitting)', async () => {
    let booked = 0;
    let open = false;
    const short: Platform = {
      id: 'formitable',
      label: 'test',
      getSlots: async (_r, date) => (open && date === FRI ? [{ date, time: '19:30', open: true, autoBookable: false } as Slot] : []),
      bookingUrl: () => 'https://example.com/book',
      book: async () => {
        booked++;
        return { ok: true, reference: 'X', paymentUrl: null };
      },
    };
    const { notifier, radar, watch } = setup({ autoBookEnabled: true, platform: short });
    watch({ autoBook: true });
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    open = true;
    await radar.tick({ all: true });
    expect(booked).toBe(0);
    expect(notifier.sent[0]!.title).toBe('Table open: Café de Klepel');
  });

  const failingPlatform = (result: BookResult) => {
    const demo = demoPlatform();
    let attempts = 0;
    const platform: Platform = {
      ...demo,
      book: async () => {
        attempts++;
        return result;
      },
    };
    return { demo, platform, attempts: () => attempts };
  };

  it('falls back to an alert and keeps watching when the restaurant refuses the booking', async () => {
    const f = failingPlatform({ ok: false, error: 'Formitable answered 400: nope' });
    const { store, notifier, radar, watch } = setup({ autoBookEnabled: true, platform: f.platform });
    const w = watch({ autoBook: true });
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    f.demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(notifier.sent[0]!.title).toBe('Table open: Café de Klepel');
    expect(notifier.sent[0]!.body).toContain('Auto-book failed');
    expect(store.getWatch(w.id)!.status).toBe('watching');
    expect(store.listBookings()[0]!.status).toBe('failed');
  });

  it('pauses the watch and never retries when the booking outcome is unclear', async () => {
    const f = failingPlatform({ ok: false, uncertain: true, error: 'No answer from Formitable' });
    const { store, notifier, radar, watch, advance } = setup({ autoBookEnabled: true, platform: f.platform });
    const w = watch({ autoBook: true });
    f.demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(store.getWatch(w.id)!.status).toBe('paused');
    expect(notifier.sent.map((n) => n.title)).toContain('Check your email: Café de Klepel');

    // Even if the user resumes it by mistake, the unclear booking blocks a second attempt.
    store.updateWatch(w.id, { status: 'watching' });
    f.demo.open('klepel', SAT, '19:30');
    advance(5 * MIN);
    await radar.tick({ all: true });
    expect(f.attempts()).toBe(1);
    expect(store.getWatch(w.id)!.status).toBe('booked');
  });
});

describe('found in review (Codex, Oct 2026)', () => {
  it('does not book when the user paused the watch while the check was reading', async () => {
    const demo = demoPlatform();
    let pauseDuringRead: (() => void) | null = null;
    const slow: Platform = {
      ...demo,
      getSlots: async (r, d, p) => {
        pauseDuringRead?.();
        return demo.getSlots(r, d, p);
      },
    };
    const { store, notifier, radar, watch } = setup({ autoBookEnabled: true, platform: slow });
    const w = watch({ autoBook: true });
    pauseDuringRead = () => store.updateWatch(w.id, { status: 'paused' });
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(demo.bookings).toHaveLength(0);
    expect(notifier.sent).toHaveLength(0);
  });

  it('retries a push that did not go out, and sends it only once', async () => {
    const { demo, radar, watch, store } = setup();
    const sent: string[] = [];
    let up = false;
    // Swap in a notifier that is down for the first check.
    (radar as unknown as { o: { notifier: { send: (n: { title: string }) => Promise<boolean> } } }).o.notifier = {
      send: async (n) => {
        if (!up) return false;
        sent.push(n.title);
        return true;
      },
    };
    const w = watch();
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(sent).toHaveLength(0);
    expect(store.openSightings(w.id)[0]!.notified).toBe(0);

    up = true;
    await radar.tick({ all: true });
    await radar.tick({ all: true });
    expect(sent).toEqual(['Table open: Café de Klepel']);
  });

  it('auto-books a table that was already open once it becomes bookable (SHORT, then AVAILABLE)', async () => {
    let bookable = false;
    const booked: string[] = [];
    const platform: Platform = {
      id: 'formitable',
      label: 'test',
      getSlots: async (_r, date) => (date === FRI ? [{ date, time: '19:30', open: true, autoBookable: bookable }] : []),
      bookingUrl: () => 'https://example.com/book',
      book: async (_r, date, time) => {
        booked.push(`${date} ${time}`);
        return { ok: true, reference: 'R1', paymentUrl: null };
      },
    };
    const { radar, watch } = setup({ autoBookEnabled: true, platform });
    watch({ autoBook: true });
    await radar.tick({ all: true });
    expect(booked).toHaveLength(0);
    bookable = true;
    await radar.tick({ all: true });
    expect(booked).toEqual([`${FRI} 19:30`]);
  });

  it('never tries the same slot twice after a refused booking, so it cannot hammer the restaurant', async () => {
    const demo = demoPlatform();
    let attempts = 0;
    const platform: Platform = {
      ...demo,
      book: async () => {
        attempts++;
        return { ok: false, error: 'Formitable answered 400' };
      },
    };
    const { radar, watch, advance } = setup({ autoBookEnabled: true, platform });
    watch({ autoBook: true });
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    advance(2 * MIN);
    await radar.tick({ all: true });
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(attempts).toBe(1);
  });

  it('tells the user when an auto-book on an already-pushed table goes wrong', async () => {
    let bookable = false;
    let open = false;
    const platform: Platform = {
      id: 'formitable',
      label: 'test',
      getSlots: async (_r, date) => (open && date === FRI ? [{ date, time: '19:30', open: true, autoBookable: bookable }] : []),
      bookingUrl: () => 'https://example.com/book',
      book: async () => ({ ok: false, uncertain: true, error: 'timeout' }),
    };
    const { notifier, radar, watch, store } = setup({ autoBookEnabled: true, platform });
    const w = watch({ autoBook: true });
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    open = true;
    await radar.tick({ all: true }); // pushed as an alert, not bookable yet
    bookable = true;
    await radar.tick({ all: true });
    // Exactly one warning, not a warning plus a second "problem" push.
    expect(notifier.sent.map((n) => n.title)).toEqual(['Table open: Café de Klepel', 'Check your email: Café de Klepel']);
    expect(store.getWatch(w.id)!.status).toBe('paused');
  });
});

describe('push text', () => {
  it('groups times by day, so 20 slots read as a few lines', async () => {
    const { summarize } = await import('../src/server/radar');
    const slots = ['19:00', '19:15', '19:30'].map((time) => ({ date: FRI, time }));
    expect(summarize([...slots, { date: SAT, time: '20:00' }])).toBe('Fri 9 Oct 19:00–19:30 (3 times)\nSat 10 Oct 20:00');
  });
});

type SendFn = (n: { title: string }) => Promise<boolean>;
/** Replaces the radar's notifier with one that is down until `up()` is called. */
function flakyNotifier(radar: Radar) {
  const sent: string[] = [];
  let isUp = false;
  (radar as unknown as { o: { notifier: { send: SendFn } } }).o.notifier = {
    send: async (n) => {
      if (isUp) sent.push(n.title);
      return isUp;
    },
  };
  return { sent, up: () => (isUp = true) };
}

describe('found in review round 2 (Codex, Oct 2026)', () => {
  it('saves the booking attempt before the request goes out, so a crash mid-request still blocks a second booking', async () => {
    const demo = demoPlatform();
    let statusDuringRequest: string | undefined;
    const holder: { store?: Store } = {};
    const { store, radar, watch } = setup({
      autoBookEnabled: true,
      platform: {
        ...demo,
        book: async () => {
          statusDuringRequest = holder.store!.listBookings()[0]?.status;
          throw new Error('process killed'); // stands in for Seated dying mid-request
        },
      },
    });
    holder.store = store;
    const w = watch({ autoBook: true });
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true }).catch(() => undefined);
    expect(statusDuringRequest).toBe('uncertain');
    expect(store.hasLiveBooking(w.id, '2026-10-06')).toBe(true);
  });

  it('keeps the booking record when the user removes the watch while the booking is in flight', async () => {
    const demo = demoPlatform();
    const holder: { store?: Store } = {};
    const { store, notifier, radar, watch } = setup({
      autoBookEnabled: true,
      platform: {
        ...demo,
        book: async () => {
          holder.store!.deleteWatch(1);
          return { ok: true, reference: 'KEEP1', paymentUrl: 'https://pay.example/1' };
        },
      },
    });
    holder.store = store;
    watch({ autoBook: true });
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(store.listBookings()[0]).toMatchObject({ status: 'needs_payment', reference: 'KEEP1', watchId: null });
    expect(notifier.sent.map((n) => n.title)).toContain('Held: Café de Klepel. Pay the deposit to confirm');
  });

  it('retries a "pay the deposit" push until it goes out, because missing it can cost the table', async () => {
    const demo = demoPlatform();
    const { store, radar, watch } = setup({
      autoBookEnabled: true,
      platform: { ...demo, book: async () => ({ ok: true, reference: 'D1', paymentUrl: 'https://pay.example/1' }) },
    });
    const n = flakyNotifier(radar);
    watch({ autoBook: true });
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(store.listBookings()[0]!.notified).toBe(false);
    n.up();
    await radar.tick({ all: true });
    await radar.tick({ all: true });
    expect(n.sent.filter((t) => t.startsWith('Held:'))).toHaveLength(1);
  });

  it('tells why Seated could not pay the deposit, so you pay from the push before the hold runs out', async () => {
    const demo = demoPlatform();
    const { store, notifier, radar, watch } = setup({
      autoBookEnabled: true,
      platform: {
        ...demo,
        book: async () => ({ ok: true, reference: 'D1', paymentUrl: 'https://pay.example/1', payError: 'Seated could not pay: 3-D Secure.' }),
      },
    });
    watch({ autoBook: true });
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(store.listBookings()[0]).toMatchObject({ status: 'needs_payment', paymentUrl: 'https://pay.example/1' });
    const held = notifier.sent.find((n) => n.title.startsWith('Held:'))!;
    expect(held.body).toContain('Seated could not pay: 3-D Secure.');
    expect(held.url).toBe('https://pay.example/1');
  });

  it('does not treat a quick reopen as "already pushed" when the first push failed', async () => {
    const { demo, radar, watch, advance } = setup();
    const n = flakyNotifier(radar);
    watch();
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true }); // push fails
    demo.close('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    n.up();
    demo.open('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(n.sent).toEqual(['Table open: Café de Klepel']);
  });
});

describe('found in review round 3 (Codex, Oct 2026)', () => {
  it('does not book with old criteria when the user edits the watch during a check', async () => {
    const demo = demoPlatform();
    const holder: { store?: Store } = {};
    const { store, radar, watch } = setup({
      autoBookEnabled: true,
      platform: {
        ...demo,
        getSlots: async (r, d, p) => {
          holder.store!.updateWatch(1, { timeFrom: '20:00', timeTo: '21:00' });
          return demo.getSlots(r, d, p);
        },
      },
    });
    holder.store = store;
    watch({ autoBook: true, timeFrom: '19:00', timeTo: '21:00' });
    demo.open('klepel', FRI, '19:00');
    await radar.tick({ all: true });
    expect(demo.bookings).toHaveLength(0);
  });

  it('takes a table off "Open now" when the user narrows the watch to other days', async () => {
    const { store, demo, radar, watch } = setup();
    const w = watch();
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(store.openSightings(w.id)).toHaveLength(1);
    store.updateWatch(w.id, { weekdays: [6] }); // Saturdays only
    await radar.tick({ all: true });
    expect(store.openSightings(w.id)).toHaveLength(0);
  });
});

describe('calendar pre-check', () => {
  it('reads only the days the calendar marks as possible, and still closes tables on the other days', async () => {
    const demo = demoPlatform();
    let calendar = new Set([FRI]);
    const reads: string[] = [];
    const platform: Platform = {
      ...demo,
      openDates: async () => calendar,
      getSlots: async (r, d, p) => {
        reads.push(d);
        return demo.getSlots(r, d, p);
      },
    };
    const { store, radar, watch } = setup({ platform });
    const w = watch();
    demo.open('klepel', FRI, '19:30');
    const report = await radar.tick({ all: true });
    expect(reads).toEqual([FRI]);
    expect(report.requests).toBe(2); // one calendar call, one day read
    expect(store.openSightings(w.id)).toHaveLength(1);

    calendar = new Set(); // the calendar now says Friday is gone
    await radar.tick({ all: true });
    expect(store.openSightings(w.id)).toHaveLength(0);
  });

  it('asks the calendar once per restaurant and party size, even for watches on different days', async () => {
    const demo = demoPlatform();
    let calls = 0;
    const platform: Platform = {
      ...demo,
      openDates: async (_r, dates) => {
        calls++;
        return new Set(dates);
      },
    };
    const { radar, watch } = setup({ platform });
    watch({ weekdays: [5] });
    watch({ weekdays: [6] });
    await radar.tick({ all: true });
    expect(calls).toBe(1);
  });

  it('falls back to reading every day when the calendar call fails', async () => {
    const demo = demoPlatform();
    const reads: string[] = [];
    const platform: Platform = {
      ...demo,
      openDates: async () => {
        throw new Error('calendar down');
      },
      getSlots: async (r, d, p) => {
        reads.push(d);
        return demo.getSlots(r, d, p);
      },
    };
    const { radar, watch } = setup({ platform });
    watch();
    await radar.tick({ all: true });
    expect(reads).toHaveLength(14);
  });
});

describe('activity log', () => {
  const kinds = (store: Store) => store.listEvents(100).reverse().map((e) => `${e.kind} ${e.date ?? ''} ${e.time ?? ''}`.trim());

  it('tells "open at start" apart from a table that opens later, so the log shows real news', async () => {
    const { store, demo, radar, watch, advance } = setup();
    watch();
    demo.open('klepel', FRI, '19:00');
    await radar.tick({ all: true }); // first check: this table was already open
    demo.open('klepel', SAT, '20:00');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(kinds(store)).toEqual([`listed ${FRI} 19:00`, `opened ${SAT} 20:00`]);
  });

  it('logs taken and back, and quietly says when a table it pushed is gone', async () => {
    const { store, demo, notifier, radar, watch, advance } = setup();
    watch();
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    demo.close('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    demo.open('klepel', FRI, '19:30');
    advance(30 * MIN);
    await radar.tick({ all: true });
    expect(kinds(store)).toEqual([`opened ${FRI} 19:30`, `taken ${FRI} 19:30`, `reopened ${FRI} 19:30`]);
    const taken = notifier.sent.find((n) => n.title === 'Gone: Café de Klepel')!;
    expect(taken.priority).toBe('low');
    expect(taken.body).toContain('Fri 9 Oct 19:30');
  });

  it('never calls a table taken when its day could not be read: a failed read is not news', async () => {
    const demo = demoPlatform();
    let failing = false;
    const flaky: Platform = { ...demo, getSlots: (r, d, p) => (failing ? Promise.reject(new Error('timeout')) : demo.getSlots(r, d, p)) };
    const { store, notifier, radar, watch, advance } = setup({ platform: flaky });
    watch();
    await radar.tick({ all: true }); // first read: nothing open yet, so later tables are news
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    failing = true;
    demo.close('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    advance(2 * MIN);
    await radar.tick({ all: true }); // still failing: logged once, not on every check
    failing = false;
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(kinds(store)).toEqual([`opened ${FRI} 19:30`, 'error', `taken ${FRI} 19:30`, 'recovered']);
    expect(notifier.sent.filter((n) => n.title.startsWith('Gone'))).toHaveLength(1);
  });

  it('does not count a table as taken when its time has simply passed', async () => {
    const { store, demo, radar, watch, advance } = setup();
    watch({ timeFrom: '12:00', timeTo: '21:00' });
    demo.open('klepel', '2026-10-06', '12:30'); // today, 12:30; START is 12:00
    await radar.tick({ all: true });
    demo.close('klepel', '2026-10-06', '12:30');
    advance(45 * MIN);
    await radar.tick({ all: true });
    expect(kinds(store)).toEqual(['listed 2026-10-06 12:30']);
  });

  it('logs a table on a day that just came into range as "listed", not as a new opening', async () => {
    const { store, demo, radar, watch, advance } = setup();
    watch();
    await radar.tick({ all: true });
    demo.open('klepel', '2026-10-20', '19:30'); // 14 days from Tue 6 Oct: only in range from tomorrow
    advance(24 * 60 * MIN);
    await radar.tick({ all: true });
    expect(kinds(store)).toEqual(['listed 2026-10-20 19:30']);
  });

  it('a day that keeps failing does not hide real openings on the days that do load', async () => {
    const demo = demoPlatform();
    const flaky: Platform = { ...demo, getSlots: (r, d, p) => (d === SAT ? Promise.reject(new Error('timeout')) : demo.getSlots(r, d, p)) };
    const { store, radar, watch, advance } = setup({ platform: flaky });
    watch({ weekdays: [5, 6] });
    await radar.tick({ all: true }); // Friday reads fine and is empty; Saturday fails
    demo.open('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(kinds(store)).toEqual(['error', `opened ${FRI} 19:30`]);
  });

  it('gives up on a read that never answers, so one silent call cannot stop the radar', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const demo = demoPlatform();
      const stuck: Platform = { ...demo, openDates: undefined, getSlots: (r, d, p) => (d === FRI ? new Promise<Slot[]>(() => {}) : demo.getSlots(r, d, p)) };
      const { store, radar, watch } = setup({ platform: stuck });
      watch({ weekdays: [5] });
      const done = radar.tick({ all: true });
      await vi.advanceTimersByTimeAsync(READ_LIMIT_MS * 3);
      const report = await done;
      expect(report.failedRequests).toBeGreaterThan(0);
      expect(store.listChecks(1)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops reading a restaurant after two failures in a row, so one slow restaurant cannot stall the radar', async () => {
    const demo = demoPlatform();
    let calls = 0;
    const down: Platform = {
      ...demo,
      openDates: () => (calls++, Promise.reject(new Error('timeout'))),
      getSlots: () => (calls++, Promise.reject(new Error('timeout'))),
    };
    const { store, radar, watch } = setup({ platform: down });
    watch(); // 14 days to read
    const report = await radar.tick({ all: true });
    expect(calls).toBe(2); // the calendar and one day, not 15 timeouts
    expect(report.failedRequests).toBe(2);
    expect(store.listChecks(1)).toHaveLength(1);
  });

  it('writes one heartbeat row per check, even when nothing changes', async () => {
    const { store, radar, watch } = setup();
    watch();
    await radar.tick({ all: true });
    await radar.tick({ all: true });
    expect(store.listChecks(10)).toHaveLength(2);
    expect(store.listChecks(10)[0]).toMatchObject({ restaurants: 1, failedRequests: 0, tablesTaken: 0 });
  });
});

describe('scarcity-aware polling', () => {
  it('reads scarce restaurants often and plentiful ones rarely, never faster than the polite floor', () => {
    expect(pollInterval(0, false, 120)).toBe(60_000); // a cancellation here is gone in minutes
    expect(pollInterval(5, false, 120)).toBe(120_000);
    expect(pollInterval(30, false, 120)).toBe(300_000); // one more table is not news
    expect(pollInterval(0, true, 120)).toBe(240_000); // failing: back off, do not add to its trouble
    expect(pollInterval(0, false, 10)).toBe(POLITE_FLOOR_SECONDS * 1000); // no setting can hammer a restaurant
  });

  it('only reads the restaurants that are due, so scarce ones get the request budget', async () => {
    const demo = demoPlatform();
    const reads: string[] = [];
    const counting: Platform = { ...demo, openDates: undefined, getSlots: (r, d, p) => (reads.push(r.id), demo.getSlots(r, d, p)) };
    const { radar, watch, advance } = setup({ platform: counting });
    watch({ weekdays: [5] }); // Klepel: nothing open, scarce
    watch({ restaurantId: 'alba', weekdays: [5], timeFrom: '12:00', timeTo: '23:00' });
    for (const t of ['12:00', '12:15', '12:30', '12:45', '13:00', '13:15', '13:30', '13:45', '14:00', '14:15', '14:30', '14:45']) {
      demo.open('alba', FRI, t); // Alba: plenty open
    }
    await radar.tick({ all: true });
    reads.length = 0;

    advance(61_000);
    await radar.tick();
    expect(new Set(reads)).toEqual(new Set(['klepel'])); // Klepel due after 60 s, Alba not for 5 min

    reads.length = 0;
    advance(5 * MIN);
    await radar.tick();
    expect(new Set(reads)).toEqual(new Set(['klepel', 'alba']));
  });

  it('does not write a heartbeat row when nothing was due', async () => {
    const { store, radar, watch } = setup();
    watch();
    await radar.tick({ all: true });
    await radar.tick(); // same instant: nothing due
    expect(store.listChecks(10)).toHaveLength(1);
  });
});

describe('push hygiene', () => {
  it('does not push the tables that were already open when the user started watching', async () => {
    const { store, demo, notifier, radar, watch } = setup();
    const w = watch();
    demo.open('klepel', FRI, '19:30');
    demo.open('klepel', SAT, '20:00');
    await radar.tick({ all: true });
    expect(notifier.sent).toHaveLength(0); // the dashboard shows them; a push would be noise
    expect(store.openSightings(w.id).map((s) => s.notified)).toEqual([2, 2]);
  });

  it('pushes loudly when a scarce restaurant opens a table, quietly when it has plenty', async () => {
    const { demo, notifier, radar, watch, advance } = setup();
    watch();
    await radar.tick({ all: true });
    demo.open('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(notifier.sent.at(-1)!.priority).toBe('max'); // nothing was open: this is the news

    for (const t of ['19:00', '19:15', '19:45']) demo.open('klepel', SAT, t);
    advance(2 * MIN);
    await radar.tick({ all: true });
    demo.open('klepel', SAT, '20:00');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(notifier.sent.at(-1)!.priority).toBe('low'); // four open already: one more is not worth a sound
  });

  it('says "gone" only for tables it pushed loudly, not for every table that fills up', async () => {
    const { demo, notifier, radar, watch, advance } = setup();
    watch();
    demo.open('klepel', SAT, '20:00'); // open from the start: never pushed
    await radar.tick({ all: true });
    demo.open('klepel', FRI, '19:30'); // new and scarce: pushed loudly
    advance(2 * MIN);
    await radar.tick({ all: true });
    demo.close('klepel', SAT, '20:00');
    demo.close('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    const gone = notifier.sent.filter((n) => n.title.startsWith('Gone'));
    expect(gone).toHaveLength(1);
    expect(gone[0]!.body).toContain('Fri 9 Oct 19:30');
    expect(gone[0]!.body).not.toContain('Sat');
  });

  it('pushes a table on a day that just came into range: restaurants release new dates at midnight', async () => {
    const { demo, notifier, radar, watch, advance } = setup();
    watch();
    await radar.tick({ all: true });
    demo.open('klepel', '2026-10-20', '19:30'); // 14 days out from tomorrow
    advance(24 * 60 * MIN);
    await radar.tick({ all: true });
    expect(notifier.sent.map((n) => n.title)).toEqual(['Table open: Café de Klepel']);
  });
});

describe('auto-book guards', () => {
  const bookedRow = (date: string, createdAt: string) => ({
    watchId: null,
    restaurantId: 'alba',
    restaurantName: 'Alba',
    date,
    time: '19:00',
    partySize: 2,
    status: 'booked' as const,
    reference: 'X1',
    paymentUrl: null,
    error: null,
    createdAt,
  });

  it('never books a second table on an evening the user already has one', async () => {
    const { store, demo, notifier, radar, watch, advance } = setup({ autoBookEnabled: true });
    watch({ autoBook: true });
    await radar.tick({ all: true });
    store.addBooking({ ...bookedRow(FRI, '2026-09-01T10:00:00Z'), source: 'you' });
    demo.open('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(demo.bookings).toHaveLength(0);
    expect(notifier.sent.at(-1)!.body).toContain('already have a table that evening');
  });

  it('books another evening when the first open table falls on an evening the user already has', async () => {
    const { store, demo, radar, watch, advance } = setup({ autoBookEnabled: true });
    watch({ autoBook: true });
    await radar.tick({ all: true });
    store.addBooking({ ...bookedRow(FRI, '2026-09-01T10:00:00Z'), source: 'you' });
    demo.open('klepel', FRI, '19:30'); // sorts first, but Friday is taken care of
    demo.open('klepel', SAT, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(demo.bookings.map((b) => b.date)).toEqual([SAT]);
  });

  it('auto-books at most one table per 24 hours across all watches', async () => {
    const { store, demo, notifier, radar, watch, advance } = setup({ autoBookEnabled: true });
    watch({ autoBook: true });
    await radar.tick({ all: true });
    store.addBooking(bookedRow(SAT, new Date(START.getTime() - AUTOBOOK_WINDOW_MS / 2).toISOString())); // Seated booked 12 h ago
    demo.open('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(demo.bookings).toHaveLength(0);
    expect(notifier.sent.at(-1)!.body).toContain('last 24 hours');
  });

  it('a table the user booked themselves ("I got it") does not count toward the auto-book limit', async () => {
    const { store, demo, radar, watch, advance } = setup({ autoBookEnabled: true });
    watch({ autoBook: true });
    await radar.tick({ all: true });
    store.addBooking({ ...bookedRow(SAT, START.toISOString()), source: 'you' });
    demo.open('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(demo.bookings).toHaveLength(1);
  });
});

describe('gaps', () => {
  it('logs the time Seated was not checking, so a quiet log is never mistaken for a quiet restaurant', () => {
    const { store, radar } = setup();
    radar.noteGap('2026-10-07T21:10:00Z', '2026-10-08T05:02:00Z', 'Seated was not checking');
    const [e] = store.listEvents(1);
    expect(e).toMatchObject({ kind: 'gap', restaurantId: '*' });
    expect(e!.detail).toBe('Seated was not checking for 7 h 52 min, 23:10–07:02'); // Amsterdam time
  });
});

describe('a restaurant that changes booking system', () => {
  it('starts its watches fresh instead of logging every old open table as taken', async () => {
    const { store, demo, radar, watch, advance } = setup();
    const w = watch();
    await radar.tick({ all: true });
    demo.open('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(store.openSightings(w.id)).toHaveLength(1);

    // Klepel moves from Formitable to Zenchef (as it did in Oct 2026).
    const moved = store.seedRestaurants([
      { id: 'klepel', name: 'Café de Klepel', platform: 'zenchef', platformUid: '382832', website: null, city: 'Amsterdam', address: null },
    ]);
    expect(moved).toEqual(['klepel']);
    expect(store.openSightings(w.id)).toHaveLength(0);
    expect(store.watchCheckedDates(w.id).size).toBe(0); // the next read is a first read: no pushes, no "taken"
    expect(store.listEvents(10).filter((e) => e.kind === 'taken')).toHaveLength(0);
  });

  it('does not carry a loud push over to the new system, so no "Gone" pushes follow for tables nobody was told about', async () => {
    const { store, demo, notifier, radar, watch, advance } = setup();
    const w = watch();
    await radar.tick({ all: true });
    demo.open('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true }); // a loud push on Formitable
    expect(store.openSightings(w.id)[0]!.notified).toBe(LOUD);
    const pushes = notifier.sent.length;

    store.seedRestaurants([
      { id: 'klepel', name: 'Café de Klepel', platform: 'zenchef', platformUid: '382832', website: null, city: 'Amsterdam', address: null },
    ]);
    advance(MIN);
    await radar.tick({ all: true }); // Zenchef shows the same table a minute later: a first read
    expect(store.openSightings(w.id)[0]!.notified).toBe(QUIET);
    demo.close('klepel', FRI, '19:30');
    advance(2 * MIN);
    await radar.tick({ all: true });
    expect(notifier.sent.length).toBe(pushes); // no "Gone:" push
  });

  it('keeps the watch state when only the id changed (Tebi rotates ids on every start)', () => {
    const { store, watch } = setup();
    const w = watch();
    store.addSighting(w.id, FRI, '19:30', 'https://example.com', START.toISOString());
    store.seedRestaurants([
      { id: 'klepel', name: 'Café de Klepel', platform: 'formitable', platformUid: 'ffffffff', website: null, city: 'Amsterdam', address: null },
    ]);
    expect(store.openSightings(w.id)).toHaveLength(1);
  });
});

describe('quiet hours', () => {
  const HOUR = 60 * MIN;
  const NIGHT = { from: '00:00', to: '08:00' };
  const tablePushes = (n: ReturnType<typeof memoryNotifier>) => n.sent.filter((p) => /open:/.test(p.title));

  it('holds a table that opens at night and pushes it once at 08:00, while it is still open', async () => {
    const { demo, notifier, radar, watch, advance } = setup({ quietHours: NIGHT });
    watch();
    await radar.tick({ all: true }); // first read, Tuesday 12:00
    advance(14 * HOUR); // Wednesday 02:00
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(tablePushes(notifier)).toHaveLength(0); // no buzz at 02:00

    advance(6 * HOUR + 5 * MIN); // 08:05
    await radar.tick({ all: true });
    expect(tablePushes(notifier)).toHaveLength(1);
    expect(tablePushes(notifier)[0]!.priority).toBe('max');
    await radar.tick({ all: true });
    expect(tablePushes(notifier)).toHaveLength(1); // once, not again
  });

  it('stays silent about a table that opened and went during the night: nobody was told, so no "Gone" either', async () => {
    const { demo, notifier, radar, watch, advance } = setup({ quietHours: NIGHT });
    watch();
    await radar.tick({ all: true });
    advance(14 * HOUR);
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    advance(2 * HOUR);
    demo.close('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    advance(5 * HOUR); // 09:00
    await radar.tick({ all: true });
    expect(notifier.sent).toHaveLength(0);
  });

  it('still pushes loudly at 08:00 when several tables opened at night: the user knew of none of them', async () => {
    const { demo, notifier, radar, watch, advance } = setup({ quietHours: NIGHT });
    watch();
    await radar.tick({ all: true });
    advance(14 * HOUR);
    for (const t of ['19:00', '19:30', '20:00']) demo.open('klepel', FRI, t);
    await radar.tick({ all: true });
    advance(6 * HOUR + 5 * MIN);
    await radar.tick({ all: true });
    expect(tablePushes(notifier)).toHaveLength(1);
    expect(tablePushes(notifier)[0]!.priority).toBe('max');
  });
});

describe('watches past their last day', () => {
  it('pauses a watch whose end date has passed, quietly closes its tables and stops reading it', async () => {
    const { store, demo, notifier, radar, watch, advance } = setup();
    const w = watch({ dateFrom: FRI, dateTo: FRI });
    await radar.tick({ all: true });
    demo.open('klepel', FRI, '19:30');
    await radar.tick({ all: true });
    expect(store.openSightings(w.id)).toHaveLength(1);
    const pushes = notifier.sent.length;

    advance(4 * 24 * 60 * MIN); // Saturday 10 Oct: Friday is over
    const report = await radar.tick({ all: true });
    expect(store.getWatch(w.id)!.status).toBe('paused');
    expect(store.openSightings(w.id)).toHaveLength(0);
    expect(store.watchCheckedDates(w.id).size).toBe(0);
    expect(report.restaurants).toBe(0); // not read, so it does not count as a check for /api/health
    expect(store.listChecks(10)).toHaveLength(2);
    expect(notifier.sent).toHaveLength(pushes); // no "Gone" for a table whose evening simply passed
  });

  it('leaves open-ended watches and watches that end today alone', async () => {
    const { store, radar, watch } = setup();
    const open = watch();
    const endsToday = watch({ dateFrom: '2026-10-06', dateTo: '2026-10-06' });
    const ended = watch({ dateFrom: '2026-10-01', dateTo: '2026-10-05' });
    const report = await radar.tick({ all: true });
    expect(store.getWatch(open.id)!.status).toBe('watching');
    expect(store.getWatch(endsToday.id)!.status).toBe('watching');
    expect(store.getWatch(ended.id)!.status).toBe('paused');
    expect(report.watches).toBe(2);
  });

  it('ends a watch on the Amsterdam calendar, not the UTC one: Friday is over at 00:00 Amsterdam time', async () => {
    const { store, radar, watch, advance } = setup();
    const w = watch({ dateFrom: FRI, dateTo: FRI });
    advance(Date.parse('2026-10-09T21:30:00Z') - START.getTime()); // Fri 23:30 in Amsterdam
    await radar.tick({ all: true });
    expect(store.getWatch(w.id)!.status).toBe('watching');
    advance(60 * MIN); // Sat 00:30 in Amsterdam, still Friday in UTC
    await radar.tick({ all: true });
    expect(store.getWatch(w.id)!.status).toBe('paused');
  });
});

describe('repeat alarm (scarce table on a dated watch)', () => {
  const stills = (n: ReturnType<typeof memoryNotifier>) => n.sent.filter((p) => p.title.startsWith('Still open'));

  /** A dated watch with one table loudly pushed at the returned time. */
  async function pushed(opts: Parameters<typeof setup>[0] = {}, over: Partial<WatchInput> = {}, source: string | null = null) {
    const s = setup(opts);
    const input: WatchInput = {
      restaurantId: 'klepel',
      partySize: 2,
      dateFrom: FRI,
      dateTo: FRI,
      weekdays: null,
      timeFrom: '19:00',
      timeTo: '21:00',
      autoBook: false,
      ...over,
    };
    const w = s.store.createWatch(input, START.toISOString(), source);
    await s.radar.tick({ all: true }); // first read
    s.demo.open('klepel', FRI, '19:30');
    await s.radar.tick({ all: true });
    expect(s.notifier.sent.map((p) => p.priority)).toEqual(['max']);
    return { ...s, w };
  }

  /** Ticks every `step` minutes for `minutes`; returns the minute marks at which a "Still open" push went out. */
  async function run(s: Awaited<ReturnType<typeof pushed>>, minutes: number, step = 0.5) {
    const fired: number[] = [];
    for (let t = step; t <= minutes; t += step) {
      s.advance(step * MIN);
      const before = stills(s.notifier).length;
      await s.radar.tick({ all: true });
      if (stills(s.notifier).length > before) fired.push(t);
    }
    return fired;
  }

  it('repeats at 1, 2, 3, 5, 10, 20 and 30 minutes while the table stays open, then stops', async () => {
    const s = await pushed();
    expect(await run(s, 45)).toEqual([...REPEAT_AFTER_MIN]);
    expect(stills(s.notifier).map((p) => p.title)).toEqual(
      REPEAT_AFTER_MIN.map((_, i) => `Still open (${i + 1}/7): Café de Klepel`),
    );
    const last = stills(s.notifier).at(-1)!;
    expect(last).toMatchObject({ priority: 'max', tags: ['rotating_light'] });
    expect(last.url).toContain('date=2026-10-09');
    expect(last.body).toBe('2 people\nFri 9 Oct 19:30');
  });

  it('never repeats on an open-ended watch: those push once', async () => {
    const s = await pushed({}, { dateFrom: null, dateTo: null });
    expect(await run(s, 40)).toEqual([]);
  });

  it('never repeats on a watch made from a seated.food list', async () => {
    const s = await pushed({}, {}, 'list');
    expect(await run(s, 40)).toEqual([]);
  });

  it('never repeats on a failed read: an error is no proof the table is still there', async () => {
    const demo = demoPlatform();
    let failing = false;
    const flaky: Platform = { ...demo, getSlots: (r, d, p) => (failing ? Promise.reject(new Error('timeout')) : demo.getSlots(r, d, p)) };
    const base = setup({ platform: flaky });
    const w = base.watch({ dateFrom: FRI, dateTo: FRI });
    await base.radar.tick({ all: true });
    demo.open('klepel', FRI, '19:30');
    await base.radar.tick({ all: true });
    expect(base.notifier.sent.map((p) => p.priority)).toEqual(['max']);
    const s = { ...base, w };
    failing = true;
    expect(await run(s, 40)).toEqual([]);
    expect(s.store.openSightings(s.w.id)).toHaveLength(1); // kept open, as on any failed read
    failing = false;
    expect(await run(s, 5)).toEqual([0.5]); // back: one push, at the step the time has reached
    expect(stills(s.notifier).map((p) => p.title)).toEqual(['Still open (7/7): Café de Klepel']);
  });

  it('stays quiet in quiet hours, and sends one push, not a burst, when they end', async () => {
    const s = setup({ quietHours: { from: '00:00', to: '08:00' } });
    s.watch({ dateFrom: FRI, dateTo: FRI });
    await s.radar.tick({ all: true }); // Tuesday 12:00
    s.advance((11 * 60 + 58) * MIN); // 23:58
    s.demo.open('klepel', FRI, '19:30');
    await s.radar.tick({ all: true });
    expect(openPushes(s.notifier.sent)).toHaveLength(1);
    s.advance(MIN); // 23:59
    await s.radar.tick({ all: true });
    expect(stills(s.notifier)).toHaveLength(1);
    for (let i = 0; i < 48; i++) {
      s.advance(10 * MIN); // through the night
      await s.radar.tick({ all: true });
    }
    expect(stills(s.notifier)).toHaveLength(1);
    s.advance(10 * MIN); // 08:09
    await s.radar.tick({ all: true });
    s.advance(MIN);
    await s.radar.tick({ all: true });
    expect(stills(s.notifier).map((p) => p.title)).toEqual(['Still open (1/7): Café de Klepel', 'Still open (7/7): Café de Klepel']);
  });

  it('carries the alarm over a flicker: no restart, no stop', async () => {
    const s = await pushed();
    const first = s.store.openSightings(s.w.id)[0]!;
    expect(await run(s, 1)).toEqual([1]);
    s.demo.close('klepel', FRI, '19:30');
    s.advance(MIN / 2);
    await s.radar.tick({ all: true });
    s.demo.open('klepel', FRI, '19:30');
    s.advance(MIN / 2);
    await s.radar.tick({ all: true });
    const again = s.store.openSightings(s.w.id)[0]!;
    expect(again.id).not.toBe(first.id);
    expect(again).toMatchObject({ notified: LOUD, pushedAt: first.pushedAt, repeats: 1 });
    // Minutes 2.5 and 3 after the first push: steps 2 and 3, on the first push's clock.
    expect(await run(s, 1)).toEqual([0.5, 1]);
    expect(stills(s.notifier).map((p) => p.title.slice(0, 16))).toEqual(['Still open (1/7)', 'Still open (2/7)', 'Still open (3/7)']);
  });

  it('does not burst on a table pushed before repeats existed', async () => {
    const s = await pushed();
    s.store.db.prepare('UPDATE sightings SET pushed_at = NULL, repeats = 0').run();
    expect(await run(s, 40)).toEqual([]);
  });

  it('stops the moment the table is taken', async () => {
    const s = await pushed();
    expect(await run(s, 1)).toEqual([1]);
    s.demo.close('klepel', FRI, '19:30');
    expect(await run(s, 40)).toEqual([]);
    expect(s.notifier.sent.filter((p) => p.title.startsWith('Gone'))).toHaveLength(1);
  });

  it('sends no "Still open" after an unclear auto-book paused the watch: "Check your email" is the last word', async () => {
    let bookable = false;
    const demo = demoPlatform();
    const platform: Platform = {
      ...demo,
      getSlots: async (r, d, p) => (await demo.getSlots(r, d, p)).map((s) => ({ ...s, autoBookable: bookable })),
      book: async () => ({ ok: false, uncertain: true, error: 'timeout' }),
    };
    const s = setup({ autoBookEnabled: true, platform });
    const w = s.watch({ dateFrom: FRI, dateTo: FRI, autoBook: true });
    await s.radar.tick({ all: true }); // first read
    demo.open('klepel', FRI, '19:30');
    await s.radar.tick({ all: true }); // loud push, not bookable yet
    bookable = true;
    s.advance(MIN); // the first repeat step is due
    await s.radar.tick({ all: true });
    expect(s.notifier.sent.map((p) => p.title)).toEqual(['Table open: Café de Klepel', 'Check your email: Café de Klepel']);
    expect(s.store.getWatch(w.id)!.status).toBe('paused');
  });

  it('retries a repeat that did not go out', async () => {
    const s = await pushed();
    const send = vi.spyOn(s.notifier, 'send').mockResolvedValueOnce(false);
    s.advance(MIN);
    await s.radar.tick({ all: true });
    expect(s.store.openSightings(s.w.id)[0]!.repeats).toBe(0);
    s.advance(MIN / 2);
    await s.radar.tick({ all: true });
    expect(s.store.openSightings(s.w.id)[0]!.repeats).toBe(1);
    send.mockRestore();
  });
});
