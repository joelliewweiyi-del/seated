import { expect, it } from 'vitest';
import { DIM_BOARD, DIM_INK, INK, OPEN_BOARD, OTHER_BOARD, OTHER_INK } from '../src/map/render';
import { STATUS_COLOUR, type Status } from '../src/map/data';

// Signs come in three tiers: free tables (warm board, green stripe), not free (quieter board, softer ink), outside the
// lens (dimmed). Each must stay readable: WCAG 2.1 AA, 4.5:1 for text this size.
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

it('the text on every sign board reads at 4.5:1 or more', () => {
  expect(contrast(INK, OPEN_BOARD)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(OTHER_INK, OTHER_BOARD)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(DIM_INK, DIM_BOARD)).toBeGreaterThanOrEqual(4.5);
});

it('the three boards differ, so a free table can be told from the rest', () => {
  expect(new Set([OPEN_BOARD, OTHER_BOARD, DIM_BOARD].map((c) => c.toLowerCase())).size).toBe(3);
  expect(OPEN_BOARD.toLowerCase()).not.toBe('#ffcf4a'); // the selected outline
});

// Badge text is INK on the status colour; "none" is hollow, so its text sits on cream. Three status colours are under
// 4.5:1 today (measured 16 Dec 2026: full 4.13, closed 4.35, later 4.12). STATUS_COLOUR is the colour key, so changing
// it is a design call: this list pins the gap. A colour that drops under 4.5, or one fixed, fails here.
const BELOW_AA: Status[] = ['full', 'closed', 'later'];
it('badge text on every status colour reads at 4.5:1, except the known three', () => {
  const ground = (s: Status) => (s === 'none' ? '#fffaf0' : STATUS_COLOUR[s]);
  const below = (Object.keys(STATUS_COLOUR) as Status[]).filter((s) => contrast(INK, ground(s)) < 4.5);
  expect(below.sort()).toEqual([...BELOW_AA].sort());
  for (const s of BELOW_AA) expect(contrast(INK, STATUS_COLOUR[s])).toBeGreaterThanOrEqual(4.1);
});
