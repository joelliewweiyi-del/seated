// Where friends (friends.ts) show: the invite, the card, the friends lens and You. App.tsx mounts every slot already;
// Track C fills them in. For now they render nothing.
import type { Friend } from './api';
import type { MapRestaurant, Status } from './data';
import type { FriendsState } from './friends';
import type { You } from './you';
import './friends.css';

/** Opened by a friend link (?friend=<code>). App closes it on Escape too. */
export function FriendInviteModal(_p: { code: string | null; you: You; onAccept: (code: string) => Promise<Friend | null>; onClose: () => void }) {
  return null;
}

/** On the whole card, under the area line. */
export function FriendCardSummary(_p: { restaurantId: string; friends: FriendsState; onOpenFriend?: (friendId: string) => void }) {
  return null;
}

/** On the small phone card: a sibling right after `.mini-thumb`, which clips what is in it. Place it over the corner. */
export function FriendCardThumbHeads(_p: { restaurantId: string; friends: FriendsState }) {
  return null;
}

/** Under the "Showing" row while the map shows your friends' places. */
export function FriendsStrip(_p: { friends: FriendsState; day: string; restaurants: MapRestaurant[]; statusOf: (r: MapRestaurant) => Status; onSharePicks?: (ids: string[]) => Promise<void> }) {
  return null;
}

/** In the You dialog. */
export function YouFriendsSection(_p: { you: You; friends: FriendsState; onOpenOverlap: (friendId: string) => void }) {
  return null;
}
