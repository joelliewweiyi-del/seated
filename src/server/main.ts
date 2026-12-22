import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { put } from '@vercel/blob';
import { Hono } from 'hono';
import { basicAuth } from 'hono/basic-auth';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { config } from './config.js';
import { Store } from './db.js';
import { createApi } from './api.js';
import { Radar } from './radar.js';
import { demoPlatform } from './platforms/demo.js';
import { createPlatforms, demoPlatforms } from './platforms/index.js';
import type { Platform } from './platforms/types.js';
import { memoryNotifier, ntfyNotifier } from './notify.js';
import { loadCuratedRestaurants } from './restaurants.js';
import { addDays, localDate } from './time.js';
import { runCensus } from './census.js';
import { buildMapData, buildPartyOverlay, loadGuides, loadOptOut, loadPlaces } from './mapData.js';
import { loadMapFacts } from './mapFacts.js';
// @ts-expect-error: plain JS module shared with the Vercel function, typed by its JSDoc
import { classify } from '../../deploy/map/api/classify.mjs';
import { fetchMyPlaces, syncListWatches } from './myLists.js';
import { publicAlertsHook } from './alerts.js';

const store = new Store(config.dbPath);
store.seedRestaurants(loadCuratedRestaurants());

const demo = config.demo ? demoPlatform() : null;
const platforms: Record<string, Platform> = demo
  ? demoPlatforms(demo)
  : createPlatforms({ onUidChange: (id, uid) => store.updateRestaurantUid(id, uid), maxDepositCents: config.maxDepositCents, payCard: config.payCard });
const notifier = demo || config.observe ? memoryNotifier({ quiet: config.observe }) : ntfyNotifier(() => store.getSettings());
const radar = new Radar({
  store,
  platforms,
  notifier,
  horizonDays: config.horizonDays,
  autoBookEnabled: config.autoBookEnabled,
  pollSeconds: config.pollSeconds,
  quietHours: config.quietHours,
});

// ── the check loop ─────────────────────────────────────────────────────────
// The loop wakes every ~15 s and reads the restaurants that are due. Each restaurant has its own
// interval (scarce ones every minute, plentiful ones every few minutes; see pollInterval in radar.ts).
const LOOP_MS = 15_000;
/** A loop that wakes this late was not running in between: the process stalled or the computer slept. */
const GAP_MS = 5 * 60_000;
let nextCheckAt: number | null = null;
let lastLoopAt = Date.now();
let lastPingAt = 0;
/** Did the last check that read anything get at least one answer? Idle loops keep this, so they cannot hide an outage. */
let lastReadsOk = true;

/** Optional dead man's switch: at most one ping a minute while the loop runs. If the pings stop, the service (e.g. healthchecks.io) alerts you. */
async function pingHealthcheck(): Promise<void> {
  if (!config.healthcheckUrl || Date.now() - lastPingAt < 60_000) return;
  lastPingAt = Date.now();
  await fetch(config.healthcheckUrl, { signal: AbortSignal.timeout(10_000) }).catch((err: Error) =>
    console.warn(`[health] ping failed: ${err.message}`),
  );
}

function scheduleNext(delayMs: number): void {
  nextCheckAt = Date.now() + delayMs;
  setTimeout(async () => {
    nextCheckAt = null;
    const now = Date.now();
    if (now - lastLoopAt > GAP_MS) {
      radar.noteGap(new Date(lastLoopAt).toISOString(), new Date(now).toISOString(), 'Seated was paused (computer asleep?)');
    }
    lastLoopAt = now;
    try {
      const r = await radar.tick();
      if (r.restaurants > 0) {
        const failed = r.failedRequests ? `, ${r.failedRequests} failed` : '';
        console.log(
          `[radar] ${r.restaurants} restaurants, ${r.requests} requests${failed}, ${r.newTables} new tables, ${r.bookings} booked`,
        );
      }
      // An idle loop (all watches paused, or nothing due) pings too, unless the last real reads all failed.
      if (r.restaurants > 0) lastReadsOk = r.requests === 0 || r.failedRequests < r.requests;
      if (lastReadsOk) await pingHealthcheck();
    } catch (err) {
      console.error('[radar] check crashed:', err);
    }
    lastLoopAt = Date.now();
    // ±20% jitter so we never hit a platform on an exact beat.
    scheduleNext(LOOP_MS * (0.8 + Math.random() * 0.4));
  }, delayMs);
}

