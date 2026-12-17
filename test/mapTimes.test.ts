import { describe, expect, it } from 'vitest';
import { formatTimeLabel, formatTimeParam, freeTimes, parseTimeWindow, timeSpan, windowFit } from '../src/map/data';

describe('free times on the map', () => {
  const r = { t: { '2026-11-05': ['17:00', '17:15', '20:30'], '2026-11-06': ['17:00'] } };
  // 17:10 in Amsterdam is 16:10 UTC in November.
  const now = new Date('2026-11-05T16:10:00Z');

  it("hides today's times that have gone by, in Amsterdam time", () => {
    expect(freeTimes(r, '2026-11-05', now)).toEqual(['17:15', '20:30']);
  });

  it('keeps every time on a later day', () => {
    expect(freeTimes(r, '2026-11-06', now)).toEqual(['17:00']);
  });

  it('a sign shows first to last free time, never a count that reads as times booked', () => {
    expect(timeSpan(['20:30', '17:15', '19:00'])).toBe('17:15–20:30');
    expect(timeSpan(['17:00'])).toBe('17:00');
    expect(timeSpan([])).toBe('free');
  });
});

describe('a time window (Canberk, Dec 2026: "put a time window and you get what is available")', () => {
  it('reads ?time=HHMM-HHMM and refuses anything else, a backwards window included', () => {
    expect(parseTimeWindow('1900-2100')).toEqual({ from: '19:00', to: '21:00' });
    expect(parseTimeWindow('1930-1930')).toEqual({ from: '19:30', to: '19:30' });
    for (const bad of [null, '', '2100-1900', '1900', '19:00-21:00', '2400-2430', '1960-2000', '1900-2100x', ' 1900-2100'])
      expect(parseTimeWindow(bad)).toBeNull();
  });

  it('writes the link and the label', () => {
    const w = { from: '19:00', to: '21:30' };
    expect(formatTimeParam(w)).toBe('1900-2130');
    expect(formatTimeLabel(w)).toBe('19:00–21:30');
    expect(parseTimeWindow(formatTimeParam(w))).toEqual(w);
  });

  const day = '2026-11-06';
  const now = new Date('2026-11-05T16:10:00Z'); // 17:10 on the 5th in Amsterdam
  const dinner = { from: '19:00', to: '21:00' };

  it('matches a time inside the window, both ends included, and keeps every time', () => {
    const r = { t: { [day]: ['18:00', '19:00', '20:30', '21:00', '21:30'] } };
    expect(windowFit(r, 'open', day, dinner, now)).toEqual({ kind: 'match', times: ['18:00', '19:00', '20:30', '21:00', '21:30'], inWindow: ['19:00', '20:30', '21:00'] });
  });

  it('is "other" when the times were read and none falls inside', () => {
    expect(windowFit({ t: { [day]: ['17:30', '21:30'] } }, 'open', day, dinner, now)).toEqual({ kind: 'other', times: ['17:30', '21:30'], inWindow: [] });
  });

  it('is "other", not "unread", when today was read but every time has gone by', () => {
    const r = { t: { '2026-11-05': ['12:00', '17:00'] } };
    expect(windowFit(r, 'open', '2026-11-05', dinner, now)).toEqual({ kind: 'other', times: [], inWindow: [] });
  });

  it('is "unread" when the day is free but its times were never read', () => {
    expect(windowFit({ t: {} }, 'open', day, dinner, now)).toEqual({ kind: 'unread', times: [], inWindow: [] });
  });

  it('without a window every free day matches with all its times, read or not', () => {
    expect(windowFit({ t: { [day]: ['17:30'] } }, 'open', day, null, now)).toEqual({ kind: 'match', times: ['17:30'], inWindow: ['17:30'] });
    expect(windowFit({ t: {} }, 'open', day, null, now)).toEqual({ kind: 'match', times: [], inWindow: [] });
  });

  it('a day without a free table never fits, window or not', () => {
    const r = { t: { [day]: ['19:30'] } };
    for (const s of ['full', 'none', 'closed', 'later', 'unknown'] as const) {
      expect(windowFit(r, s, day, dinner, now)).toEqual({ kind: 'none', times: [], inWindow: [] });
      expect(windowFit(r, s, day, null, now).kind).toBe('none');
    }
  });
});
