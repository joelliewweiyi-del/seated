// Each map restaurant's Instagram and one photo, read once from its own homepage (Joel, 24 Nov 2026: "add the link to
// the Instagram and photos"). The Instagram handle is the link the site itself shows; the photo is the site's own share
// image (og:image, what a link preview shows), linked from their site, never copied. Instagram is never read: Meta
// forbids scraping. Writes data/map-social.json: { id: { ig, photo, from } }; an entry with "fixed": true (set by hand)
// is never changed, and "photo": null with "fixed" keeps a logo off the card. A site with no share image gives its
// schema.org Restaurant image, else its largest content <img> (v1.2.0): judge every new one by eye, and set a logo, a
// map or a text banner to "photo": null with "fixed": true.
//   npx tsx scripts/map-social.ts           only restaurants without an entry
//   npx tsx scripts/map-social.ts --photos  also entries without a photo that are not fixed
//   npx tsx scripts/map-social.ts --all     read every site again (one request a second)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { loadCuratedRestaurants } from '../src/server/restaurants.js';

const OUT = 'data/map-social.json';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const all = process.argv.includes('--all');
const photos = process.argv.includes('--photos');
/** Paths on instagram.com that are not an account. */
const NOT_HANDLE = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'tv', 'about', 'legal', 'developer', 'sharer', 'share']);

export interface Social { ig: string | null; photo: string | null; from: string | null; fixed?: boolean }

export function readSocial(html: string, base: string): Omit<Social, 'fixed'> {
  const handles = [...html.matchAll(/instagram\.com\/([A-Za-z0-9._]{2,30})\/?["'?#\s<]/g)]
    .map((m) => m[1]!.replace(/\.$/, ''))
    .filter((h) => !NOT_HANDLE.has(h.toLowerCase()));
  // The handle the page links most often (a footer and a header beat one embedded post).
  const count = new Map<string, number>();
  for (const h of handles) count.set(h.toLowerCase(), (count.get(h.toLowerCase()) ?? 0) + 1);
  const ig = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const meta = (prop: string) =>
    html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']+)["']`, 'i'))?.[1] ??
    html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${prop}["']`, 'i'))?.[1];
  const raw = meta('og:image') ?? meta('og:image:url') ?? meta('twitter:image');
  const photo = (raw && absolute(raw, base)) ?? photoCandidates(html, base)[0] ?? null;
  return { ig, photo, from: base };
}

/** An https URL made absolute, or null: an http image would be blocked on the https map. */
function absolute(raw: string, base: string): string | null {
  try {
    const u = new URL(raw.trim().replace(/&amp;/g, '&'), base).href;
    return /^https:/.test(u) ? u : null;
  } catch {
    return null;
  }
}

const EATERY = /^(Restaurant|FoodEstablishment|CafeOrCoffeeShop|BarOrPub|Winery|Bakery|LocalBusiness)$/;
/** Not a photo of the place: logos, icons, badges, tracking pixels, other sites' buttons. */
const NOT_PHOTO = /logo|icon|favicon|sprite|badge|pixel|spacer|avatar|placeholder|loader|tripadvisor|michelin|instagram|facebook|google|whatsapp|payment|flag|arrow|\.svg|\.gif/i;
/** Below this many pixels wide an image is a thumbnail or a button. */
const MIN_W = 400;

