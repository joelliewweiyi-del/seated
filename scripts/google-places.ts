// Google Places (New) text search for scripts/map-places.ts. A hit counts only when it is the restaurant itself: open,
// in Amsterdam, and with the same website or the same name words ("Restaurant Flore" is Flore; "Kamer 401 Hotel" is not
// Kamer). Anything else returns null, so the caller falls back to PDOK or OpenStreetMap and never puts a restaurant on an
// unrelated business. The key is never logged.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const URL_SEARCH = 'https://places.googleapis.com/v1/places:searchText';
const CENTRE = { latitude: 52.3676, longitude: 4.9041 };
const RADIUS_M = 15_000;
const FIELDS = 'places.displayName,places.formattedAddress,places.location,places.websiteUri,places.businessStatus';
/** Words that say what a place is, not which one. */
const GENERIC = /\b(restaurant|amsterdam|cafe|bar|brasserie|bistro|eetcafe|the|de|het)\b/g;

export interface GooglePlace {
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude: number; longitude: number };
  websiteUri?: string;
  businessStatus?: string;
}

/** GOOGLE_MAPS_API_KEY, else 1Password (with --google). Read once, never printed. */
export async function googleKey(): Promise<string | null> {
  if (process.env.GOOGLE_MAPS_API_KEY) return process.env.GOOGLE_MAPS_API_KEY;
  try {
    const { stdout } = await promisify(execFile)('op', ['read', 'op://bara-dev/google-maps-bara-demo/credential']);
    return stdout.trim() || null;
  } catch {
    console.log('?  Google: no key (set GOOGLE_MAPS_API_KEY or check 1Password bara-dev/google-maps-bara-demo); using PDOK and OpenStreetMap');
    return null;
  }
}

function metres(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const r = Math.PI / 180;
  const x = (b.longitude - a.longitude) * r * Math.cos(((a.latitude + b.latitude) / 2) * r);
  return 6371000 * Math.hypot(x, (b.latitude - a.latitude) * r);
}

const host = (u: string | null | undefined) => {
  try {
    return u ? new URL(u).hostname.replace(/^www\./, '').toLowerCase() : null;
  } catch {
    return null;
  }
};
/** The words of a name that tell it apart, without accents: "Restaurant Café Flore" -> ["flore"]. */
const words = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(GENERIC, ' ').split(' ').filter(Boolean);
const same = (a: string[], b: string[]) => a.length > 0 && [...a].sort().join(' ') === [...b].sort().join(' ');

/** The first place with this restaurant's name, else the first with its website, or null. Name first: one website
 *  can serve several restaurants (okura.nl has Yamazato, Serre and KIRI). */
export function pickPlace(r: { name: string; website?: string | null }, places: GooglePlace[]): GooglePlace | null {
  const site = host(r.website);
  const name = words(r.name);
  const open = places.filter(
    (p) =>
      !!p.location &&
      p.businessStatus !== 'CLOSED_PERMANENTLY' &&
      /\bAmsterdam\b/.test(p.formattedAddress ?? '') &&
      metres(CENTRE, p.location) <= RADIUS_M,
  );
  return open.find((p) => same(name, words(p.displayName?.text ?? ''))) ?? (site ? open.find((p) => host(p.websiteUri) === site) : undefined) ?? null;
}

/** Searches "<name>, Amsterdam" near the centre. Null on no match or any error; 'quota' when Google refuses more. */
export async function googlePlace(r: { name: string; website?: string | null }, key: string): Promise<{ lat: number; lng: number; label: string } | null | 'quota'> {
  const res = await fetch(URL_SEARCH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELDS },
    body: JSON.stringify({
      textQuery: `${r.name}, Amsterdam`,
      regionCode: 'NL',
      pageSize: 5,
      locationBias: { circle: { center: CENTRE, radius: RADIUS_M } },
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (res?.status === 429) return 'quota';
  if (!res?.ok) {
    console.log(`?  Google: ${r.name}: HTTP ${res?.status ?? 'no answer'}; falling back`);
    return null;
  }
  const body = (await res.json().catch(() => null)) as { places?: GooglePlace[] } | null;
  const hit = pickPlace(r, body?.places ?? []);
  if (!hit?.location) return null;
  return { lat: hit.location.latitude, lng: hit.location.longitude, label: hit.formattedAddress ?? '' };
}