/** On start: if the last check is long ago, Seated was not running. Say so in the log. */
function noteDowntime(): void {
  const [last] = store.listChecks(1);
  if (last && Date.now() - Date.parse(last.finishedAt) > GAP_MS) {
    radar.noteGap(last.finishedAt, new Date().toISOString(), 'Seated was not running');
  }
}

// ── demo data ──────────────────────────────────────────────────────────────
async function seedDemo(): Promise<void> {
  if (!demo) return;
  const today = localDate(new Date());
  const now = new Date().toISOString();
  const evenings = { dateFrom: null, dateTo: null, timeFrom: '18:30', timeTo: '21:00' };
  store.createWatch({ restaurantId: 'cafe-de-klepel', partySize: 2, weekdays: [5, 6], autoBook: false, ...evenings }, now);
  store.createWatch({ restaurantId: 'alba', partySize: 4, weekdays: null, autoBook: false, ...evenings }, now);
  store.createWatch({ restaurantId: 'bistro-feline', partySize: 2, weekdays: null, autoBook: true, ...evenings }, now);
  store.saveSettings({ guestFirstName: 'Demo', guestLastName: 'Guest', guestEmail: 'demo@example.com', guestPhone: '+31600000000' });
  demo.open('alba', addDays(today, 2), '19:30');
  demo.open('alba', addDays(today, 5), '20:00');
  demo.open('bistro-feline', addDays(today, 3), '19:00');
  await radar.tick();
}

// ── the public map's census ────────────────────────────────────────────────
// A few times a day, one calendar read per Amsterdam restaurant (see census.ts). Separate from the radar.
const optOut = loadOptOut();
const places = loadPlaces();
const guides = loadGuides();
let mapCache: { at: number; body: string } | null = null;
function mapJson(): string {
  if (mapCache && Date.now() - mapCache.at < 30_000) return mapCache.body;
  mapCache = { at: Date.now(), body: JSON.stringify(buildMapData({ store, platforms, places, optOut, guides })) };
  return mapCache.body;
}
/** data-4.json: the 4-person calendars only (buildPartyOverlay); the page lays them over data.json. */
let map4Cache: { at: number; body: string } | null = null;
function map4Json(): string {
  if (map4Cache && Date.now() - map4Cache.at < 30_000) return map4Cache.body;
  map4Cache = { at: Date.now(), body: JSON.stringify(buildPartyOverlay(buildMapData({ store, platforms, places, optOut, party: 4 }))) };
  return map4Cache.body;
}
function exportMap(): void {
  if (!config.mapExportDir) return;
  try {
    mkdirSync(config.mapExportDir, { recursive: true });
    mapCache = null;
    map4Cache = null;
    writeFileSync(`${config.mapExportDir}/data.json`, mapJson());
    writeFileSync(`${config.mapExportDir}/data-4.json`, map4Json());
  } catch (err) {
    console.error(`[census] export failed: ${err instanceof Error ? err.message : err}`);
  }
}
/** Puts data.json in the Vercel Blob store that the hosted map reads. A failed upload leaves the last one online. */
async function uploadMap(path = 'map/data.json', body = mapJson): Promise<void> {
  if (!config.mapBlobToken || demo) return; // never put the demo's made-up tables on the public map
  try {
    await put(path, body(), {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
      cacheControlMaxAge: 60,
      token: config.mapBlobToken,
    });
  } catch (err) {
    console.error(`[census] upload of ${path} failed: ${err instanceof Error ? err.message : err}; the last one stays online, the next pass tries again.`);
  }
}
/**
 * The map's characters and lists live in a free Supabase project, which pauses after a week without a request.
 * The radar uploads the map anyway, so it also reads the public Community list once a day. A failed read is logged
 * and changes nothing: the map itself does not need Supabase.
 */