/** The schema.org Restaurant image, then content <img>s, largest first: candidates when a site has no share image. */
export function photoCandidates(html: string, base: string): string[] {
  const found: string[] = [];
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let json: unknown;
    try {
      json = JSON.parse(m[1]!);
    } catch {
      continue;
    }
    const walk = (o: unknown): void => {
      if (Array.isArray(o)) return o.forEach(walk);
      if (!o || typeof o !== 'object') return;
      const x = o as Record<string, unknown>;
      const types = ([] as unknown[]).concat(x['@type'] ?? []).map(String);
      if (types.some((t) => EATERY.test(t))) {
        for (const img of ([] as unknown[]).concat(x.image ?? [])) {
          const url = typeof img === 'string' ? img : (img as { url?: unknown })?.url;
          if (typeof url === 'string' && !NOT_PHOTO.test(url)) found.push(url);
        }
      }
      if (x['@graph']) walk(x['@graph']);
    };
    walk(json);
  }
  const imgs: Array<{ url: string; w: number; at: number }> = [];
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const attr = (name: string) => tag.match(new RegExp(`\\s${name}=["']([^"']*)["']`, 'i'))?.[1];
    if (/logo|icon/i.test(attr('alt') ?? '') || /logo|icon/i.test(attr('class') ?? '')) continue;
    // The largest of a srcset, else the plain source; lazy loaders keep it in data-*.
    const set = (attr('srcset') ?? attr('data-srcset') ?? '')
      .split(',')
      .map((c) => c.trim().split(/\s+/))
      .filter((c) => c[0] && /^\d+w$/.test(c[1] ?? ''))
      .sort((a, b) => parseInt(b[1]!) - parseInt(a[1]!));
    const src = set[0]?.[0] ?? attr('data-src') ?? attr('src');
    if (!src || src.startsWith('data:') || NOT_PHOTO.test(src)) continue;
    const wide = [set[0]?.[1], attr('width'), src.match(/[/,]w_(\d+)/)?.[1], src.match(/[?&]w(?:idth)?=(\d+)/)?.[1]]
      .map((v) => parseInt(v ?? '', 10))
      .filter((v) => v > 0);
    const w = wide.length ? Math.max(...wide) : 0;
    const h = parseInt(attr('height') ?? '', 10);
    if ((wide.length && w < MIN_W) || (h > 0 && h < MIN_W / 2)) continue;
    imgs.push({ url: src, w, at: imgs.length });
  }
  // A known size beats an unknown one; then the wider, then the earlier on the page.
  imgs.sort((a, b) => b.w - a.w || a.at - b.at);
  const out: string[] = [];
  for (const raw of [...found, ...imgs.map((i) => i.url)]) {
    const u = absolute(raw, base);
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
}

/** The URL answers 200 with an image. */
async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'image/*' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    await res.body?.cancel();
    return res.status === 200 && /^image\//.test(res.headers.get('content-type') ?? '');
  } catch {
    return false;
  }
}

async function main() {
  const out: Record<string, Social> = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
  const places = JSON.parse(readFileSync('data/map-places.json', 'utf8')) as Record<string, unknown>;
  const optOut = new Set((JSON.parse(readFileSync('data/map-optout.json', 'utf8')) as Array<{ id: string }>).map((o) => o.id));
  const list = loadCuratedRestaurants().filter((r) => places[r.id] && !optOut.has(r.id) && r.website);
  let read = 0;
  for (const r of list) {
    if (out[r.id]?.fixed || (out[r.id] && !all && !(photos && !out[r.id]!.photo))) continue;
    try {
      const res = await fetch(r.website!, { headers: { 'User-Agent': UA, Accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      const found = readSocial(html, res.url);
      // A photo the card links must answer: try it, then the next candidates (one request a second).
      const tries = [...new Set([found.photo, ...photoCandidates(html, res.url)].filter((u): u is string => !!u))].slice(0, 3);
      found.photo = null;
      for (const url of tries) {
        await sleep(1000);
        if (await answers(url)) {
          found.photo = url;
          break;
        }
      }
      // --photos fills only the photo of an entry; its Instagram stays as read before.
      out[r.id] = photos && !all && out[r.id] ? { ...out[r.id]!, photo: found.photo } : found;
      console.log(`${r.id}: ${out[r.id]!.ig ?? '-'} ${out[r.id]!.photo ? 'photo' : '-'}`);
    } catch (err) {
      console.log(`${r.id}: could not read ${r.website} (${err instanceof Error ? err.message : err}); left out, run again later`);
    }
    read++;
    writeFileSync(OUT, JSON.stringify(Object.fromEntries(Object.entries(out).sort()), null, 2) + '\n');
    await sleep(1000);
  }
  console.log(`${read} sites read, ${Object.values(out).filter((s) => s.ig).length} with Instagram, ${Object.values(out).filter((s) => s.photo).length} with a photo`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
