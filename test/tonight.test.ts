// Track 4 of v1.2.0: the Tonight preset, the homepage photo fallback of map-social.ts, and the readiness counts of
// map-stats.ts. No network: the HTML is written here.
import { describe, expect, it } from 'vitest';
import { TONIGHT, tonightDay, tonightFilters } from '../src/map/tonight';
import { photoCandidates, readSocial } from '../scripts/map-social.js';
import { formatReadiness, readiness } from '../scripts/map-stats.js';

describe('Tonight', () => {
  it('is today, Free only and Near me, and leaves the other filters as they were', () => {
    expect(TONIGHT).toBe('Tonight');
    expect(tonightDay({ start: '2026-12-22' })).toBe('2026-12-22');
    const before = { open: false, near: false, stars: true, bib: false };
    expect(tonightFilters(before)).toEqual({ open: true, near: true, stars: true, bib: false });
    expect(before.open).toBe(false); // a new object: React sees the change
  });
});

describe('photoCandidates', () => {
  const base = 'https://kitchen.nl/';

  it('takes the schema.org Restaurant image first, in a @graph or an ImageObject, never its logo', () => {
    const html = `<script type="application/ld+json">{"@graph":[{"@type":"WebSite","image":"/site.jpg"},
      {"@type":["Restaurant"],"logo":"/logo.png","image":[{"@type":"ImageObject","url":"/room.jpg"},"https://cdn.k.nl/plate.jpg"]}]}</script>
      <img src="/hero.jpg" width="1600">`;
    expect(photoCandidates(html, base)).toEqual(['https://kitchen.nl/room.jpg', 'https://cdn.k.nl/plate.jpg', 'https://kitchen.nl/hero.jpg']);
  });

  it('skips broken JSON-LD and a business image that is a logo', () => {
    const html = `<script type="application/ld+json">{not json</script>
      <script type="application/ld+json">{"@type":"Restaurant","image":"/brand-logo.png"}</script>`;
    expect(photoCandidates(html, base)).toEqual([]);
  });

  it('orders content images widest first and drops logos, icons, svg, base64, badges, pixels and http', () => {
    const html = `
      <img src="/logo.png" width="900">
      <img class="site-icon" src="/a.jpg" width="900">
      <img alt="Logo Kitchen" src="/b.jpg" width="900">
      <img src="/mark.svg">
      <img src="data:image/png;base64,AAAA">
      <img src="https://www.tripadvisor.com/badge.jpg" width="800">
      <img src="/track.jpg" width="1" height="1">
      <img src="/thumb.jpg" width="120">
      <img src="http://kitchen.nl/old.jpg" width="1200">
      <img src="/unknown.jpg">
      <img data-src="/lazy.jpg" width="800">
      <img src="/small.jpg" srcset="/s.jpg 400w, /big.jpg 2000w">
      <img src="https://static.wixstatic.com/media/x.jpg/v1/fill/w_1200,h_800/x.jpg">`;
    expect(photoCandidates(html, base)).toEqual([
      'https://kitchen.nl/big.jpg',
      'https://static.wixstatic.com/media/x.jpg/v1/fill/w_1200,h_800/x.jpg',
      'https://kitchen.nl/lazy.jpg',
      'https://kitchen.nl/unknown.jpg',
    ]);
  });

  it('readSocial keeps the share image when there is one, and falls back to the candidates only without it', () => {
    const img = `<img src="/room.jpg" width="1200">`;
    expect(readSocial(`<meta property="og:image" content="/share.jpg">${img}`, base).photo).toBe('https://kitchen.nl/share.jpg');
    expect(readSocial(img, base).photo).toBe('https://kitchen.nl/room.jpg');
    expect(readSocial('<img src="/logo.jpg" width="1200">', base).photo).toBeNull();
  });
});

describe('readiness', () => {
  it('counts the live restaurants only, readable ones per system, and an empty value as missing', () => {
    const s = readiness({
      live: [
        { id: 'a', platform: 'tebi', readable: true },
        { id: 'b', platform: 'tebi', readable: true },
        { id: 'c', platform: 'zenchef', readable: true },
        { id: 'd', platform: 'other', readable: false },
      ],
      social: { a: { ig: 'a', photo: 'https://a/p.jpg' }, b: { ig: null, photo: null }, gone: { ig: 'x', photo: 'https://x' } },
      phones: { a: { phone: '+31' }, c: { phone: null } },
      extras: { a: { price: { low: 30, high: 50 }, vibe: ['cosy'] }, b: { price: null, vibe: [] }, gone: { price: 1, vibe: ['x'] } },
      hours: { a: { open: ['Mo'] }, b: { open: [] } },
    });
    expect(s).toEqual({ live: 4, readable: 3, byPlatform: [['tebi', 2], ['zenchef', 1]], photos: 1, ig: 1, phones: 1, prices: 1, vibes: 1, hours: 1 });
    expect(formatReadiness(s)).toContain('Readable   3   tebi 2, zenchef 1');
    expect(formatReadiness(s)).toContain('Photos       1 / 4');
  });
});
