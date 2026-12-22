// Your list: the restaurants you want a table at (Joel, 28 Nov 2026: "make it very easy for the user to keep their own
// list ... a screen with a suggested list and then a field where they can add a restaurant to that list and then have
// that be an ongoing process"). It lives on this device, with no character or key needed: the same places the ♥ on a
// card marks. It starts as your character's picks; the field adds any restaurant on the map; a pick you take off stays
// on offer under "Suggested".
import { useEffect, useRef, useState } from 'react';
import { Avatar, type Look } from './avatar';
import { STATUS_COLOUR, type MapRestaurant, type Status } from './data';
import { KIND_WORD, loose as fold } from './marks';
import { ApiError } from './api';

/** A plan holds 2 to 5 places (create_plan). */
export const PLAN_MIN = 2;
export const PLAN_MAX = 5;

interface MyListProps {
  look: Look | null;
  restaurants: MapRestaurant[];
  /** Your character's picks. */
  suggested: MapRestaurant[];
  /** The list, newest first. */
  ids: string[];
  /** A character was just chosen: an empty list starts as its picks. */
  seed: boolean;
  statusOf: (r: MapRestaurant) => Status;
  onIds: (ids: string[]) => void;
  /** Show the list on the map. */
  onShow: () => void;
  /** Share 2 to 5 of the list as a plan for the map's day (plan.tsx); throws an ApiError when it fails. */
  onShare?: (ids: string[]) => Promise<void>;
  /** The map's day as the button says it: "tonight" or "Fri 25 Dec". */
  shareDay?: string;
}

/** The restaurants a typed name finds that are not on the list yet: names that start with it first. */
export function namesFor(q: string, restaurants: MapRestaurant[], on: Set<string>, n = 6): MapRestaurant[] {
  const w = fold(q.trim());
  if (!w) return [];
  return restaurants
    .filter((r) => !on.has(r.id) && fold(r.name).includes(w))
    .sort((a, b) => Number(fold(b.name).startsWith(w)) - Number(fold(a.name).startsWith(w)) || a.name.localeCompare(b.name))
    .slice(0, n);
}

export function MyList({ look, restaurants, suggested, ids, seed, statusOf, onIds, onShow, onShare, shareDay = 'tonight' }: MyListProps) {
  const [q, setQ] = useState('');
  // Picking places to share: null until "Share picks"; then the ticked ids, in list order.
  const [ticked, setTicked] = useState<string[] | null>(null);
  const [sharing, setSharing] = useState<'busy' | string | null>(null);
  const tick = (id: string) => setTicked((t) => (t?.includes(id) ? t.filter((x) => x !== id) : t && t.length < PLAN_MAX ? [...t, id] : t));
  const field = useRef<HTMLInputElement>(null);
  const seeded = useRef(false);
  useEffect(() => {
    if (!seed || seeded.current || !suggested.length) return;
    seeded.current = true;
    if (!ids.length) onIds(suggested.map((r) => r.id));
  }, [seed, suggested, ids, onIds]);

  const on = new Set(ids);
  const byId = new Map(restaurants.map((r) => [r.id, r]));
  const mine = ids.map((id) => byId.get(id)).filter((r): r is MapRestaurant => !!r);
  const offers = suggested.filter((r) => !on.has(r.id));
  const found = namesFor(q, restaurants, on);
  const add = (id: string) => {
    onIds([id, ...ids.filter((x) => x !== id)]);
    if (ticked && !ticked.includes(id) && ticked.length < PLAN_MAX) setTicked([...ticked, id]);
    setQ('');
    field.current?.focus();
  };
  const row = (r: MapRestaurant, action: 'add' | 'drop' | 'tick') => (
    <li key={r.id}>
      <span className="stud" style={{ background: STATUS_COLOUR[statusOf(r)] }} />
      <span className="who">
        <span className="nm">{r.name}</span>
        <span className="ar">
          {KIND_WORD[r.kind] ? `${KIND_WORD[r.kind]} · ` : ''}
          {r.area}
        </span>
      </span>
      {action === 'tick' ? (
        <button
          type="button"
          className="btn small tick"
          aria-pressed={ticked!.includes(r.id)}
          aria-label={`Pick ${r.name}`}
          disabled={!ticked!.includes(r.id) && ticked!.length >= PLAN_MAX}
          onClick={() => tick(r.id)}
        >
          {ticked!.includes(r.id) ? '✓' : '+'}
        </button>
      ) : action === 'add' ? (
        <button type="button" className="btn small" aria-label={`Add ${r.name}`} onClick={() => add(r.id)}>
          + Add
        </button>
      ) : (
        <button type="button" className="btn small drop" aria-label={`Take ${r.name} off`} onClick={() => onIds(ids.filter((x) => x !== r.id))}>
          ✕
        </button>
      )}
    </li>
  );
  return (
    <div className="mylist">
      <h2 id="welcome-title" className="welcome-title">
        <Avatar look={look} size={40} /> Your list
      </h2>
      <form
        className="mylist-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (found[0]) add(found[0].id);
        }}
      >
        <input ref={field} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Add a restaurant…" aria-label="Add a restaurant" autoComplete="off" enterKeyHint="done" />
        {q.trim() && (
          <ul className="mylist-rows found" aria-label="Restaurants with that name">
            {found.map((r) => row(r, 'add'))}
            {!found.length && <li className="none">No restaurant with that name on the map, or it is on your list.</li>}
          </ul>
        )}
      </form>
      {mine.length > 0 ? (
        <ul className="mylist-rows" aria-label="Your list">
          {mine.map((r) => row(r, ticked ? 'tick' : 'drop'))}
        </ul>
      ) : (
        <p className="none">Nothing on it yet.</p>
      )}
      {offers.length > 0 && (
        <>
          <h3>Suggested</h3>
          <ul className="mylist-rows" aria-label="Suggested">
            {offers.map((r) => row(r, 'add'))}
          </ul>
        </>
      )}
      {ticked && (
        <p className={`share-note${sharing && sharing !== 'busy' ? ' problem' : ''}`} role="status">
          {sharing && sharing !== 'busy' ? sharing : `Pick ${PLAN_MIN} to ${PLAN_MAX} places for ${shareDay}: ${ticked.length} picked.`}
        </p>
      )}
      <div className="result-actions">
        {ticked ? (
          <>
            <button
              className="btn primary"
              disabled={ticked.length < PLAN_MIN || sharing === 'busy'}
              onClick={async () => {
                setSharing('busy');
                try {
                  await onShare!(ids.filter((id) => ticked.includes(id)));
                  setSharing(null);
                } catch (e) {
                  setSharing(e instanceof ApiError ? `${e.message} ${e.hint}` : 'The plan was not made. Try again.');
                }
              }}
            >
              {shareDay === 'tonight' ? "Share tonight's picks" : `Share picks for ${shareDay}`}
            </button>
            <button className="btn" onClick={() => setTicked(null)}>
              Back to my list
            </button>
          </>
        ) : (
          <>
            <button className="btn primary" disabled={!mine.length} onClick={onShow}>
              Show my list on the map
            </button>
            {onShare && mine.length >= PLAN_MIN && (
              <button className="btn" onClick={() => setTicked([])}>
                Share picks
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
