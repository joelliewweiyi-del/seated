import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DayState, Restaurant } from './platforms/types.js';

export type WatchStatus = 'watching' | 'paused' | 'booked';

export interface Watch {
  id: number;
  restaurantId: string;
  partySize: number;
  dateFrom: string | null; // null = today
  dateTo: string | null; // null = today + horizon
  weekdays: number[] | null; // ISO 1 = Mon ... 7 = Sun; null = any day
  timeFrom: string;
  timeTo: string;
  autoBook: boolean;
  status: WatchStatus;
  createdAt: string;
  /** Who made the watch: null = the user, 'list' = a list on seated.food (myLists.ts). */
  source: string | null;
}

export type WatchInput = Omit<Watch, 'id' | 'status' | 'createdAt' | 'source'>;

export interface Sighting {
  id: number;
  watchId: number;
  date: string;
  time: string;
  bookingUrl: string;
  firstSeenAt: string;
  lastSeenAt: string;
  goneAt: string | null;
  /** 0 = not pushed yet (retried while open), LOUD = pushed with sound, QUIET = pushed quietly or on purpose not at all. */
  notified: number;
  /** When the loud push for this table went out; null on tables pushed before repeats existed (never repeated). */
  pushedAt: string | null;
  /** Repeat pushes sent so far (radar.ts REPEAT_AFTER_MIN). */
  repeats: number;
}

/** The census's last read of one restaurant. */
export interface CensusReadRow {
  /** Last good read. */
  readAt: string | null;
  error: string | null;
  /** First failed read since the last good one. */
  errorSince: string | null;
  /** When the user was told this restaurant keeps failing; null = not yet. */
  alertedAt: string | null;
}

export const LOUD = 1;
export const QUIET = 2;

// uncertain: the platform did not answer clearly; a booking may exist. Treated as live.
export type BookingStatus = 'booked' | 'needs_payment' | 'uncertain' | 'failed';

export interface Booking {
  id: number;
  watchId: number | null;
  restaurantId: string;
  restaurantName: string;
  date: string;
  time: string;
  partySize: number;
  status: BookingStatus;
  reference: string | null;
  paymentUrl: string | null;
  error: string | null;
  createdAt: string;
  /** The user has been told about this booking. Unsent notices are retried every check. */
  notified: boolean;
  /** 'seated' = auto-booked; 'you' = the user booked it and told Seated ("I got it"). */
  source: 'seated' | 'you';
}

/**
 * One change the radar saw, for the activity log.
 *   listed   - open when the watch was first checked, or on a day that just came into range
 *   opened   - a new table on a day that was already watched
 *   reopened - a table that was taken earlier and is open again
 *   taken    - an open table disappeared on a day that was read successfully
 *   error    - reading this restaurant started to fail; recovered - it works again
 *   gap      - Seated was not checking for a while (stopped, or the computer slept); restaurant id '*'
 */
export type EventKind = 'listed' | 'opened' | 'reopened' | 'taken' | 'error' | 'recovered' | 'gap';

export interface RadarEvent {
  id: number;
  at: string;
  kind: EventKind;
  restaurantId: string;
  watchId: number | null;
  partySize: number | null;
  date: string | null;
  time: string | null;
  detail: string | null;
}

/** One finished check, so a quiet log can be told apart from a radar that stopped. */
export interface CheckRow {
  id: number;
  startedAt: string;
  finishedAt: string;
  restaurants: number;
  requests: number;
  failedRequests: number;
  newTables: number;
  tablesTaken: number;
}

export interface Settings {
  ntfyServer: string;
  ntfyTopic: string;
  guestFirstName: string;
  guestLastName: string;
  guestEmail: string;
  guestPhone: string;
}

export interface DayStateRow {
  date: string;
  state: DayState;
  /** Free times of an open day. Null = not read. */
  times: string[] | null;
  /** When the times were read; a pass reads only some far days and carries the rest over (census.ts). */
  timesAt?: string | null;
}

export interface RestaurantRow extends Restaurant {
  custom: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
}

