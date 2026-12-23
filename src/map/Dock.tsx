// The dock: "Down for dinner?" for you, then the friends who are down and on which day (friends.ts). Only for a
// character with at least one friend; everyone else sees nothing. Its outer element keeps the class `crew`: App.tsx
// measures that box, so no sign stands behind it.
import { useEffect, useState } from 'react';
import type { Friend } from './api';
import { Avatar, cleanLook } from './avatar';
import { dayLabel as fullDay, weekday } from './data';
import type { FriendsState } from './friends';
import type { You } from './you';
import './dock.css';

/** How long "Tell friends" stays, and "Link copied!" after it. */
const ASK_MS = 8000;
const COPIED_MS = 2500;

/** Today in Amsterdam, whatever the viewer's own time zone. */
const amsterdamToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });

/** A day in one word: "tonight", "tmrw", "Fri"; with its date ("Fri 1 Jan") from a week away, where a weekday alone
 *  could be the wrong one. */
export function shortDayLabel(isoDay: string, todayIso: string): string {
  const away = Math.round((Date.parse(`${isoDay}T12:00:00Z`) - Date.parse(`${todayIso}T12:00:00Z`)) / 86_400_000);
  if (away === 0) return 'tonight';
  if (away === 1) return 'tmrw';
  if (away > 1 && away <= 6) return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][weekday(isoDay)]!;
  return fullDay(isoDay);
}

/** The friends who are down: on the map's day first, then the soonest day, then by name. */
export function sortDownFriends(friends: Friend[], currentDay: string): Array<Friend & { down: string }> {
  return friends
    .filter((f): f is Friend & { down: string } => f.down !== null)
    .sort(
      (a, b) =>
        Number(b.down === currentDay) - Number(a.down === currentDay) || a.down.localeCompare(b.down) || a.name.localeCompare(b.name),
    );
}

/** What the last tap left to say, beside the dock: the link to send for that day, or why it did not work. */
interface Tell {
  day: string;
  said: 'ask' | 'copied' | 'failed';
}

export function CrewDock({ you, friends, day, dayLabel, onPickFriendDay }: { you: You; friends: FriendsState; day: string; dayLabel: string; onPickFriendDay: (friendId: string, day: string) => void }) {
  const [tell, setTell] = useState<Tell | null>(null);
  const down = friends.myDown === day;
  // "Tell friends" is for the day you are down on: another day on the map, or no longer down, and it is gone.
  const asking = tell !== null && tell.day === day && down;
  // A day the server refused leaves you not down; the problem says why.
  const trouble = tell !== null && tell.day === day ? friends.problem : null;

  useEffect(() => {
    if (!tell || !asking || trouble || tell.said === 'failed') return;
    const t = setTimeout(() => setTell(null), tell.said === 'copied' ? COPIED_MS : ASK_MS);
    return () => clearTimeout(t);
  }, [tell, asking, trouble]);

  if (!you.account || !friends.friends.length || !day) return null;

  const today = amsterdamToday();
  const short = shortDayLabel(day, today);
  const toggle = () => {
    setTell({ day, said: 'ask' });
    void friends.setMyDown(down ? null : day);
  };
  const copy = async () => {
    const url = await friends.copyInviteLink(day);
    // Closed, or on another day, while the link was made: stay closed.
    setTell((t) => (t?.day === day ? { day, said: url ? 'copied' : 'failed' } : t));
  };

  return (
    <div className="crew" role="group" aria-label="Down for dinner?">
      {/* A mouse wheel only turns up and down: it scrolls the row sideways. */}
      <div className="px crew-row" onWheel={(e) => (e.currentTarget.scrollLeft += e.deltaY)}>
        <button type="button" className={`crew-me${down ? ' on' : ''}`} aria-pressed={down} title={`Down for dinner, ${dayLabel}`} onClick={toggle}>
          <span className="crew-head" aria-hidden="true">
            <Avatar look={cleanLook(you.account.avatar)} size={24} />
          </span>
          {`Down ${short}${down ? ' ✓' : '?'}`}
        </button>
        {sortDownFriends(friends.friends, day).map((f) => (
          <button key={f.id} type="button" className={`crew-friend${f.down === day ? ' same' : ''}`} title={`${f.name}, ${fullDay(f.down)}`} onClick={() => onPickFriendDay(f.id, f.down)}>
            <span className="crew-head" aria-hidden="true">
              <Avatar look={cleanLook(f.avatar)} size={24} />
            </span>
            <span className="crew-name">{f.name}</span> <span className="crew-day">· {shortDayLabel(f.down, today)}</span>
          </button>
        ))}
      </div>
      {(asking || trouble) && (
        <div className="px crew-tell" role="status">
          {trouble ? (
            <span className="crew-trouble">
              {trouble.message} {trouble.hint}
            </span>
          ) : tell?.said === 'copied' ? (
            <span className="crew-said">Link copied!</span>
          ) : (
            <button type="button" className="crew-send" onClick={copy}>
              {tell?.said === 'failed' ? 'No link yet. Try again ↗' : 'Tell friends ↗'}
            </button>
          )}
          <button type="button" className="crew-x" aria-label="Close" onClick={() => setTell(null)}>
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
