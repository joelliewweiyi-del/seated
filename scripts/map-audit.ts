// Audits the public map: is every restaurant a dinner place with the right weekdays, a calendar that answers, and the
// booking system its own site uses today? (Joel, 22 Dec 2026: four restaurants had left Zenchef unseen.)
//   npm run map:audit -- [--data <path or url>] [--no-websites]
// Reads data.json (the Blob store the radar fills, never seated.food itself) and each restaurant's homepage once.
// No request goes to a booking system, and Esra's site is never read (hard rule 2). Exit code 1 when there is an error.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOptOut, type MapData, type MapRestaurant } from '../src/server/mapData.js';
import { findFormitableUid } from '../src/server/platforms/formitable.js';
import { findGuestplanKey } from '../src/server/platforms/guestplan.js';
import { findSevenroomsSlug } from '../src/server/platforms/sevenrooms.js';
import { findTebiUid } from '../src/server/platforms/tebi.js';
import { findZenchefId } from '../src/server/platforms/zenchef.js';
import { addDays } from '../src/server/time.js';

const DATA_URL = 'https://frbsdcwab8vdcurw.public.blob.vercel-storage.com/map/data.json';
const HOURS_URL = new URL('../data/map-hours.json', import.meta.url);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const DINNER_FROM = '17:00';
const SITES_AT_ONCE = 5;
const SITE_TIMEOUT_MS = 10_000;
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

/** Embeds that do not take the restaurant's table bookings, checked by hand on 22 and 23 Dec 2026. */
const NOT_BOOKING: Record<string, string[]> = {
  'vin-fou': ['tebi'], // walk-in: Tebi only sells its gift cards
  'kims-so-korean-food': ['formitable'], // the WordPress theme loads the Formitable script, with no restaurant id
  'bon-burger': ['zenchef'], // walk-in: site still calls ZenchefSDK.open({ restaurant: 381294 }), which returns HTTP 400 Invalid restaurantId
  'vis-aan-de-schelde': ['formitable'], // books on Guestplan: a dead Formitable script (18baffa6, 404) is still on the page
};

export interface Issue {
  severity: 'error' | 'warn';
  id: string;
  kind: 'daytime_only' | 'hours_mismatch' | 'all_unknown' | 'optout_leak' | 'platform_drift' | 'site_unread';
  /** What is wrong and what to do about it. */
  detail: string;
}

export interface Embed {
  platform: string;
  uid?: string;
}

type AuditRestaurant = Pick<MapRestaurant, 'id' | 'name' | 'platform' | 'readable' | 'd' | 't'>;
export interface AuditData {
  start: string;
  restaurants: AuditRestaurant[];
}

const isEsra = (r: { id: string; name: string }) => /^esra/i.test(r.id) || /^esra/i.test(r.name);

/** Times are zero-padded HH:MM, so they compare as text. */
export function hasDinnerSlot(times: string[]): boolean {
  return times.some((t) => t >= DINNER_FROM);
}