const DEFAULT_SETTINGS: Settings = {
  ntfyServer: 'https://ntfy.sh',
  ntfyTopic: '',
  guestFirstName: '',
  guestLastName: '',
  guestEmail: '',
  guestPhone: '',
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  platform_uid TEXT,
  website TEXT,
  city TEXT,
  address TEXT,
  custom INTEGER NOT NULL DEFAULT 0,
  last_checked_at TEXT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS watches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  party_size INTEGER NOT NULL,
  date_from TEXT,
  date_to TEXT,
  weekdays TEXT,
  time_from TEXT NOT NULL,
  time_to TEXT NOT NULL,
  auto_book INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'watching',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sightings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  watch_id INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  booking_url TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  gone_at TEXT,
  notified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sightings_watch ON sightings(watch_id, date, time);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  watch_id INTEGER REFERENCES watches(id) ON DELETE SET NULL,
  restaurant_id TEXT NOT NULL,
  restaurant_name TEXT NOT NULL,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  party_size INTEGER NOT NULL,
  status TEXT NOT NULL,
  reference TEXT,
  payment_url TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  watch_id INTEGER REFERENCES watches(id) ON DELETE SET NULL,
  party_size INTEGER,
  date TEXT,
  time TEXT,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  restaurants INTEGER NOT NULL,
  requests INTEGER NOT NULL,
  failed_requests INTEGER NOT NULL,
  new_tables INTEGER NOT NULL,
  tables_taken INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- The public map's census: what each restaurant's calendar says per day (census.ts). Restaurant facts only.
CREATE TABLE IF NOT EXISTS day_states (
  restaurant_id TEXT NOT NULL,
  party_size INTEGER NOT NULL,
  date TEXT NOT NULL,
  state TEXT NOT NULL,
  times TEXT,
  read_at TEXT NOT NULL,
  PRIMARY KEY (restaurant_id, party_size, date)
);
CREATE TABLE IF NOT EXISTS census_reads (
  restaurant_id TEXT PRIMARY KEY,
  read_at TEXT,
  error TEXT,
  error_at TEXT
);
`;

type Row = Record<string, unknown>;

const toRestaurant = (r: Row): RestaurantRow => ({
  id: r.id as string,
  name: r.name as string,
  platform: r.platform as string,
  platformUid: (r.platform_uid as string | null) ?? null,
  website: (r.website as string | null) ?? null,
  city: (r.city as string | null) ?? null,
  address: (r.address as string | null) ?? null,
  hot: (r.hot as number | null) ?? null,
  hotWhy: (r.hot_why as string | null) ?? null,
  custom: r.custom === 1,
  lastCheckedAt: (r.last_checked_at as string | null) ?? null,
  lastError: (r.last_error as string | null) ?? null,
});

const toWatch = (r: Row): Watch => ({
  id: r.id as number,
  restaurantId: r.restaurant_id as string,
  partySize: r.party_size as number,
  dateFrom: (r.date_from as string | null) ?? null,
  dateTo: (r.date_to as string | null) ?? null,
  weekdays: r.weekdays ? (r.weekdays as string).split(',').map(Number) : null,
  timeFrom: r.time_from as string,
  timeTo: r.time_to as string,
  autoBook: r.auto_book === 1,
  status: r.status as WatchStatus,
  createdAt: r.created_at as string,
  source: (r.source as string | null) ?? null,
});

const toSighting = (r: Row): Sighting => ({
  id: r.id as number,
  watchId: r.watch_id as number,
  date: r.date as string,
  time: r.time as string,
  bookingUrl: r.booking_url as string,
  firstSeenAt: r.first_seen_at as string,
  lastSeenAt: r.last_seen_at as string,
  goneAt: (r.gone_at as string | null) ?? null,
  notified: r.notified as number,
  pushedAt: (r.pushed_at as string | null) ?? null,
  repeats: (r.repeats as number | null) ?? 0,
});

const toBooking = (r: Row): Booking => ({
  id: r.id as number,
  watchId: (r.watch_id as number | null) ?? null,
  restaurantId: r.restaurant_id as string,
  restaurantName: r.restaurant_name as string,
  date: r.date as string,
  time: r.time as string,
  partySize: r.party_size as number,
  status: r.status as BookingStatus,
  reference: (r.reference as string | null) ?? null,
  paymentUrl: (r.payment_url as string | null) ?? null,
  error: (r.error as string | null) ?? null,
  notified: r.notified === 1,
  createdAt: r.created_at as string,
  source: (r.source as 'seated' | 'you' | null) ?? 'seated',
});

export class Store {
  readonly db: DatabaseSync;
  /** Emits 'change' after every logged event and finished check. The live board listens to it. */
  readonly changes = new EventEmitter().setMaxListeners(0);

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA);
    this.addColumnIfMissing('bookings', 'notified', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('restaurants', 'hot', 'INTEGER');
    this.addColumnIfMissing('restaurants', 'hot_why', 'TEXT');
    // Days of this watch that have been read without error, so a new table there is news. Null = none yet.
    this.addColumnIfMissing('watches', 'checked_dates', 'TEXT');
    this.addColumnIfMissing('bookings', 'source', "TEXT NOT NULL DEFAULT 'seated'");
    // Who made the watch: null = the user, 'list' = a list on seated.food (myLists.ts), which may also remove it.
    this.addColumnIfMissing('watches', 'source', 'TEXT');
    this.addColumnIfMissing('day_states', 'times_at', 'TEXT');
    this.addColumnIfMissing('census_reads', 'error_since', 'TEXT');
    this.addColumnIfMissing('census_reads', 'alerted_at', 'TEXT');
    this.addColumnIfMissing('sightings', 'pushed_at', 'TEXT');
    this.addColumnIfMissing('sightings', 'repeats', 'INTEGER NOT NULL DEFAULT 0');
  }

  // ── restaurants ──────────────────────────────────────────────────────────

  /**
   * Loads the curated list. Updates curated rows, never touches custom ones.
   * A restaurant that changed booking system (e.g. Formitable to Zenchef) starts its watches fresh: its old
   * open tables came from the old system, so they are closed quietly instead of being logged as "taken", and the
   * map forgets the days it read there.
   * Returns the ids of restaurants that changed system.
   */
  seedRestaurants(list: Restaurant[]): string[] {
    const before = new Map(
      (this.db.prepare('SELECT id, platform FROM restaurants WHERE custom = 0').all() as Array<{ id: string; platform: string }>).map(
        (r) => [r.id, r.platform],
      ),
    );
    const stmt = this.db.prepare(`
      INSERT INTO restaurants (id, name, platform, platform_uid, website, city, address, hot, hot_why, custom)
      VALUES (:id, :name, :platform, :platformUid, :website, :city, :address, :hot, :hotWhy, 0)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, platform = excluded.platform, platform_uid = excluded.platform_uid,
        website = excluded.website, city = excluded.city, address = excluded.address,
        hot = excluded.hot, hot_why = excluded.hot_why
      WHERE restaurants.custom = 0`);
    this.db.exec('BEGIN');
    for (const r of list) {
      stmt.run({
        id: r.id,
        name: r.name,
        platform: r.platform,
        platformUid: r.platformUid,
        website: r.website,
        city: r.city,
        address: r.address,
        hot: r.hot ?? null,
        hotWhy: r.hotWhy ?? null,
      });
    }
    this.db.exec('COMMIT');
    const switched = list.filter((r) => before.has(r.id) && before.get(r.id) !== r.platform).map((r) => r.id);
    const now = new Date().toISOString();
    for (const id of switched) {
      for (const w of this.listWatches().filter((x) => x.restaurantId === id)) {
        this.closeAllSightings(w.id, now);
        this.setWatchCheckedDates(w.id, null);
      }
      this.markChecked(id, now, null);
      // The map's days came from the old system too: an unreadable new system, or one that reads fewer days
      // (SevenRooms: 21), would otherwise show them for weeks (Marie, The White Room, 5 Nov 2026).
      this.db.prepare('DELETE FROM day_states WHERE restaurant_id = ?').run(id);
      this.db.prepare('DELETE FROM census_reads WHERE restaurant_id = ?').run(id);
    }
    return switched;
  }

  addCustomRestaurant(r: Restaurant): RestaurantRow {
    this.db
      .prepare(
        `INSERT INTO restaurants (id, name, platform, platform_uid, website, city, address, custom)
         VALUES (:id, :name, :platform, :platformUid, :website, :city, :address, 1)`,
      )
      .run({ id: r.id, name: r.name, platform: r.platform, platformUid: r.platformUid, website: r.website, city: r.city, address: r.address });
    return this.getRestaurant(r.id)!;
  }

  listRestaurants(): RestaurantRow[] {
    return this.db.prepare('SELECT * FROM restaurants ORDER BY name COLLATE NOCASE').all().map(toRestaurant);
  }

  getRestaurant(id: string): RestaurantRow | undefined {
    const row = this.db.prepare('SELECT * FROM restaurants WHERE id = ?').get(id);
    return row ? toRestaurant(row) : undefined;
  }

  findRestaurantByUid(platform: string, uid: string): RestaurantRow | undefined {
    const row = this.db
      .prepare('SELECT * FROM restaurants WHERE platform = ? AND platform_uid = ?')
      .get(platform, uid);
    return row ? toRestaurant(row) : undefined;
  }

  /** Saves a platform id that changed (Tebi rotates them). */
  updateRestaurantUid(restaurantId: string, uid: string): void {
    this.db.prepare('UPDATE restaurants SET platform_uid = ? WHERE id = ?').run(uid, restaurantId);
  }

  markChecked(restaurantId: string, at: string, error: string | null): void {
    this.db
      .prepare('UPDATE restaurants SET last_checked_at = ?, last_error = ? WHERE id = ?')
      .run(at, error, restaurantId);
  }

  // ── watches ──────────────────────────────────────────────────────────────

  listWatches(status?: WatchStatus): Watch[] {
    const rows = status
      ? this.db.prepare('SELECT * FROM watches WHERE status = ? ORDER BY id').all(status)
      : this.db.prepare('SELECT * FROM watches ORDER BY id').all();
    return rows.map(toWatch);
  }

  getWatch(id: number): Watch | undefined {
    const row = this.db.prepare('SELECT * FROM watches WHERE id = ?').get(id);
    return row ? toWatch(row) : undefined;
  }

  createWatch(input: WatchInput, now: string, source: string | null = null): Watch {
    const result = this.db
      .prepare(
        `INSERT INTO watches (restaurant_id, party_size, date_from, date_to, weekdays, time_from, time_to, auto_book, status, created_at, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'watching', ?, ?)`,
      )
      .run(
        input.restaurantId,
        input.partySize,
        input.dateFrom,
        input.dateTo,
        input.weekdays ? input.weekdays.join(',') : null,
        input.timeFrom,
        input.timeTo,
        input.autoBook ? 1 : 0,
        now,
        source,
      );
    return this.getWatch(Number(result.lastInsertRowid))!;
  }

  watchesFrom(source: string): Watch[] {
    return this.db.prepare('SELECT * FROM watches WHERE source = ? ORDER BY id').all(source).map(toWatch);
  }

  updateWatch(id: number, patch: Partial<WatchInput & { status: WatchStatus }>): Watch | undefined {
    const current = this.getWatch(id);
    if (!current) return undefined;
    const next = { ...current, ...patch };
    this.db
      .prepare(
        `UPDATE watches SET party_size = ?, date_from = ?, date_to = ?, weekdays = ?, time_from = ?, time_to = ?,
         auto_book = ?, status = ? WHERE id = ?`,
      )
      .run(
        next.partySize,
        next.dateFrom,
        next.dateTo,
        next.weekdays ? next.weekdays.join(',') : null,
        next.timeFrom,
        next.timeTo,
        next.autoBook ? 1 : 0,
        next.status,
        id,
      );
    return this.getWatch(id);
  }

  watchCheckedDates(id: number): Set<string> {
    const row = this.db.prepare('SELECT checked_dates FROM watches WHERE id = ?').get(id);
    const value = row?.checked_dates as string | null | undefined;
    return new Set(value ? value.split(',') : []);
  }

  /** null forgets every day, so the next check starts fresh (after the user edits or resumes a watch). */
  setWatchCheckedDates(id: number, dates: string[] | null): void {
    this.db.prepare('UPDATE watches SET checked_dates = ? WHERE id = ?').run(dates?.length ? dates.join(',') : null, id);
  }

  deleteWatch(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM watches WHERE id = ?').run(id).changes) > 0;
  }

  // ── sightings ────────────────────────────────────────────────────────────

  openSightings(watchId: number): Sighting[] {
    return this.db
      .prepare('SELECT * FROM sightings WHERE watch_id = ? AND gone_at IS NULL ORDER BY date, time')
      .all(watchId)
      .map(toSighting);
  }

  /** The most recent sighting of one slot for one watch, open or gone. */
  lastSighting(watchId: number, date: string, time: string): Sighting | undefined {
    const row = this.db
      .prepare('SELECT * FROM sightings WHERE watch_id = ? AND date = ? AND time = ? ORDER BY id DESC LIMIT 1')
      .get(watchId, date, time);
    return row ? toSighting(row) : undefined;
  }

  addSighting(watchId: number, date: string, time: string, bookingUrl: string, now: string): Sighting {
    const result = this.db
      .prepare(
        `INSERT INTO sightings (watch_id, date, time, booking_url, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(watchId, date, time, bookingUrl, now, now);
    return toSighting(this.db.prepare('SELECT * FROM sightings WHERE id = ?').get(result.lastInsertRowid)!);
  }

  touchSighting(id: number, now: string): void {
    this.db.prepare('UPDATE sightings SET last_seen_at = ? WHERE id = ?').run(now, id);
  }

  closeSighting(id: number, now: string): void {
    this.db.prepare('UPDATE sightings SET gone_at = ? WHERE id = ? AND gone_at IS NULL').run(now, id);
  }

  closeAllSightings(watchId: number, now: string): void {
    this.db.prepare('UPDATE sightings SET gone_at = ? WHERE watch_id = ? AND gone_at IS NULL').run(now, watchId);
  }

  markNotified(ids: number[], level: number = LOUD): void {
    const stmt = this.db.prepare('UPDATE sightings SET notified = ? WHERE id = ?');
    for (const id of ids) stmt.run(level, id);
  }

  /** The loud push went out: the repeat alarm counts from here. */
  markPushed(ids: number[], at: string): void {
    const stmt = this.db.prepare('UPDATE sightings SET pushed_at = ?, repeats = 0 WHERE id = ?');
    for (const id of ids) stmt.run(at, id);
  }

  markRepeated(ids: number[], repeats: number): void {
    const stmt = this.db.prepare('UPDATE sightings SET repeats = ? WHERE id = ?');
    for (const id of ids) stmt.run(repeats, id);
  }

  /** A flicker reopen carries on the alarm of the table it replaces. */
  copyRepeatState(id: number, pushedAt: string | null, repeats: number): void {
    this.db.prepare('UPDATE sightings SET pushed_at = ?, repeats = ? WHERE id = ?').run(pushedAt, repeats, id);
  }

  recentSightings(limit: number): Sighting[] {
    return this.db.prepare('SELECT * FROM sightings ORDER BY id DESC LIMIT ?').all(limit).map(toSighting);
  }

  // ── public map census ────────────────────────────────────────────────────

  /**
   * Replaces what is known from `from` on with a successful read: a day the system no longer answers for is unknown,
   * not its old answer (a calendar switched off, 5 Nov 2026). A failed read never comes here, so it keeps the days.
   */
  saveDayStates(restaurantId: string, partySize: number, readAt: string, rows: DayStateRow[], from: string): void {
    const stmt = this.db.prepare(
      `INSERT INTO day_states (restaurant_id, party_size, date, state, times, read_at, times_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(restaurant_id, party_size, date) DO UPDATE SET state = excluded.state, times = excluded.times, read_at = excluded.read_at, times_at = excluded.times_at`,
    );
    this.db.exec('BEGIN');
    this.db.prepare('DELETE FROM day_states WHERE restaurant_id = ? AND party_size = ? AND date >= ?').run(restaurantId, partySize, from);
    for (const r of rows) stmt.run(restaurantId, partySize, r.date, r.state, r.times ? r.times.join(',') : null, readAt, r.times ? (r.timesAt ?? readAt) : null);
    this.db.exec('COMMIT');
  }

  /** Days from `from` on, for one party size (one restaurant when `restaurantId` is given). */
  dayStates(partySize: number, from: string, restaurantId?: string): Array<DayStateRow & { restaurantId: string; readAt: string }> {
    const rows = restaurantId
      ? this.db.prepare('SELECT * FROM day_states WHERE party_size = ? AND date >= ? AND restaurant_id = ? ORDER BY date').all(partySize, from, restaurantId)
      : this.db.prepare('SELECT * FROM day_states WHERE party_size = ? AND date >= ? ORDER BY date').all(partySize, from);
    return (rows as Row[]).map((r) => ({
      restaurantId: r.restaurant_id as string,
      date: r.date as string,
      state: r.state as DayStateRow['state'],
      times: r.times ? (r.times as string).split(',') : null,
      timesAt: (r.times_at as string | null) ?? null,
      readAt: r.read_at as string,
    }));
  }

  forgetDayStatesBefore(date: string): void {
    this.db.prepare('DELETE FROM day_states WHERE date < ?').run(date);
  }

  /**
   * A failed read keeps the last read time and the days already known, like the radar keeps open tables on errors.
   * It also keeps when the failing started and whether the user was told; a good read clears both.
   */
  markCensusRead(restaurantId: string, at: string, error: string | null): void {
    if (error) {
      this.db
        .prepare(
          `INSERT INTO census_reads (restaurant_id, error, error_at, error_since) VALUES (?, ?, ?, ?)
           ON CONFLICT(restaurant_id) DO UPDATE SET error = excluded.error, error_at = excluded.error_at,
             error_since = COALESCE(census_reads.error_since, excluded.error_since)`,
        )
        .run(restaurantId, error, at, at);
    } else {
      this.db
        .prepare(
          `INSERT INTO census_reads (restaurant_id, read_at) VALUES (?, ?)
           ON CONFLICT(restaurant_id) DO UPDATE SET read_at = excluded.read_at, error = NULL, error_at = NULL,
             error_since = NULL, alerted_at = NULL`,
        )
        .run(restaurantId, at);
    }
  }

  markCensusAlerted(restaurantIds: string[], at: string): void {
    const stmt = this.db.prepare('UPDATE census_reads SET alerted_at = ? WHERE restaurant_id = ?');
    for (const id of restaurantIds) stmt.run(at, id);
  }

  censusReads(): Map<string, CensusReadRow> {
    const rows = this.db.prepare('SELECT * FROM census_reads').all() as Row[];
    return new Map(
      rows.map((r) => [
        r.restaurant_id as string,
        {
          readAt: (r.read_at as string | null) ?? null,
          error: (r.error as string | null) ?? null,
          errorSince: (r.error_since as string | null) ?? null,
          alertedAt: (r.alerted_at as string | null) ?? null,
        },
      ]),
    );
  }

  // ── activity log ─────────────────────────────────────────────────────────

  addEvent(e: Omit<RadarEvent, 'id'>): void {
    this.db
      .prepare(
        `INSERT INTO events (at, kind, restaurant_id, watch_id, party_size, date, time, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(e.at, e.kind, e.restaurantId, e.watchId, e.partySize, e.date, e.time, e.detail);
    this.changes.emit('change', 'event');
  }

  listEvents(limit: number): RadarEvent[] {
    return this.db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT ?').all(limit).map(toEvent);
  }

  /** Every event at or after `since` (an ISO instant), oldest first, with no limit. */
  eventsSince(since: string): RadarEvent[] {
    return this.db.prepare('SELECT * FROM events WHERE at >= ? ORDER BY id').all(since).map(toEvent);
  }

  addCheck(c: Omit<CheckRow, 'id'>): void {
    this.db
      .prepare(
        `INSERT INTO checks (started_at, finished_at, restaurants, requests, failed_requests, new_tables, tables_taken)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(c.startedAt, c.finishedAt, c.restaurants, c.requests, c.failedRequests, c.newTables, c.tablesTaken);
    this.changes.emit('change', 'check');
  }

  listChecks(limit: number): CheckRow[] {
    return this.db
      .prepare('SELECT * FROM checks ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((r) => ({
        id: r.id as number,
        startedAt: r.started_at as string,
        finishedAt: r.finished_at as string,
        restaurants: r.restaurants as number,
        requests: r.requests as number,
        failedRequests: r.failed_requests as number,
        newTables: r.new_tables as number,
        tablesTaken: r.tables_taken as number,
      }));
  }

  // ── bookings ─────────────────────────────────────────────────────────────

  /** Idempotent schema change for databases made by an older version. */
  private addColumnIfMissing(table: string, column: string, type: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }

  addBooking(b: Omit<Booking, 'id' | 'notified' | 'source'> & { source?: Booking['source']; notified?: boolean }): Booking {
    const result = this.db
      .prepare(
        `INSERT INTO bookings (watch_id, restaurant_id, restaurant_name, date, time, party_size, status, reference, payment_url, error, created_at, source, notified)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        b.watchId,
        b.restaurantId,
        b.restaurantName,
        b.date,
        b.time,
        b.partySize,
        b.status,
        b.reference,
        b.paymentUrl,
        b.error,
        b.createdAt,
        b.source ?? 'seated',
        b.notified ? 1 : 0,
      );
    return toBooking(this.db.prepare('SELECT * FROM bookings WHERE id = ?').get(result.lastInsertRowid)!);
  }

  updateBooking(id: number, patch: Partial<Pick<Booking, 'status' | 'reference' | 'paymentUrl' | 'error'>>): Booking | undefined {
    const current = this.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
    if (!current) return undefined;
    const next = { ...toBooking(current), ...patch };
    this.db
      .prepare('UPDATE bookings SET status = ?, reference = ?, payment_url = ?, error = ? WHERE id = ?')
      .run(next.status, next.reference, next.paymentUrl, next.error, id);
    return toBooking(this.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id)!);
  }

  markBookingNotified(id: number): void {
    this.db.prepare('UPDATE bookings SET notified = 1 WHERE id = ?').run(id);
  }

  /** Bookings the user still has to hear about. */
  unnotifiedBookings(): Booking[] {
    return this.db
      .prepare(`SELECT * FROM bookings WHERE notified = 0 AND status IN ('booked', 'needs_payment', 'uncertain') ORDER BY id`)
      .all()
      .map(toBooking);
  }

  listBookings(limit = 50): Booking[] {
    return this.db.prepare('SELECT * FROM bookings ORDER BY id DESC LIMIT ?').all(limit).map(toBooking);
  }

  /** True if Seated already tried to book this slot for this watch, whatever the outcome. Never try twice. */
  bookingAttempted(watchId: number, date: string, time: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM bookings WHERE watch_id = ? AND date = ? AND time = ? LIMIT 1')
      .get(watchId, date, time);
    return row !== undefined;
  }

  /** Marks an unclear booking as "not booked" once the user has checked. Only works on 'uncertain'. */
  resolveUncertainBooking(id: number): boolean {
    const result = this.db
      .prepare(`UPDATE bookings SET status = 'failed' WHERE id = ? AND status = 'uncertain'`)
      .run(id);
    return Number(result.changes) > 0;
  }

  /** True if the user already has a table on this evening, through any watch. Seated never books a second one. */
  hasBookingOn(date: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM bookings WHERE date = ? AND status IN ('booked', 'needs_payment', 'uncertain') LIMIT 1`)
      .get(date);
    return row !== undefined;
  }

  /** Auto-bookings made since this instant that may hold a table (refused attempts do not count). */
  autoBookingsSince(since: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM bookings WHERE source = 'seated' AND created_at >= ? AND status IN ('booked', 'needs_payment', 'uncertain')`,
      )
      .get(since);
    return Number(row?.n ?? 0);
  }

  /** True if this watch already holds a table today or later. Guards against double booking. */
  hasLiveBooking(watchId: number, today: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM bookings WHERE watch_id = ? AND status IN ('booked', 'needs_payment', 'uncertain') AND date >= ? LIMIT 1`,
      )
      .get(watchId, today);
    return row !== undefined;
  }

  // ── settings ─────────────────────────────────────────────────────────────

  getSettings(): Settings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return { ...DEFAULT_SETTINGS, ...stored } as Settings;
  }

  saveSettings(patch: Partial<Settings>): Settings {
    const stmt = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    for (const [key, value] of Object.entries(patch)) {
      if (key in DEFAULT_SETTINGS && typeof value === 'string') stmt.run(key, value.trim());
    }
    return this.getSettings();
  }
}

function toEvent(r: Record<string, unknown>): RadarEvent {
  return {
    id: r.id as number,
    at: r.at as string,
    kind: r.kind as EventKind,
    restaurantId: r.restaurant_id as string,
    watchId: (r.watch_id as number | null) ?? null,
    partySize: (r.party_size as number | null) ?? null,
    date: (r.date as string | null) ?? null,
    time: (r.time as string | null) ?? null,
    detail: (r.detail as string | null) ?? null,
  };
}
