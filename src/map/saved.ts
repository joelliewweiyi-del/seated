// Your saved places: on your list (♥), been there (✓), and a tip your friends read. They live on this device
// (`seated.map.saved`, newest first) and, once you have a character, on the server too (save_place in
// supabase/schema.sql). `owner` says whose list this device holds; `queue` holds what the server has not taken yet.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ApiError, rpc, type SavedPlaceRow } from './api';
import type { MapRestaurant } from './data';
import { track } from './track';
import type { Problem } from './you';

export interface SavedStore {
  /** The places on your list, newest first. */
  ids: string[];
  /** ♥ on a card: puts a place on your list or takes it off. */
  toggleSaved(id: string): void;
  /** The whole list at once (Your list, mylist.tsx). */
  setIds(ids: string[]): void;
  beenOf(id: string): boolean;
  noteOf(id: string): string;
  toggleBeen(id: string): void;
  setNote(id: string, note: string): void;
  busy: boolean;
  problem: Problem | null;
}

export interface SavedOptions {
  /** The character's key and id; null without a character. */
  key: string | null;
  accountId: string | null;
  /** What the server holds for this character (get_me), or null until it is read. */
  serverSaved: SavedPlaceRow[] | null;
  restaurants: MapRestaurant[];
}

/** One place as save_place takes it. Neither saved nor been: the server forgets the place, its tip too. */
export interface PlaceMark {
  saved: boolean;
  been: boolean;
  note: string;
}

export interface StoredSaved {
  ids: string[];
  /** The character this list was synced with; null: never synced. */
  owner: string | null;
  meta: Record<string, { been: boolean; note: string }>;
  /** Changes the server has not taken yet, oldest first. */
  queue: Record<string, PlaceMark>;
}

export const SAVED_KEY = 'seated.map.saved';
/** seated.clean_tip refuses a longer tip. */
export const NOTE_MAX = 60;

