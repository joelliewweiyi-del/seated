// Your saved places: on your list (♥), been there, and a tip your friends read. Now it keeps the list on this device
// only, as before (`seated.map.saved`, newest first). Track B fills in the sync with the character (save_place in
// supabase/schema.sql) behind this same shape, so App.tsx does not change for it.
import { useCallback, useMemo } from 'react';
import type { SavedPlaceRow } from './api';
import type { MapRestaurant } from './data';
import { useRemembered } from './marks';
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

/** Keep the returned object memoized: App's lens depends on `ids`, and the map redraws its signs when that changes. */
export function useSaved(_opts: SavedOptions): SavedStore {
  const [saved, setSaved] = useRemembered<{ ids: string[] }>('seated.map.saved', { ids: [] });
  const { ids } = saved;
  const toggleSaved = useCallback((id: string) => setSaved((o) => ({ ids: o.ids.includes(id) ? o.ids.filter((x) => x !== id) : [id, ...o.ids] })), [setSaved]);
  const setIds = useCallback((next: string[]) => setSaved({ ids: next }), [setSaved]);
  // Track B: been and tips. Until then nothing is marked, and the controls that would set them render nothing.
  return useMemo(
    () => ({ ids, toggleSaved, setIds, beenOf: () => false, noteOf: () => '', toggleBeen: () => {}, setNote: () => {}, busy: false, problem: null }),
    [ids, toggleSaved, setIds],
  );
}
