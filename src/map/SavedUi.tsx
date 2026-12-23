// The card's controls for a saved place (saved.ts): "been there" beside ♡ My list, and your tip under the actions.
// Both show only with a character: without one a visitor sees nothing new on the card.
import { useEffect, useRef, useState } from 'react';
import type { MapRestaurant } from './data';
import { NOTE_MAX, type SavedStore } from './saved';
import type { You } from './you';
import './saved.css';

export interface SavedControlProps {
  r: MapRestaurant;
  saved: SavedStore;
  you: You;
}

export function BeenButton({ r, saved, you }: SavedControlProps) {
  if (!you.account) return null;
  const been = saved.beenOf(r.id);
  return (
    <button
      type="button"
      className={`btn small been-btn${been ? ' on' : ''}`}
      aria-pressed={been}
      aria-label={been ? `Been to ${r.name}` : `Mark ${r.name} as been`}
      title={been ? 'Been here' : 'Mark as been'}
      onClick={() => saved.toggleBeen(r.id)}
    >
      ✓<span className="been-word">Been</span>
    </button>
  );
}

/** A tip belongs to a place you saved or ate at. The key gives every restaurant its own field. */
export function TipInput({ r, saved, you }: SavedControlProps) {
  if (!you.account || !(saved.ids.includes(r.id) || saved.beenOf(r.id))) return null;
  return <Tip key={r.id} r={r} saved={saved} />;
}

const SAVED_MS = 2000;

function Tip({ r, saved }: { r: MapRestaurant; saved: SavedStore }) {
  const note = saved.noteOf(r.id);
  const input = useRef<HTMLInputElement>(null);
  /** What is being typed; null when the field shows the saved tip. The ref gives the last letters to blur and unmount. */
  const [draft, setDraft] = useState<string | null>(null);
  const typed = useRef<string | null>(null);
  const [done, setDone] = useState(false);
  const { setNote } = saved;

  const type = (v: string | null) => {
    typed.current = v;
    setDraft(v);
  };
  const save = (v: string) => {
    if (v.trim() === note) return;
    setNote(r.id, v);
    setDone(true);
  };

  useEffect(() => {
    if (!done || saved.busy) return;
    const t = setTimeout(() => setDone(false), SAVED_MS);
    return () => clearTimeout(t);
  }, [done, saved.busy]);

  // The card can close while you type (a tap on another sign): the tip is kept.
  useEffect(
    () => () => {
      if (typed.current !== null) setNote(r.id, typed.current);
    },
    [setNote, r.id],
  );

  const value = draft ?? note;
  return (
    <div className="tip">
      <div className="tip-field">
        <input
          ref={input}
          type="text"
          aria-label={`Your tip for friends about ${r.name}`}
          placeholder="Tip for friends…"
          maxLength={NOTE_MAX}
          autoComplete="off"
          enterKeyHint="done"
          value={value}
          onFocus={() => type(note)}
          onChange={(e) => type(e.target.value)}
          onBlur={() => {
            if (typed.current !== null) save(typed.current);
            type(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.stopPropagation(); // back to the saved tip; the card stays open
              type(null);
              e.currentTarget.blur();
            }
          }}
        />
        {draft !== null && (
          <span className="tip-count" aria-hidden="true">
            {value.length}/{NOTE_MAX}
          </span>
        )}
        {value && (
          <button
            type="button"
            className="tip-clear"
            aria-label="Clear your tip"
            title="Clear"
            onPointerDown={(e) => e.preventDefault()} // keeps the field focused, so its blur does not save first
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              save('');
              input.current?.focus();
              type('');
            }}
          >
            ✕
          </button>
        )}
      </div>
      <p className={`tip-status${saved.problem ? ' bad' : ''}`} role="status">
        {saved.problem ? `${saved.problem.message} ${saved.problem.hint}` : done && !saved.busy ? 'Saved' : ''}
      </p>
    </div>
  );
}
