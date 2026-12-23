// Friends (supabase/schema.sql, Track 4): who opened whose ?friend= link, what they saved, the day they are down to eat.
// What friends share stays in this page's memory, never in localStorage. Read when a character opens and when the page
// comes back into view, never on a timer.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, rpc, type Friend, type FriendPlace } from './api';
import { dayLabel } from './data';
import { track } from './track';
import type { Problem } from './you';

export interface AcceptOptions {
  /** The key of a character made a moment ago: this hook has not seen it yet. */
  key?: string;
  /** Told why it failed, where the person tapped; without it the reason goes to `problem`. */
  onProblem?: (p: Problem) => void;
}

export interface FriendsState {
  friends: Friend[];
  loading: boolean;
  problem: Problem | null;
  /** The one friend the map is seen through; null is all of them. */
  activeFriendId: string | null;
  setActiveFriendId(id: string | null): void;
  /** Your own link's code, once it is read. */
  friendCode: string | null;
  /** The day you are down to eat, or null. */
  myDown: string | null;
  setMyDown(day: string | null): Promise<void>;
  /** Copies your link; gives it, or null when it could not be made. Made but not copied: gives it, and `problem` says so. */
  copyInviteLink(date?: string): Promise<string | null>;
  /** A new code: the old link stops working. */
  rotateLink(): Promise<string | null>;
  acceptFriend(code: string, opts?: AcceptOptions): Promise<Friend | null>;
  removeFriend(id: string): Promise<boolean>;
  refresh(): Promise<void>;
  /** The friends who saved or ate at this restaurant. */
  friendsForPlace(id: string): Array<{ friend: Friend; place: FriendPlace }>;
  /** The restaurants of the friends lens, best first: of the active friend, or of all of them. */
  friendLensIds(): string[];
  /** The restaurants both you and this friend saved. */
  bothSaved(friendId: string): string[];
}

export interface FriendsOptions {
  /** The character's key and id; null without a character. */
  key: string | null;
  accountId: string | null;
  /** Your own day from the server (get_me): where `myDown` starts. */
  serverDown: string | null;
  /** The day on the map; '' until the data is in. */
  day: string;
  mySavedIds: string[];
}

export type FriendAtPlace = { friend: Friend; place: FriendPlace };

/** The friends with something to say about a restaurant: a tip first, then who saved it, then who has been. */
export function friendsAtPlace(friends: Friend[], id: string): FriendAtPlace[] {
  const rank = (p: FriendPlace) => (p.note ? 0 : p.saved ? 1 : 2);
  return friends
    .flatMap((friend) => {
      const place = friend.places.find((p) => p.id === id);
      return place ? [{ friend, place }] : [];
    })
    .sort((a, b) => rank(a.place) - rank(b.place));
}

/** The friends a card's line names: who saved it, or, when nobody did, who has been. */
export function namedFriends(rows: FriendAtPlace[]): FriendAtPlace[] {
  const savers = rows.filter((x) => x.place.saved);
  return savers.length ? savers : rows;
}

/** "Joel saved this", "Joel & Noam saved this", "Joel, Noam + 2 saved this"; without a saver, "Joel has been here". */
export function friendsLine(rows: FriendAtPlace[]): string {
  const named = namedFriends(rows);
  if (!named.length) return '';
  const names = named.map((x) => x.friend.name);
  const who = names.length === 1 ? names[0]! : names.length === 2 ? `${names[0]} & ${names[1]}` : `${names[0]}, ${names[1]} + ${names.length - 2}`;
  if (named[0]!.place.saved) return `${who} saved this`;
  return `${who} ${names.length === 1 ? 'has' : 'have'} been here`;
}

/** The friends lens, best first. All friends: what any of them saved or ate at, by savers, then your own ♥, then the
 *  newest save. One friend: what they saved, the places you saved too on top. */
export function rankFriendPlaces(friends: Friend[], activeFriendId: string | null, mySavedIds: string[]): string[] {
  const mine = new Set(mySavedIds);
  const places = new Map<string, { savers: number; savedAt: string }>();
  for (const f of activeFriendId ? friends.filter((x) => x.id === activeFriendId) : friends) {
    for (const p of f.places) {
      if (activeFriendId && !p.saved) continue;
      const had = places.get(p.id) ?? { savers: 0, savedAt: '' };
      const savedAt = (p.saved && p.savedAt) || '';
      places.set(p.id, { savers: had.savers + (p.saved ? 1 : 0), savedAt: savedAt > had.savedAt ? savedAt : had.savedAt });
    }
  }
  return [...places]
    .sort(([a, x], [b, y]) => y.savers - x.savers || Number(mine.has(b)) - Number(mine.has(a)) || (y.savedAt > x.savedAt ? 1 : y.savedAt < x.savedAt ? -1 : 0))
    .map(([id]) => id);
}