/** The booking systems Seated can read whose widget or booking link is in a page's HTML. */
export function detectEmbeddedPlatforms(html: string): Embed[] {
  // Page builders keep embeds in JSON or attributes: \/ for /, \" or &quot; for ", &amp; for &.
  const h = html.replace(/\\\//g, '/').replace(/\\"|&quot;/g, '"').replace(/&amp;/g, '&');
  const out: Embed[] = [];
  const add = (platform: string, uid: string | null | undefined, embedded = false) => {
    if (uid) out.push({ platform, uid });
    else if (embedded) out.push({ platform });
  };
  const uuid = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';

  add('tebi', findTebiUid(h), /live\.tebi\.co\/ecom\/(?:widget-manager\.js|reservations\/)/i.test(h));
  add(
    'frank',
    h.match(new RegExp(`widget\\.workspace\\.meetfrank\\.app/${uuid}`, 'i'))?.[1] ??
      (/meetfrank|frank-app/i.test(h) ? h.match(new RegExp(`data-restaurant-id=["']${uuid}["']`, 'i'))?.[1] : null),
    /widget-embed\.workspace\.meetfrank\.app/i.test(h),
  );
  add('zenchef', findZenchefId(h), /zc-widget-config|(?:bookings|sdk)\.zenchef\.com/i.test(h));
  if (/formitable/i.test(h))
    add('formitable', findFormitableUid(h) ?? h.match(/ft-restaurant=["']([0-9a-f]{8})["']/i)?.[1], /(?:cdn|widget)\.formitable\.com/i.test(h));
  if (/sevenrooms\.com/i.test(h)) add('sevenrooms', findSevenroomsSlug(h));
  add('tablecheck', h.match(/tablecheck\.com\/(?:[a-z-]+\/)?shops\/([a-z0-9_-]+)/i)?.[1] ?? h.match(/tablecheck\.com\/[a-z]{2}\/([a-z0-9_-]+)\/reserve/i)?.[1]);
  add('guestplan', findGuestplanKey(h), /guestplan\.com|_gstpln/i.test(h));
  return out;
}

/** Checks a data.json snapshot against the opening days and the opt-out list. No request is made. */
export function auditSnapshot(data: AuditData, hours: Record<string, { open: string[] }>, optOutIds: Iterable<string>): Issue[] {
  const optOut = new Set(optOutIds);
  const issues: Issue[] = [];
  for (const r of data.restaurants) {
    if (optOut.has(r.id) || isEsra(r))
      issues.push({ severity: 'error', id: r.id, kind: 'optout_leak', detail: 'is on the map but must not be: deploy and restart the radar with the current data/map-optout.json.' });

    const times = Object.values(r.t).flat().sort();
    if (times.length && !hasDinnerSlot(times))
      issues.push({
        severity: 'error',
        id: r.id,
        kind: 'daytime_only',
        detail: `${times.length} free times, all from ${times[0]} to ${times.at(-1)}: check its site for dinner, and add it to data/map-optout.json if there is none.`,
      });

    if (r.readable && /^\?+$/.test(r.d))
      issues.push({ severity: 'error', id: r.id, kind: 'all_unknown', detail: `no day could be read on ${r.platform}: check whether it moved to another booking system.` });

    // A warning: one open day can be a holiday or a monthly lunch. Listing its weekday makes the days without a
    // table on that weekday read "full" (dayCodes in mapData.ts), so the share of open days is in the message.
    const open = hours[r.id]?.open;
    if (open?.length) {
      const seen = new Map<string, { free: string[]; days: number }>();
      [...r.d].forEach((code, i) => {
        if (code === '?' || code === 'l') return;
        const date = addDays(data.start, i);
        const day = WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
        if (open.includes(day)) return;
        const s = seen.get(day) ?? { free: [], days: 0 };
        s.days++;
        if (code === 'o') s.free.push(date);
        seen.set(day, s);
      });
      for (const [day, { free, days }] of seen)
        if (free.length)
          issues.push({
            severity: 'warn',
            id: r.id,
            kind: 'hours_mismatch',
            detail: `free tables on ${free.length} of ${days} ${day} (first ${free[0]}), not an opening day in data/map-hours.json: add ${day} if it opens every week.`,
          });
    }
  }
  return issues;
}

/** Compares the booking system on the map with the ones the restaurant's own site embeds. */
export function platformDrift(r: Pick<MapRestaurant, 'id' | 'platform'>, found: Embed[]): Issue | null {
  const current = r.platform.toLowerCase();
  const others = found.filter((e) => e.platform !== current && !NOT_BOOKING[r.id]?.includes(e.platform));
  if (!others.length) return null;
  const list = others.map((e) => (e.uid ? `${e.platform} (${e.uid})` : e.platform)).join(', ');
  // Both on the page: a move under way or a leftover script. Only the new one: it moved.
  return found.some((e) => e.platform === current)
    ? { severity: 'warn', id: r.id, kind: 'platform_drift', detail: `its site embeds ${list} next to ${current}: check which one its Reserve button opens.` }
    : { severity: 'error', id: r.id, kind: 'platform_drift', detail: `its site embeds ${list}, the map reads ${current}: move it in data/restaurants.json.` };
}

/** Reads each restaurant's homepage once, never Esra's. */
export async function auditWebsites(restaurants: Array<Pick<MapRestaurant, 'id' | 'name' | 'platform' | 'site'>>): Promise<{ issues: Issue[]; read: number; noWidget: string[] }> {
  const issues: Issue[] = [];
  const noWidget: string[] = [];
  let read = 0;
  const queue = restaurants.filter((r) => r.site && !isEsra(r));
  const worker = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      try {
        const res = await fetch(r.site!, { headers: { 'User-Agent': UA, Accept: 'text/html' }, signal: AbortSignal.timeout(SITE_TIMEOUT_MS) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const found = detectEmbeddedPlatforms(await res.text());
        read++;
        if (!found.length) noWidget.push(r.id);
        const drift = platformDrift(r, found);
        if (drift) issues.push(drift);
      } catch (e) {
        const why = e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e);
        issues.push({ severity: 'warn', id: r.id, kind: 'site_unread', detail: `${r.site} could not be read (${why}): open it in a browser to check its Reserve button.` });
      }
    }
  };
  await Promise.all(Array.from({ length: SITES_AT_ONCE }, worker));
  return { issues, read, noWidget: noWidget.sort() };
}

async function loadData(src: string): Promise<MapData> {
  let data: MapData;
  if (/^https?:/.test(src)) {
    const res = await fetch(src, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`${src} answered HTTP ${res.status}. Try again in a minute, or audit a local export: npm run map:export, then --data dist/map/data.json`);
    data = (await res.json()) as MapData;
  } else data = JSON.parse(readFileSync(src, 'utf8')) as MapData;
  if (!data.restaurants?.length) throw new Error(`${src} has no restaurants. Use a data.json written by the radar or by npm run map:export.`);
  return data;
}

async function main(args: string[]): Promise<void> {
  let src = DATA_URL;
  let websites = true;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--no-websites') websites = false;
    else if (args[i] === '--data' && args[i + 1]) src = args[++i]!;
    else throw new Error(`Cannot use "${args[i]}". Use --data <path or url> and --no-websites.`);
  }
  const data = await loadData(src);
  const hours = (JSON.parse(readFileSync(HOURS_URL, 'utf8')) as { restaurants: Record<string, { open: string[] }> }).restaurants;
  const issues = auditSnapshot(data, hours, loadOptOut());
  console.log(`Map audit: ${data.restaurants.length} restaurants, data of ${data.generatedAt}`);
  if (websites) {
    const sites = await auditWebsites(data.restaurants);
    issues.push(...sites.issues);
    console.log(`Websites: ${sites.read} read. No booking widget in the HTML of ${sites.noWidget.length}, so not checked for a move: ${sites.noWidget.join(', ') || 'none'}`);
  } else console.log('Websites: skipped (--no-websites), so a move to another booking system is not checked.');

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warn');
  for (const i of [...errors, ...warnings]) console.log(`${i.severity.toUpperCase().padEnd(5)} ${i.kind.padEnd(14)} ${i.id}: ${i.detail}`);
  console.log(`${errors.length} errors, ${warnings.length} warnings.`);
  if (errors.length) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(`Map audit did not run: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
