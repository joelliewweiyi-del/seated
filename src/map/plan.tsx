// Dinner picks: 2 to 5 places from your list for one evening, shared as ?plan=<id>; friends heart the ones they like
// (supabase/schema.sql, create_plan, get_plan, toggle_plan_vote). No account: a vote counts once per device, by a
// random id this page keeps (`seated.map.voter`), so friends on one Wi-Fi each count. Only counts come back.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ApiError } from './api';
import './plan.css';

const BASE = ((import.meta.env.VITE_SEATED_API as string | undefined) || '/map-api/rpc').replace(/\/$/, '');
const KEY = (import.meta.env.VITE_SEATED_API_KEY as string | undefined) ?? '';
const VOTER_KEY = 'seated.map.voter';

export interface Plan {
  id: string;
  title: string;
  day: string;
  /** "HH:mm-HH:mm", or null for the whole evening. */
  timeWindow: string | null;
  party: 2 | 4;
  places: string[];
  expiresAt: string;
  /** Hearts per restaurant id; a place with none is left out. */
  votes: Record<string, number>;
  /** The places this device hearted. */
  myVotes: string[];
}

/** This device's voter id: 24 random URL-safe characters, made once. Never sent anywhere but toggle_plan_vote. */
export function voterId(): string {
  try {
    const had = localStorage.getItem(VOTER_KEY);
    if (had && /^[A-Za-z0-9_-]{16,64}$/.test(had)) return had;
  } catch {
    // Private mode without storage: a fresh id per visit still votes.
  }
  const b = crypto.getRandomValues(new Uint8Array(18));
  const id = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_');
  try {
    localStorage.setItem(VOTER_KEY, id);
  } catch {
    // As above.
  }
  return id;
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/${fn}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(KEY ? { apikey: KEY } : {}) },
      body: JSON.stringify(args),
    });
  } catch {
    throw new ApiError('Seated could not reach its server.', 'Check your connection and try again. The map itself still works.');
  }
  const body = (await res.json().catch(() => null)) as { message?: string; hint?: string | null } | T | null;
  if (!res.ok) {
    const b = (body ?? {}) as { message?: string; hint?: string | null };
    if (res.status >= 500 || !b.message) throw new ApiError(`Seated's server answered ${res.status}.`, 'Try again in a minute. The map itself still works.');
    throw new ApiError(b.message, b.hint ?? 'Nothing to do.', true);
  }
  return body as T;
}

export const createPlan = (places: string[], day: string, timeWindow: string | null, party: 2 | 4, title = '') =>
  rpc<Plan>('create_plan', { p_places: places, p_day: day, p_time_window: timeWindow, p_party: party, p_title: title });
export const getPlan = (id: string, voter: string) => rpc<Plan>('get_plan', { p_id: id, p_voter: voter });
export const togglePlanVote = (id: string, restaurant: string, voter: string) =>
  rpc<Pick<Plan, 'votes' | 'myVotes'>>('toggle_plan_vote', { p_id: id, p_restaurant: restaurant, p_voter: voter });

/** The link a plan travels as: the map's own address with ?plan=<id> (https://seated.food/?plan=<id> live). */
export function planUrl(id: string): string {
  return `${location.origin}${location.pathname}?plan=${id}`;
}

/** The phone's share sheet where there is one, else the clipboard. Says which worked; 'none' leaves the link to show. */
export async function sharePlan(id: string, title: string): Promise<'shared' | 'copied' | 'none'> {
  const url = planUrl(id);
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: title || 'Dinner picks', text: 'Heart where you want to eat:', url });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'none';
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return 'copied';
  } catch {
    return 'none';
  }
}

// The hearts the rows and the card show: one small store, so App sets it once and no component in between carries it.
interface Votes {
  votes: Record<string, number>;
  mine: Set<string>;
  onToggle: (id: string) => void;
}
let current: Votes | null = null;
const listeners = new Set<() => void>();
export function setPlanVotes(v: Votes | null): void {
  current = v;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** ♡ n / ♥ n for one restaurant, only while the map shows a plan. */
export function VotePill({ id, name }: { id: string; name: string }) {
  const v = useSyncExternalStore(subscribe, () => current);
  if (!v) return null;
  const on = v.mine.has(id);
  const n = v.votes[id] ?? 0;
  return (
    <button
      type="button"
      className={`vote-pill${on ? ' on' : ''}`}
      aria-pressed={on}
      aria-label={`${on ? 'Take your heart off' : 'Heart'} ${name}: ${n} ${n === 1 ? 'heart' : 'hearts'}`}
      onClick={(e) => {
        e.stopPropagation();
        v.onToggle(id);
      }}
    >
      {on ? '♥' : '♡'} <span className="n">{n}</span>
    </button>
  );
}

/** What happened to a new plan's link, with the link to copy again; or why a plan did not open. */
export function SharePlanBar({ id, title, said, onClose }: { id: string | null; title: string; said: string; onClose: () => void }) {
  const [note, setNote] = useState(said);
  useEffect(() => setNote(said), [said]);
  useEffect(() => {
    const t = setTimeout(onClose, 12_000);
    return () => clearTimeout(t);
  }, [said, onClose]);
  return (
    <div className="px plan-bar" role="status">
      <span className="said">{note}</span>
      {id && (
        <>
          <input className="plan-link" readOnly value={planUrl(id)} aria-label="Plan link" onFocus={(e) => e.currentTarget.select()} />
          <button
            className="btn small"
            onClick={async () => {
              const how = await sharePlan(id, title);
              setNote(how === 'shared' ? 'Shared.' : how === 'copied' ? 'Link copied.' : 'Copy the link above.');
            }}
          >
            Share
          </button>
        </>
      )}
      <button className="btn small close" onClick={onClose} aria-label="Close">
        ✕
      </button>
    </div>
  );
}

/** "19:00-21:00" to the map's time window, and back. */
export const windowOf = (w: string | null) => (w ? { from: w.slice(0, 5), to: w.slice(6, 11) } : null);
export const windowText = (w: { from: string; to: string } | null) => (w ? `${w.from}-${w.to}` : null);