let apiPingedAt = 0;
async function pingMapApi(): Promise<void> {
  if (!config.mapBlobToken || demo || Date.now() - apiPingedAt < 24 * 3600_000) return;
  apiPingedAt = Date.now();
  try {
    const { url, key } = JSON.parse(readFileSync(new URL('../../deploy/map/api.json', import.meta.url), 'utf8')) as { url: string; key: string };
    const res = await fetch(`${url}/community_lists`, { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: '{"p_limit":1}' });
    if (!res.ok) console.error(`[census] map API answered ${res.status}: characters and lists may be down; check the Supabase project "seated".`);
  } catch (err) {
    console.error(`[census] map API not reached (${err instanceof Error ? err.message : err}); nothing to do unless it repeats.`);
  }
}
const afterCensus: Array<() => Promise<void> | void> = [];
afterCensus.push(publicAlertsHook(store, platforms, Boolean(demo) || config.observe)); // demo and observe never push
let censusRunning = false;
/** Census passes since start. The 4-person pass runs on the first and then every 4th (about hourly at 15 minutes). */
let censusPass = 0;
const PARTY4_EVERY = 4;
async function census(): Promise<void> {
  if (censusRunning) return;
  censusRunning = true;
  try {
    censusPass++;
    await runCensus({ store, platforms, optOut, notifier, log: (l) => console.log(l) });
    // Calendar and the next 3 days of times only: about 12% on top of the 2-person pass, once an hour.
    const party4 = (censusPass - 1) % PARTY4_EVERY === 0;
    if (party4) await runCensus({ store, platforms, optOut, party: 4, farSlots: false, log: (l) => console.log(l) });
    mapCache = null;
    map4Cache = null;
    exportMap();
    await uploadMap();
    if (party4) await uploadMap('map/data-4.json', map4Json);
    await pingMapApi();
    for (const hook of afterCensus) {
      try {
        await hook();
      } catch (err) {
        console.error('[census] hook failed:', err);
      }
    }
  } catch (err) {
    console.error('[census] crashed:', err);
  } finally {
    censusRunning = false;
  }
}
function scheduleCensus(firstMs: number): void {
  if (!config.mapCensusMinutes) return;
  setTimeout(async () => {
    await census();
    scheduleCensus(config.mapCensusMinutes * 60_000 * (0.9 + Math.random() * 0.2));
  }, firstMs);
}
if (config.mapExportDir) setInterval(exportMap, 5 * 60_000);

// ── your lists on seated.food ──────────────────────────────────────────────
// Each restaurant on your character's lists gets a prime-time watch (myLists.ts). A failed read changes nothing.
async function syncMyLists(): Promise<void> {
  try {
    const api = JSON.parse(readFileSync(new URL('../../deploy/map/api.json', import.meta.url), 'utf8')) as { url: string; key: string };
    const places = await fetchMyPlaces(api, config.myListsKey);
    const r = syncListWatches(store, places, (x) => Boolean(platforms[x.platform] && x.platformUid), new Date().toISOString());
    if (r.added.length || r.removed.length) console.log(`[lists] watches added: ${r.added.join(', ') || '-'}; removed: ${r.removed.join(', ') || '-'}`);
    if (r.skipped.length) console.log(`[lists] no watch for ${r.skipped.join(', ')}: not readable by the radar, or over the limit of 30. Nothing to do.`);
  } catch (err) {
    console.error(`[lists] your lists were not read (${err instanceof Error ? err.message : err}); watches unchanged. If it says the key is wrong, fix SEATED_ME_KEY (1Password bara-dev/seated-me-key).`);
  }
}

// ── http ───────────────────────────────────────────────────────────────────
const app = new Hono();