/** A tip as seated.clean_tip stores it: no control characters, single spaces, at most 60 characters. */
export function cleanNote(note: string): string {
  const t = note.replace(/[\x00-\x08\x0e-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim();
  return [...t].slice(0, NOTE_MAX).join('').trim();
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** What this device remembered. A list from before the sync has only `ids`. */
export function parseSaved(raw: string | null): StoredSaved {
  let v: unknown = null;
  try {
    v = JSON.parse(raw ?? 'null');
  } catch {
    /* unreadable: an empty list */
  }
  const o = isRecord(v) ? v : {};
  return {
    ids: Array.isArray(o.ids) ? o.ids.filter((x): x is string => typeof x === 'string') : [],
    owner: typeof o.owner === 'string' ? o.owner : null,
    meta: isRecord(o.meta) ? (o.meta as StoredSaved['meta']) : {},
    queue: isRecord(o.queue) ? (o.queue as StoredSaved['queue']) : {},
  };
}

export function markOf(s: StoredSaved, id: string): PlaceMark {
  return { saved: s.ids.includes(id), been: !!s.meta[id]?.been, note: s.meta[id]?.note ?? '' };
}

const without = <T,>(o: Record<string, T>, id: string): Record<string, T> => Object.fromEntries(Object.entries(o).filter(([k]) => k !== id));
const same = (a: PlaceMark, b: PlaceMark) => a.saved === b.saved && a.been === b.been && a.note === b.note;

/** The place as it is now, on this device only. `ids` stays the same array unless the list itself changed. */
function place(s: StoredSaved, id: string, m: PlaceMark): StoredSaved {
  const on = s.ids.includes(id);
  const meta = without(s.meta, id);
  if (m.been || (m.saved && m.note)) meta[id] = { been: m.been, note: m.note };
  return { ...s, ids: m.saved === on ? s.ids : m.saved ? [id, ...s.ids] : s.ids.filter((x) => x !== id), meta };
}

/**
 * A change you made. A synced list also queues it for the server, signed out or offline too, so it is never lost to an
 * older answer. A list that was never synced queues nothing: the first sync sends all of it.
 */
export function change(s: StoredSaved, id: string, m: PlaceMark): StoredSaved {
  if (same(markOf(s, id), m)) return s;
  const next = place(s, id, m);
  return s.owner ? { ...next, queue: { ...without(s.queue, id), [id]: markOf(next, id) } } : next;
}

/** What get_me gave, as the list on this device; the array it already has when nothing on it changed. */
function fromServer(rows: SavedPlaceRow[], owner: string, before: string[]): StoredSaved {
  const ids = rows.filter((r) => r.saved).map((r) => r.id);
  const meta = Object.fromEntries(rows.filter((r) => r.been || r.note).map((r) => [r.id, { been: r.been, note: r.note }]));
  return { ids: keep(before, ids), owner, meta, queue: {} };
}
const keep = (before: string[], ids: string[]) => (ids.length === before.length && ids.every((id, i) => id === before[i]) ? before : ids);

/**
 * The character's places arrived. Never synced: this device's places join the server's. This character's list: the
 * server is right, except for the changes it has not taken yet. Another character's list: the server's replaces it.
 */
export function mergeServer(s: StoredSaved, accountId: string, rows: SavedPlaceRow[]): StoredSaved {
  const server = fromServer(rows, accountId, s.ids);
  if (s.owner && s.owner !== accountId) return server;
  if (s.owner) {
    let next = server;
    for (const [id, m] of Object.entries(s.queue)) next = place(next, id, m);
    return { ...next, ids: keep(s.ids, next.ids), queue: s.queue };
  }
  const queue: StoredSaved['queue'] = {};
  const meta = { ...server.meta };
  const mine = [...s.ids, ...Object.keys(s.meta).filter((id) => !s.ids.includes(id))];
  // Oldest first: the server dates each place as it comes in, so the newest stays on top there too.
  for (const id of mine.reverse()) {
    const here = markOf(s, id);
    const there = markOf(server, id);
    const both = { saved: here.saved || there.saved, been: here.been || there.been, note: there.note || here.note };
    if (both.been || both.note) meta[id] = { been: both.been, note: both.note };
    if (!same(both, there)) queue[id] = both;
  }
  return { ids: keep(s.ids, [...s.ids, ...server.ids.filter((id) => !s.ids.includes(id))]), owner: accountId, meta, queue };
}

const problemOf = (e: unknown): Problem =>
  e instanceof ApiError && e.refused
    ? { message: e.message, hint: e.hint }
    : { message: 'Not synced yet.', hint: 'Nothing to do: it is kept on this device and sent when you are back online or open Seated again.' };

export interface SavedSnapshot {
  state: StoredSaved;
  busy: boolean;
  problem: Problem | null;
}

/** The list, its storage and its sends, without React. One send at a time, so the server ends on your last tap. */
export function createSavedSync(storage: Pick<Storage, 'getItem' | 'setItem'> | null, call: typeof rpc = rpc) {
  const load = () => {
    try {
      return storage?.getItem(SAVED_KEY) ?? null;
    } catch {
      return null;
    }
  };
  let snap: SavedSnapshot = { state: parseSaved(load()), busy: false, problem: null };
  let key: string | null = null;
  let accountId: string | null = null;
  let merged: SavedPlaceRow[] | null = null;
  const listeners = new Set<() => void>();

  const set = (part: Partial<SavedSnapshot>) => {
    const stateChanged = !!part.state && part.state !== snap.state;
    snap = { ...snap, ...part };
    if (stateChanged)
      try {
        storage?.setItem(SAVED_KEY, JSON.stringify(snap.state));
      } catch {
        /* not remembered: the list still works until the page closes */
      }
    for (const l of listeners) l();
  };

  const canSend = () => !!key && !!accountId && snap.state.owner === accountId && Object.keys(snap.state.queue).length > 0;

  async function flush(): Promise<void> {
    if (snap.busy || !canSend()) return;
    set({ busy: true, problem: null });
    while (canSend()) {
      const owner = accountId;
      const [id, m] = Object.entries(snap.state.queue)[0]!;
      let failed: unknown = null;
      try {
        await call('save_place', { p_key: key, p_restaurant: id, p_saved: m.saved, p_been: m.been, p_note: m.note });
      } catch (e) {
        failed = e;
      }
      if (snap.state.owner !== owner) continue; // another character's list by now: this answer is not about it
      // A refusal does not get better by asking again; a newer change to the same place still goes out.
      const settled = !failed || (failed instanceof ApiError && failed.refused);
      if (settled && snap.state.queue[id] === m) set({ state: { ...snap.state, queue: without(snap.state.queue, id) } });
      if (failed) set({ problem: problemOf(failed) });
      if (!settled) break;
    }
    set({ busy: false });
  }

  /** A character that left this device may be deleted: then its list is nobody's, and the next character takes it over. */
  async function release(old: string): Promise<void> {
    const { owner } = snap.state;
    if (!owner) return;
    try {
      await call('get_me', { p_key: old });
    } catch (e) {
      if (e instanceof ApiError && e.refused && !key && snap.state.owner === owner) set({ state: { ...snap.state, owner: null, queue: {} } });
    }
  }

  const edit = (next: StoredSaved) => {
    if (next === snap.state) return;
    set({ state: next });
    void flush();
  };

  return {
    get: () => snap,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    flush,
    /** Who is signed in and what the server gave for them; call it whenever that changes. */
    async session(k: string | null, account: string | null, rows: SavedPlaceRow[] | null): Promise<void> {
      const left = key && !k ? key : null;
      key = k;
      accountId = account;
      if (left) return release(left);
      if (!key || !accountId) return;
      if (rows && rows !== merged) {
        merged = rows;
        set({ state: mergeServer(snap.state, accountId, rows) });
      }
      return flush();
    },
    toggleSaved(id: string) {
      const m = markOf(snap.state, id);
      edit(change(snap.state, id, { ...m, saved: !m.saved }));
    },
    toggleBeen(id: string) {
      const m = markOf(snap.state, id);
      edit(change(snap.state, id, { ...m, been: !m.been }));
      track('place_been', { id, been: !m.been });
    },
    setNote(id: string, raw: string) {
      const m = markOf(snap.state, id);
      const note = cleanNote(raw);
      if (note === m.note || (!m.saved && !m.been)) return;
      edit(change(snap.state, id, { ...m, note }));
      if (note) track('place_tip', { id });
    },
    setIds(ids: string[]) {
      let next = snap.state;
      for (const id of next.ids) if (!ids.includes(id)) next = change(next, id, { ...markOf(next, id), saved: false });
      for (const id of [...ids].reverse()) if (!next.ids.includes(id)) next = change(next, id, { ...markOf(next, id), saved: true });
      edit(keep(next.ids, ids) === next.ids ? next : { ...next, ids });
    },
  };
}

function device(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null; // storage is blocked
  }
}

/** The returned object is memoized: App's lens depends on `ids`, and the map redraws its signs when that changes. */
export function useSaved({ key, accountId, serverSaved }: SavedOptions): SavedStore {
  const [sync] = useState(() => createSavedSync(device()));
  const { state, busy, problem } = useSyncExternalStore(sync.subscribe, sync.get);
  useEffect(() => void sync.session(key, accountId, serverSaved), [sync, key, accountId, serverSaved]);
  useEffect(() => {
    const online = () => void sync.flush();
    addEventListener('online', online);
    return () => removeEventListener('online', online);
  }, [sync]);
  const { ids, meta } = state;
  return useMemo(
    () => ({
      ids,
      beenOf: (id) => !!meta[id]?.been,
      noteOf: (id) => meta[id]?.note ?? '',
      toggleSaved: sync.toggleSaved,
      toggleBeen: sync.toggleBeen,
      setNote: sync.setNote,
      setIds: sync.setIds,
      busy,
      problem,
    }),
    [ids, meta, busy, problem, sync],
  );
}
