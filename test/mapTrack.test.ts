import { afterEach, expect, it, vi } from 'vitest';
import { track, type TrackEvent } from '../src/map/track';

// The map counts its funnel in Vercel Web Analytics: no query text, at most 2 properties (Vercel Pro), never an error.
afterEach(() => vi.unstubAllGlobals());

function withVa() {
  const va = vi.fn();
  vi.stubGlobal('window', { va });
  return va;
}

it('sends each of the 8 funnel events by name', () => {
  const va = withVa();
  const names: TrackEvent[] = ['land', 'welcome_skip', 'welcome_done', 'search', 'card_open', 'book_tap', 'call_tap', 'time_set'];
  for (const n of names) track(n);
  expect(va.mock.calls.map((c) => c[1].name)).toEqual(names);
  expect(va.mock.calls.every((c) => c[0] === 'event')).toBe(true);
});

it('keeps at most 2 properties, skips empty ones, and cuts long text to 80 characters', () => {
  const va = withVa();
  track('card_open', { a: null, b: '', status: 'open', c: undefined, platform: 'x'.repeat(200), third: 3 });
  expect(va).toHaveBeenCalledWith('event', { name: 'card_open', data: { status: 'open', platform: 'x'.repeat(80) } });
  track('search', { mode: 'ai', hits: 0, open: false });
  expect(va).toHaveBeenLastCalledWith('event', { name: 'search', data: { mode: 'ai', hits: 0 } });
});

it('sends no data object when nothing is left', () => {
  const va = withVa();
  track('welcome_skip', { step: '', x: null, y: undefined });
  track('land', {});
  expect(va.mock.calls).toEqual([
    ['event', { name: 'welcome_skip' }],
    ['event', { name: 'land' }],
  ]);
});

it('does nothing without window or window.va', () => {
  expect(() => track('land')).not.toThrow(); // node: no window
  vi.stubGlobal('window', {});
  expect(() => track('land', { lens: 'all' })).not.toThrow();
});

it('never throws when window.va does', () => {
  vi.stubGlobal('window', {
    va: () => {
      throw new Error('blocked');
    },
  });
  expect(() => track('book_tap', { status: 'open' })).not.toThrow();
});
