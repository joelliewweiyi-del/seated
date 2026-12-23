// The friends dock (Dock.tsx): which day a pill names, and which friend comes first.
import { describe, expect, it } from 'vitest';
import type { Friend } from '../src/map/api';
import { shortDayLabel, sortDownFriends } from '../src/map/Dock';

const TODAY = '2026-12-23'; // a Wednesday

describe('shortDayLabel', () => {
  it('today is tonight', () => {
    expect(shortDayLabel(TODAY, TODAY)).toBe('tonight');
  });

  it('tomorrow is tmrw, across a month and a year too', () => {
    expect(shortDayLabel('2026-12-24', TODAY)).toBe('tmrw');
    expect(shortDayLabel('2027-01-01', '2026-12-31')).toBe('tmrw');
  });

  it('two to six days away is the weekday alone', () => {
    expect(shortDayLabel('2026-12-25', TODAY)).toBe('Fri');
    expect(shortDayLabel('2026-12-27', TODAY)).toBe('Sun');
    expect(shortDayLabel('2026-12-29', TODAY)).toBe('Tue');
  });

  it('from a week away the date is there: next Wednesday must not read as today', () => {
    expect(shortDayLabel('2026-12-30', TODAY)).toBe('Wed 30 Dec');
    expect(shortDayLabel('2027-01-02', TODAY)).toBe('Sat 2 Jan');
  });

  it('a day gone by keeps its date, never a weekday that reads as the coming one', () => {
    expect(shortDayLabel('2026-12-22', TODAY)).toBe('Tue 22 Dec');
  });

  it('counts calendar days over the clock change', () => {
    expect(shortDayLabel('2027-03-29', '2027-03-28')).toBe('tmrw'); // the clock goes forward on the 28th
    expect(shortDayLabel('2027-04-03', '2027-03-28')).toBe('Sat');
  });
});

describe('sortDownFriends', () => {
  const friend = (name: string, down: string | null): Friend => ({ id: name.toLowerCase(), name, avatar: {}, down, places: [] });
  const names = (list: Friend[]) => list.map((f) => f.name);

  it('leaves out friends who are not down', () => {
    expect(names(sortDownFriends([friend('Ana', null), friend('Bo', '2026-12-25')], '2026-12-25'))).toEqual(['Bo']);
    expect(sortDownFriends([friend('Ana', null)], TODAY)).toEqual([]);
  });

  it("puts the map's day first, then the soonest, then the name", () => {
    const list = [
      friend('Zoe', '2026-12-26'),
      friend('Noor', '2026-12-24'),
      friend('Mila', '2026-12-26'),
      friend('Finn', '2026-12-23'),
      friend('Daan', '2026-12-24'),
    ];
    expect(names(sortDownFriends(list, '2026-12-26'))).toEqual(['Mila', 'Zoe', 'Finn', 'Daan', 'Noor']);
  });

  it('is by day alone when nobody is down on the map day, and leaves the given list as it was', () => {
    const list = [friend('Zoe', '2026-12-26'), friend('Finn', '2026-12-23')];
    expect(names(sortDownFriends(list, '2026-12-31'))).toEqual(['Finn', 'Zoe']);
    expect(names(list)).toEqual(['Zoe', 'Finn']);
  });
});
