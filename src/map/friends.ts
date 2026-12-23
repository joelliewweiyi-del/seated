// Friends: characters who opened each other's friend link (?friend=<code>), the places they saved and the day they are
// down to eat (get_friends, add_friend, set_down in supabase/schema.sql). Track C fills this in behind this same shape,
// so App.tsx does not change for it. For now: no friends, no network calls.
import { useMemo } from 'react';
import type { Friend, FriendPlace } from './api';
import type { Problem } from './you';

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
  /** Copies your link; gives it, or null when it could not be made. */
  copyInviteLink(date?: string): Promise<string | null>;
  /** A new code: the old link stops working. */
  rotateLink(): Promise<string | null>;
  acceptFriend(code: string): Promise<Friend | null>;
  removeFriend(id: string): Promise<boolean>;
  refresh(): Promise<void>;
  /** The friends who saved or ate at this restaurant. */
  friendsForPlace(id: string): Array<{ friend: Friend; place: FriendPlace }>;
  /** The restaurants of the friends lens, best first: of the active friend, or of all of them. */
  friendLensIds(): string[];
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

/** Keep the returned object memoized: App's friends lens depends on it, and the map redraws its signs when that changes. */
export function useFriends({ serverDown }: FriendsOptions): FriendsState {
  return useMemo(
    () => ({
      friends: [],
      loading: false,
      problem: null,
      activeFriendId: null,
      setActiveFriendId: () => {},
      friendCode: null,
      myDown: serverDown,
      setMyDown: async () => {},
      copyInviteLink: async () => null,
      rotateLink: async () => null,
      acceptFriend: async () => null,
      removeFriend: async () => false,
      refresh: async () => {},
      friendsForPlace: () => [],
      friendLensIds: () => [],
    }),
    [serverDown],
  );
}
