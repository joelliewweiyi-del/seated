// The stand-in images for a fresh checkout (e2e/global-setup.ts): the names the map asks for, drawn exactly where the
// manifest's mask says, only in the build, and never over an image that is already there.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import standInForSezArt from '../e2e/global-setup';
import { readPNG } from '../src/map/noord-png';
import { missingArt } from '../src/map/render';
import { World, type SezManifest } from '../src/map/world';

const disk = vi.hoisted(() => new Map<string, Buffer>());

vi.mock('node:fs', () => ({
  existsSync: (path: string) => disk.has(path),
  mkdirSync: vi.fn(),
  readFileSync: (path: string, encoding?: string) => {
    const value = disk.get(path);
    if (!value) throw new Error(`Missing fixture: ${path}`);
    return encoding ? value.toString('utf8') : value;
  },
  writeFileSync: (path: string, value: string | Buffer) => {
    disk.set(path, Buffer.from(value));
  },
}));

const MANIFEST = 'src/map/public/sez/manifest.json';
const INDEX = 'dist/map/index.html';
// 4 x 2 cells, row by row: 1 0 1 1 and 0 1 0 1. The first cell is the lowest bit.
const bits = Uint8Array.of(0b10101101);
const mask = { mw: 4, mh: 2, cell: 64, bits: Buffer.from(bits).toString('base64') };
const sez: SezManifest = {
  source: '', credit: '', version: 'v-test',
  X0: 0, Y0: 0, X1: 1, Y1: 1, VZ: 0.866, x: 0, y: 0, w: 256, h: 128,
  hi: { w: 256, h: 128, cs: 64, chunks: [[0, 0], [2, 0], [3, 0], [1, 1], [3, 1]] },
  levels: [
    { w: 128, h: 64, cs: 64, chunks: [[0, 0], [1, 0]] },
    { w: 64, h: 32, cs: 64, chunks: [[0, 0]] },
    { w: 32, h: 16, cs: 32, chunks: [[0, 0]] },
  ],
  mask,
};
const world = new World(sez, 'dist/map/sez/');
const art = (mx: number, my: number) => (mx < mask.mw && my < mask.mh ? (bits[0]! >> (my * mask.mw + mx)) & 1 : 0);
const LEVELS = ['hi', 0, 1, 2] as const;
const listed = (L: (typeof LEVELS)[number]) => (L === 'hi' ? sez.hi : sez.levels[L]!);
const files = () => LEVELS.flatMap((L) => listed(L).chunks.map(([x, y]) => world.level(L).url(x, y)));

beforeEach(() => {
  disk.clear();
  disk.set(INDEX, Buffer.from('<html>'));
  disk.set(MANIFEST, Buffer.from(JSON.stringify(sez)));
});

describe('stand-ins for the city art', () => {
  it('writes exactly the images the map asks for, and only in the build', () => {
    standInForSezArt();
    expect([...disk.keys()].sort()).toEqual([INDEX, MANIFEST, ...files()].sort());
  });

  it.each(LEVELS)('draws level %s where the mask says, and nowhere else', (L) => {
    standInForSezArt();
    const level = listed(L);
    const cell = mask.cell * world.level(L).k;
    for (const [cx, cy] of level.chunks) {
      const file = world.level(L).url(cx, cy);
      const png = readPNG(disk.get(file)!);
      expect([png.w, png.h], file).toEqual(L === 2 ? [level.w, level.h] : [level.cs, level.cs]);
      const drawn = Array.from(png.pixels, (p) => +(png.alpha[p]! > 0));
      const expected = Array.from({ length: png.w * png.h }, (_, i) =>
        art(Math.floor((cx * level.cs + (i % png.w)) / cell), Math.floor((cy * level.cs + Math.floor(i / png.w)) / cell)));
      expect(drawn, file).toEqual(expected);
    }
  });

  it("passes the map's own check for a whole overview", () => {
    standInForSezArt();
    const png = readPNG(disk.get(world.level(2).url(0, 0))!);
    const drawn = Uint8Array.from(png.pixels, (p) => +(png.alpha[p]! > 0));
    expect(missingArt(drawn, png.w, png.h, { mw: mask.mw, mh: mask.mh, bits }, 8)).toBe(0);
  });

  it('keeps every image the build already has', () => {
    const his = Buffer.from('his image');
    const kept = [world.level(2).url(0, 0), world.level('hi').url(2, 0)];
    for (const file of kept) disk.set(file, his);
    standInForSezArt();
    for (const file of kept) expect(disk.get(file), file).toEqual(his);
    expect(disk.get(world.level('hi').url(0, 0))).toBeDefined();
  });

  it('stops with the fix when nothing is built, and writes nothing', () => {
    disk.delete(INDEX);
    expect(() => standInForSezArt()).toThrow(/npm run build/);
    expect([...disk.keys()]).toEqual([MANIFEST]);
  });
});
