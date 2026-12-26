import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { writePNG } from '../src/map/noord-png';
import type { SezManifest } from '../src/map/world';

/**
 * sezlab's images are not in the repo (his art), so a build from a fresh checkout has only his manifest, and the tests
 * of ?art=sez would look at a map without a city. For each image the build lacks this writes a stand-in: one flat
 * brown, drawn exactly where the manifest's mask says his art is. A build that has his images keeps them.
 */
export default function standInForSezArt(): void {
  if (!existsSync('dist/map/index.html')) throw new Error('No built map in dist/map. Fix: run `npm run build`, or `npm run test:e2e`, which builds first.');
  const sez = JSON.parse(readFileSync('src/map/public/sez/manifest.json', 'utf8')) as SezManifest;
  const dir = `dist/map/sez/${sez.version}`;
  mkdirSync(dir, { recursive: true });
  const { mw, mh, cell } = sez.mask;
  const bits = Buffer.from(sez.mask.bits, 'base64');
  const art = (mx: number, my: number) => (mx < mw && my < mh ? (bits[(my * mw + mx) >> 3]! >> ((my * mw + mx) & 7)) & 1 : 0);
  const [half, quarter, overview] = sez.levels as [SezManifest['hi'], SezManifest['hi'], SezManifest['hi']];
  const encoded = new Map<string, Buffer>(); // most chunks are all art, so they are the same image
  for (const [prefix, level] of [['h', sez.hi], ['0', half], ['1', quarter], ['2', overview]] as const) {
    const px = (cell * level.w) / sez.hi.w; // image pixels a mask cell
    const [w, h] = prefix === '2' ? [level.w, level.h] : [level.cs, level.cs];
    const cols = w / px, rows = h / px;
    for (const [cx, cy] of prefix === '2' ? [[0, 0] as const] : level.chunks) {
      const file = `${dir}/${prefix === '2' ? '2' : `${prefix}_${cx}_${cy}`}.png`;
      if (existsSync(file)) continue;
      const cells = Uint8Array.from({ length: cols * rows }, (_, i) => art(cx * cols + (i % cols), cy * rows + Math.floor(i / cols)));
      const key = `${w}:${cols}:${cells.join('')}`;
      if (!encoded.has(key)) {
        const pixels = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels[y * w + x] = cells[Math.floor(y / px) * cols + Math.floor(x / px)]!;
        encoded.set(key, writePNG(w, h, pixels, ['#000000', '#8a6f5c']));
      }
      writeFileSync(file, encoded.get(key)!);
    }
  }
}