if (config.password) {
  const auth = basicAuth({ username: 'seated', password: config.password });
  // The health check stays open so uptime monitors and Docker can reach it. It shows no personal data.
  app.use('*', (c, next) => (c.req.path === '/api/health' ? next() : auth(c, next)));
} else if (config.host !== '127.0.0.1' && config.host !== 'localhost') {
  console.warn('[seated] Listening beyond localhost without SEATED_PASSWORD: the API answers only requests to localhost.');
}

app.route(
  '/api',
  createApi({
    store,
    radar,
    platforms,
    notifier,
    demo,
    autoBookEnabled: config.autoBookEnabled,
    pollSeconds: config.pollSeconds,
    horizonDays: config.horizonDays,
    nextCheckAt: () => (nextCheckAt ? new Date(nextCheckAt).toISOString() : null),
    localOnly: !config.password,
  }),
);

// The map's characters and lists. Production: Supabase (supabase/schema.sql). Demo: the same SQL in PGlite, here,
// so tests never write to the real project. Never in real mode: there the map talks to Supabase itself.
if (config.demo) {
  const { createSeatedApi } = await import('./seatedApiDev.js');
  const seatedApi = await createSeatedApi();
  app.post('/map-api/rpc/:fn', async (c) => {
    const args = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const r = await seatedApi.rpc(c.req.param('fn'), args, c.req.header('x-forwarded-for') ?? '127.0.0.1');
    return c.json(r.body, r.status as 200);
  });
}

// The public map (dist/map, built by `npm run build`): a static page plus its data, read-only.
app.get('/map/data.json', (c) => c.body(mapJson(), 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }));
app.get('/map/data-4.json', (c) => c.body(map4Json(), 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }));
// The map's AI search, as on seated.food (/api/classify): Jev with TYPESAFE_API_KEY, else the labelled keyword stand-in.
const mapFacts = loadMapFacts();
app.get('/map/api/classify', async (c) => {
  // The demo server (tests) never calls Jev unless asked with SEATED_JEV=1: no test spends the key or depends on it.
  const key = config.demo && process.env.SEATED_JEV !== '1' ? undefined : process.env.TYPESAFE_API_KEY;
  const r = await classify(c.req.query('q'), (JSON.parse(mapJson()) as { restaurants: unknown[] }).restaurants, mapFacts, key);
  return c.json(r.body, r.status as 200);
});
app.get('/map', (c) => c.redirect('/map/'));
app.use('/map/*', serveStatic({ root: 'dist/map', rewriteRequestPath: (p) => p.replace(/^\/map/, '') || '/' }));

const WEB_ROOT = 'dist/web';
if (existsSync(`${WEB_ROOT}/index.html`)) {
  const indexHtml = readFileSync(`${WEB_ROOT}/index.html`, 'utf8');
  app.use('/*', serveStatic({ root: WEB_ROOT }));
  app.get('*', (c) => c.html(indexHtml)); // single-page app: every other path is the dashboard
} else {
  app.get('/', (c) => c.text('Dashboard not built. Run `npm run build`, or use `npm run dev` and open port 5173.'));
}

serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  const mode = config.demo
    ? ' (DEMO: fake restaurants, no real requests)'
    : config.observe
      ? ' (OBSERVE: records tables, never pushes or books)'
      : '';
  console.log(`[seated] dashboard on http://${config.host}:${info.port}${mode}`);
  console.log(
    `[seated] reads each restaurant every ${Math.max(60, config.pollSeconds / 2)}-${config.pollSeconds * 2.5}s (scarce ones most often), auto-book ${config.autoBookEnabled ? 'ENABLED' : 'off'}`,
  );
});

if (config.demo) {
  if (config.seedDemo) await seedDemo();
  // Demo mode checks only when you press "Check now", so tests stay deterministic. The demo calendar
  // never touches the network, so the demo map is filled once at start.
  await census();
} else {
  noteDowntime();
  scheduleNext(3000);
  scheduleCensus(90_000);
  if (config.myListsKey) {
    setTimeout(syncMyLists, 60_000);
    setInterval(syncMyLists, 15 * 60_000);
  }
}
