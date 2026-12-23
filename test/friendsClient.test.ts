// The friends lens and the card's friends line (src/map/friends.ts). The order is the feature: with one friend chosen,
// the places you both saved come first, so the two of you see where to eat without scrolling.
import { describe, expect, it } from 'vitest';
import type { Friend, FriendPlace } from '../src/map/api';
import { downLabel, friendsAtPlace, friendsLine, namedFriends, pickOpenPlanIds, rankFriendPlaces } from '../src/map/friends';

/** A place saved on a December day; `day` null is a place they only ate at. */
const at = (id: string, day: number | null, more: Partial<FriendPlace> = {}): FriendPlace => ({
  id,
  saved: day !== null,
  been: day === null,
  note: '',
  savedAt: day === null ? null : `2026-12-${String(day).padStart(2, '0')}T12:00:00+00:00`,
  ...more,
});
const friend = (name: string, ...places: FriendPlace[]): Friend => ({ id: name.toLowerCase(), name, avatar: {}, down: null, places });

describe('rankFriendPlaces, all friends', () => {
  it('puts the place most friends saved first, whatever its date, and lists a shared place once', () => {
    const friends = [friend('Joel', at('new', 20), at('shared', 1)), friend('Noam', at('shared', 2))];
    expect(rankFriendPlaces(friends, null, [])).toEqual(['shared', 'new']);
  });

  it('breaks a tie by your own ♥, then by the newest save', () => {
    const friends = [friend('Joel', at('newest', 20), at('older', 10), at('mine', 1))];
    expect(rankFriendPlaces(friends, null, ['mine'])).toEqual(['mine', 'newest', 'older']);
    expect(rankFriendPlaces(friends, null, [])).toEqual(['newest', 'older', 'mine']);
  });

  it('a ♥ of yours never lifts a place over one more friends saved', () => {
    const friends = [friend('Joel', at('two', 1), at('mine', 20)), friend('Noam', at('two', 1))];
    expect(rankFriendPlaces(friends, null, ['mine'])).toEqual(['two', 'mine']);
  });

  it('a shared place counts its newest save', () => {
    const friends = [friend('Joel', at('a', 5), at('b', 6)), friend('Noam', at('a', 7), at('b', 1))];
    expect(rankFriendPlaces(friends, null, [])).toEqual(['a', 'b']);
  });

  it('keeps a place friends only ate at, after every saved one', () => {
    const friends = [friend('Joel', at('ate', null), at('saved', 1)), friend('Noam', at('ate', null))];
    expect(rankFriendPlaces(friends, null, ['ate'])).toEqual(['saved', 'ate']);
  });

  it('is empty without friends, and never adds places only you saved', () => {
    expect(rankFriendPlaces([], null, ['mine'])).toEqual([]);
    expect(rankFriendPlaces([friend('Joel')], null, ['mine'])).toEqual([]);
  });
});

describe('rankFriendPlaces, you and one friend', () => {
  const friends = [friend('Joel', at('newest', 20), at('both-old', 1), at('both-new', 3), at('ate', null)), friend('Noam', at('noam', 21), at('newest', 21))];

  it('puts what you both saved on top, then the rest of theirs, newest first', () => {
    expect(rankFriendPlaces(friends, 'joel', ['both-old', 'both-new', 'only-mine'])).toEqual(['both-new', 'both-old', 'newest']);
  });

  it('leaves out other friends, and a place they only ate at', () => {
    const ids = rankFriendPlaces(friends, 'joel', []);
    expect(ids).not.toContain('noam');
    expect(ids).not.toContain('ate');
  });

  it('is empty for someone who is no friend', () => {
    expect(rankFriendPlaces(friends, 'gone', ['newest'])).toEqual([]);
  });
});

describe('friendsAtPlace', () => {
  it('gives a tip first, then who saved it, then who has been; others not at all', () => {
    const friends = [
      friend('Been', at('x', null)),
      friend('Saved', at('x', 2)),
      friend('Elsewhere', at('y', 3)),
      friend('Tip', at('x', null, { note: 'Order the crab toast' })),
    ];
    expect(friendsAtPlace(friends, 'x').map((r) => r.friend.name)).toEqual(['Tip', 'Saved', 'Been']);
    expect(friendsAtPlace(friends, 'nowhere')).toEqual([]);
  });
});

describe('friendsLine', () => {
  const line = (...friends: Friend[]) => friendsLine(friendsAtPlace(friends, 'x'));

  it('names two friends and counts the rest', () => {
    const [a, b, c, d] = ['Joel', 'Noam', 'Sam', 'Kim'].map((n) => friend(n, at('x', 1))) as [Friend, Friend, Friend, Friend];
    expect(line(a)).toBe('Joel saved this');
    expect(line(a, b)).toBe('Joel & Noam saved this');
    expect(line(a, b, c)).toBe('Joel, Noam + 1 saved this');
    expect(line(a, b, c, d)).toBe('Joel, Noam + 2 saved this');
    expect(line()).toBe('');
  });

  it('says who has been when nobody saved it', () => {
    const [a, b] = ['Joel', 'Noam'].map((n) => friend(n, at('x', null))) as [Friend, Friend];
    expect(line(a)).toBe('Joel has been here');
    expect(line(a, b)).toBe('Joel & Noam have been here');
  });

  it('never says a friend saved a place they only ate at, even when their tip comes first', () => {
    const rows = friendsAtPlace([friend('Joel', at('x', null, { note: 'Sit at the bar' })), friend('Noam', at('x', 1))], 'x');
    expect(rows[0]!.friend.name).toBe('Joel');
    expect(friendsLine(rows)).toBe('Noam saved this');
    expect(namedFriends(rows).map((r) => r.friend.name)).toEqual(['Noam']); // the heads next to the line
  });
});

describe('pickOpenPlanIds', () => {
  const open = (...ids: string[]) => (id: string) => ids.includes(id);

  it('takes the first open places in the lens order: the ones you both saved lead', () => {
    const ranked = rankFriendPlaces([friend('Joel', at('theirs', 20), at('both', 1), at('both-full', 2))], 'joel', ['both', 'both-full']);
    expect(pickOpenPlanIds(ranked, open('theirs', 'both'))).toEqual(['both', 'theirs']);
  });

  it('stops at 5, the most a plan takes', () => {
    expect(pickOpenPlanIds(['a', 'b', 'c', 'd', 'e', 'f'], () => true)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('gives none under 2: one place is nothing to vote on', () => {
    expect(pickOpenPlanIds(['a', 'b'], open('a'))).toEqual([]);
    expect(pickOpenPlanIds([], () => true)).toEqual([]);
  });
});

describe('downLabel', () => {
  // 23:30 on Wednesday 23 December in Amsterdam (22:30 UTC).
  const now = new Date('2026-12-23T22:30:00Z');

  it('names the weekday within a week, and the date from a week ahead, when a weekday could be either', () => {
    expect(downLabel('2026-12-23', now)).toBe('Down tonight');
    expect(downLabel('2026-12-25', now)).toBe('Down Fri');
    expect(downLabel('2026-12-29', now)).toBe('Down Tue');
    expect(downLabel('2026-12-30', now)).toBe('Down Wed 30 Dec');
  });

  it('goes by the Amsterdam day, and drops a day that has passed on a page left open', () => {
    expect(downLabel('2026-12-23', new Date('2026-12-23T23:30:00Z'))).toBeNull();
    expect(downLabel('2026-12-24', new Date('2026-12-23T23:30:00Z'))).toBe('Down tonight');
    expect(downLabel(null, now)).toBeNull();
  });
});