/** Send picks: the first open places of a ranked list, 2 to 5 of them (create_plan's limits); fewer than 2 gives none. */
export function pickOpenPlanIds(ranked: string[], isOpen: (id: string) => boolean): string[] {
  const open = ranked.filter(isOpen).slice(0, 5);
  return open.length >= 2 ? open : [];
}

/** "Down tonight", "Down Fri", or with its date from a week ahead; null without a day, or once it has passed. */
export function downLabel(day: string | null, now = new Date()): string | null {
  if (!day) return null;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(now);
  if (day < today) return null;
  if (day === today) return 'Down tonight';
  const ahead = (Date.parse(day) - Date.parse(today)) / 86_400_000;
  return `Down ${ahead < 7 ? dayLabel(day).slice(0, 3) : dayLabel(day)}`;
}

export function friendUrl(code: string, date?: string): string {
  return `${location.origin}${location.pathname}?friend=${code}${date ? `&date=${date}` : ''}`;
}

/** A link still on its way goes to the clipboard as a promise: Safari refuses a copy that starts after the tap is over. */
async function copyText(known: string | null, text: Promise<string>): Promise<boolean> {
  try {
    if (!known && typeof ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function') {
      const blob = text.then((t) => new Blob([t], { type: 'text/plain' }));
      blob.catch(() => {}); // the caller reports it
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      return true;
    }
  } catch {
    // The plain way below.
  }
  try {
    await navigator.clipboard.writeText(known ?? (await text));
    return true;
  } catch {
    return false;
  }
}

const problemOf = (e: unknown): Problem =>
  e instanceof ApiError ? { message: e.message, hint: e.hint } : { message: 'Something went wrong on this page.', hint: 'Reload the page and try again.' };
const NO_CHARACTER: Problem = { message: 'Friends need a character.', hint: 'Make yours under You, then try again.' };
const DEAD_LINK: Problem = { message: 'That friend link is no longer active.', hint: 'Ask your friend for a fresh link.' };
const NOT_COPIED: Problem = { message: 'Your browser did not copy the link.', hint: 'Select the link and copy it yourself.' };

const NOBODY: Friend[] = [];

