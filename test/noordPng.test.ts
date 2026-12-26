// readPNG was rewritten for speed: every PNG row filter must still decode to the same bytes. The images in
// test/mapSezSync.test.ts use values 0 to 2 only, so sums above 255 (average, Paeth, wrap-around) are checked here.
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readPNG } from '../src/map/noord-png';

function chunk(type: string, body: Buffer): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  return Buffer.concat([size, Buffer.from(type), body, Buffer.alloc(4)]); // readPNG does not read the checksum
}

/** The PNG specification's predictors, on the unfiltered bytes. */
function predict(filter: number, a: number, b: number, c: number): number {
  if (filter === 1) return a;
  if (filter === 2) return b;
  if (filter === 3) return Math.floor((a + b) / 2);
  if (filter === 4) {
    const p = a + b - c;
    const nearest = Math.min(Math.abs(p - a), Math.abs(p - b), Math.abs(p - c));
    if (Math.abs(p - a) === nearest) return a;
    return Math.abs(p - b) === nearest ? b : c;
  }
  return 0;
}

function encode(w: number, h: number, depth: 4 | 8, bytes: Uint8Array, filterOf: (y: number) => number): Buffer {
  const stride = Math.ceil((w * depth) / 8);
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = filterOf(y);
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x ? bytes[i - 1]! : 0;
      const b = y ? bytes[i - stride]! : 0;
      const c = x && y ? bytes[i - stride - 1]! : 0;
      raw[y * (stride + 1) + 1 + x] = (bytes[i]! - predict(filterOf(y), a, b, c) + 512) % 256;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = depth;
  ihdr[9] = 3;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('PLTE', Buffer.alloc(3 * 2 ** depth)),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The same bytes on every run, over the whole range 0 to 255. */
function noise(length: number, seed: number): Uint8Array {
  let s = seed;
  return Uint8Array.from({ length }, () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s >>> 24;
  });
}

const W = 37; // odd: the last byte of a 4-bit row holds one pixel
const H = 29;

describe.each([4, 8] as const)('readPNG at %i bits', (depth) => {
  const stride = Math.ceil((W * depth) / 8);
  const cases: Array<[string, (y: number) => number]> = [
    ...[0, 1, 2, 3, 4].map((f): [string, (y: number) => number] => [`filter ${f}`, () => f]),
    ['a different filter on each row', (y) => (y * 3 + 4) % 5],
  ];

  it.each(cases)('gives back every pixel with %s', (_name, filterOf) => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const bytes = noise(stride * H, seed);
      const pixels = Uint8Array.from({ length: W * H }, (_, i) => {
        const x = i % W;
        const y = Math.floor(i / W);
        if (depth === 8) return bytes[y * stride + x]!;
        const packed = bytes[y * stride + (x >> 1)]!;
        return x % 2 ? packed & 15 : packed >> 4;
      });
      const decoded = readPNG(encode(W, H, depth, bytes, filterOf));
      expect([decoded.w, decoded.h]).toEqual([W, H]);
      expect(decoded.pixels).toEqual(pixels);
    }
  });

  it.each([5, 255])('refuses filter %i, also when only the last row has it', (bad) => {
    const png = encode(W, H, depth, noise(stride * H, 7), (y) => (y === H - 1 ? bad : 0));
    expect(() => readPNG(png)).toThrow('Invalid PNG filter');
  });
});
