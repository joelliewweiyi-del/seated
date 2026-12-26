// The city overview is checked against the manifest's coverage mask before the fog edge is built from it. On 17 Nov
// 2026 a copy cut off at row 642 (of 1472) put fog over the canal belt, and the year-long cache kept it.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { readPNG } from '../src/map/noord-png';
import { missingArt } from '../src/map/render';
import type { SezManifest } from '../src/map/world';

const sez = JSON.parse(readFileSync('src/map/public/sez/manifest.json', 'utf8')) as SezManifest;
const mask = { mw: sez.mask.mw, mh: sez.mask.mh, bits: Uint8Array.from(Buffer.from(sez.mask.bits, 'base64')) };
const png = sez.levels[2]!;
const k = sez.mask.cell / (sez.hi.w / png.w);

// His overview image is not in the repo (his art), so a fresh checkout has only the manifest. This is the sparsest
// overview the sync could have made this mask from: a cell counts as art when more than half of it is drawn, so 33 of
// 64 pixels in a cell with art and 32 in one without, the last pixels of the cell first. test/mapSezSync.test.ts
// checks that the sync does make its mask by that rule.
const sparsest = new Uint8Array(png.w * png.h);
for (let y = 0; y < png.h; y++) for (let x = 0; x < png.w; x++) {
  const cell = Math.floor(y / k) * mask.mw + Math.floor(x / k);
  const art = (mask.bits[cell >> 3]! >> (cell & 7)) & 1;
  if ((y % k) * k + (x % k) >= (k * k) / 2 - art) sparsest[y * png.w + x] = 1;
}

// The real image too, where scripts/map-sez-sync.ts has put it.
const images: Array<[string, Uint8Array]> = [['the sparsest whole image', sparsest]];
const file = `src/map/public/sez/${sez.version}/2.png`;
if (existsSync(file)) {
  const real = readPNG(readFileSync(file));
  images.push(['his image', Uint8Array.from(real.pixels, (p) => +(real.alpha[p]! > 0))]); // palette alpha per pixel, as the browser reads it
}

describe.each(images)('the city overview check on %s', (_name, alpha) => {
  it('finds nothing missing in the whole image', () => {
    expect(missingArt(alpha, png.w, png.h, mask, k)).toBeLessThan(0.01);
  });
  it('finds the art missing in a copy cut off at row 642, as on 17 Nov 2026', () => {
    const cut = alpha.slice();
    cut.fill(0, 642 * png.w);
    expect(missingArt(cut, png.w, png.h, mask, k)).toBeGreaterThan(0.3);
  });
  it('finds even a small cut: the last tenth of the rows', () => {
    const cut = alpha.slice();
    cut.fill(0, Math.floor(png.h * 0.9) * png.w);
    expect(missingArt(cut, png.w, png.h, mask, k)).toBeGreaterThan(0.01);
  });
});