/** Keep the returned object memoized: App's friends lens depends on it, and the map redraws its signs when that changes. */
export function useFriends({ key, serverDown, mySavedIds }: FriendsOptions): FriendsState {
  // Everything read with a key is stored with it, so another character (or none) never shows it, not for one frame.
  const [read, setRead] = useState<{ key: string; list: Friend[] } | null>(null);
  const [link, setLink] = useState<{ key: string; code: string } | null>(null);
  const [down, setDown] = useState<{ key: string; day: string | null } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [readProblem, setReadProblem] = useState<Problem | null>(null);
  const [actionProblem, setActionProblem] = useState<Problem | null>(null);

  const friends = key && read?.key === key ? read.list : NOBODY;
  const friendCode = key && link?.key === key ? link.code : null;
  const myDown = !key ? null : down?.key === key ? down.day : serverDown;
  const loading = !!key && read?.key !== key && !readProblem;
  const activeFriendId = active && friends.some((f) => f.id === active) ? active : null;
  const problem = actionProblem ?? readProblem;

  // The calls below outlive a render: they look here for the character of this moment.
  const now = useRef({ key, friends, myDown });
  now.current = { key, friends, myDown };

  const reads = useRef(0);
  const readFriends = useCallback(async (k: string) => {
    const n = ++reads.current;
    try {
      const list = await rpc<Friend[]>('get_friends', { p_key: k });
      if (n !== reads.current) return; // a newer read, or another character
      // The same answer keeps the same list, so coming back to the page redraws no signs.
      setRead((r) => (r?.key === k && JSON.stringify(r.list) === JSON.stringify(list) ? r : { key: k, list }));
      setReadProblem(null);
    } catch (e) {
      if (n === reads.current) setReadProblem(problemOf(e));
    }
  }, []);
  const refresh = useCallback(async () => {
    if (now.current.key) await readFriends(now.current.key);
  }, [readFriends]);

  useEffect(() => {
    setReadProblem(null);
    setActionProblem(null);
    if (!key) {
      reads.current++; // an answer still on its way is for nobody
      setRead(null);
      setLink(null);
      setDown(null);
      setActive(null);
      return;
    }
    void readFriends(key);
    const onShow = () => {
      if (document.visibilityState === 'visible') void readFriends(key);
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [key, readFriends]);

  const downTaps = useRef(0);
  const setMyDown = useCallback(async (day: string | null) => {
    const { key: k, myDown: before } = now.current;
    if (!k) return setActionProblem(NO_CHARACTER);
    const n = ++downTaps.current;
    setActionProblem(null);
    setDown({ key: k, day });
    try {
      const r = await rpc<{ down: string | null }>('set_down', { p_key: k, p_day: day });
      if (n === downTaps.current && now.current.key === k) {
        setDown({ key: k, day: r.down });
        // The dock shows `problem` beside your day: an older trouble, a failed read of friends too, is not about this tap.
        setActionProblem(null);
        setReadProblem(null);
      }
      track('down_toggled', { on: !!day });
    } catch (e) {
      if (n !== downTaps.current || now.current.key !== k) return;
      setDown({ key: k, day: before });
      setActionProblem(problemOf(e));
    }
  }, []);

  const readLink = useCallback(async (k: string, rotate: boolean) => {
    const { code } = await rpc<{ code: string }>('friend_link', { p_key: k, p_rotate: rotate });
    if (now.current.key === k) setLink({ key: k, code });
    return code;
  }, []);

  const copyInviteLink = useCallback(
    async (date?: string) => {
      const k = now.current.key;
      if (!k) {
        setActionProblem(NO_CHARACTER);
        return null;
      }
      setActionProblem(null);
      const known = friendCode ? friendUrl(friendCode, date) : null;
      const url = known ? Promise.resolve(known) : readLink(k, false).then((code) => friendUrl(code, date));
      try {
        if (await copyText(known, url)) track('friend_link_copied');
        else {
          await url; // no link at all is the problem to tell
          setActionProblem(NOT_COPIED);
        }
        return await url;
      } catch (e) {
        setActionProblem(problemOf(e));
        return null;
      }
    },
    [friendCode, readLink],
  );

  const rotateLink = useCallback(async () => {
    const k = now.current.key;
    if (!k) {
      setActionProblem(NO_CHARACTER);
      return null;
    }
    setActionProblem(null);
    try {
      return friendUrl(await readLink(k, true));
    } catch (e) {
      setActionProblem(problemOf(e));
      return null;
    }
  }, [readLink]);

  const acceptFriend = useCallback(
    async (code: string, opts: AcceptOptions = {}) => {
      const say = opts.onProblem ?? setActionProblem;
      const k = opts.key ?? now.current.key;
      if (!k) {
        say(NO_CHARACTER);
        return null;
      }
      setActionProblem(null);
      try {
        const { friend } = await rpc<{ friend: Friend | null }>('add_friend', { p_key: k, p_code: code });
        if (!friend) {
          say(DEAD_LINK);
          return null;
        }
        setRead((r) => ({ key: k, list: [friend, ...(r?.key === k ? r.list.filter((f) => f.id !== friend.id) : [])] }));
        track('friend_added');
        void readFriends(k); // the read on opening may have started before the two became friends
        return friend;
      } catch (e) {
        say(problemOf(e));
        return null;
      }
    },
    [readFriends],
  );

  const removeFriend = useCallback(
    async (id: string) => {
      const { key: k, friends: before } = now.current;
      if (!k) {
        setActionProblem(NO_CHARACTER);
        return false;
      }
      setActionProblem(null);
      setRead({ key: k, list: before.filter((f) => f.id !== id) });
      setActive((a) => (a === id ? null : a));
      try {
        const { code } = await rpc<{ code: string; removed: boolean }>('remove_friend', { p_key: k, p_friend: id });
        if (now.current.key === k) setLink({ key: k, code });
        track('friend_removed');
        return true;
      } catch (e) {
        if (now.current.key === k) {
          setActionProblem(problemOf(e));
          setRead({ key: k, list: before });
        }
        return false;
      } finally {
        // A read that started before the removal may have brought the friend back.
        if (now.current.key === k) void readFriends(k);
      }
    },
    [readFriends],
  );

  const lensIds = useMemo(() => rankFriendPlaces(friends, activeFriendId, mySavedIds), [friends, activeFriendId, mySavedIds]);

  return useMemo(
    () => ({
      friends,
      loading,
      problem,
      activeFriendId,
      setActiveFriendId: setActive,
      friendCode,
      myDown,
      setMyDown,
      copyInviteLink,
      rotateLink,
      acceptFriend,
      removeFriend,
      refresh,
      friendsForPlace: (id: string) => friendsAtPlace(friends, id),
      friendLensIds: () => lensIds,
      bothSaved: (friendId: string) => {
        const mine = new Set(mySavedIds);
        return (friends.find((f) => f.id === friendId)?.places ?? []).filter((p) => p.saved && mine.has(p.id)).map((p) => p.id);
      },
    }),
    [friends, loading, problem, activeFriendId, friendCode, myDown, setMyDown, copyInviteLink, rotateLink, acceptFriend, removeFriend, refresh, lensIds, mySavedIds],
  );
}
