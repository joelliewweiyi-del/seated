// The dock: your friends' heads on the map, with the day each is down to eat. Track D fills this in; for now it renders
// nothing. Give its outer element the class `crew`: App.tsx measures that box, so no sign stands behind it.
import type { FriendsState } from './friends';
import type { You } from './you';
import './dock.css';

export function CrewDock(_p: { you: You; friends: FriendsState; day: string; dayLabel: string; onPickFriendDay: (friendId: string, day: string) => void }) {
  return null;
}
