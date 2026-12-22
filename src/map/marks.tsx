// Small marks and helpers the list, the card and the signs share: MICHELIN distinctions, "hard to get", favourites,
// cycling distance, and settings this device remembers. Also the day cell and the room, which How this works shows too.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { dayLabel, STATUS_WORD, weekday, type MapRestaurant, type Status } from './data';
import { drawRoom, ROOM_H, ROOM_W } from './room';

/** What a room kind is called in words. */
export const KIND_WORD: Record<string, string> = {
  bistro: 'Bistro',
  wine: 'Wine bar',
  japanese: 'Japanese',
  fine: 'Fine dining',
  cafe: 'Café',
  pizza: 'Italian',
  greenhouse: 'Greenhouse',
  island: 'Island',
  brasserie: 'Brasserie',
};

/** ★ means MICHELIN stars and nothing else; "hard to get" has its own flame. No MICHELIN logos. */
export function michelinText(r: Pick<MapRestaurant, 'michelin'>): string | null {
  if (!r.michelin) return null;
  return r.michelin === 'bib' ? 'Bib' : '★'.repeat(Number(r.michelin));
}

export function michelinWords(r: Pick<MapRestaurant, 'michelin'>): string | null {
  if (!r.michelin) return null;
  return r.michelin === 'bib' ? 'Bib Gourmand' : `${r.michelin} MICHELIN Star${r.michelin === '1' ? '' : 's'}`;
}

/** Lower case, no accents, no doubled letters: "Café", "cafe" and "Christiaan", "christian" read the same. */
export const loose = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/([a-z])\1+/g, (m, c: string) => (m.length === 2 ? c : m));

/** Search: name, area, kind of food or MICHELIN distinction; every typed word must be in one of them. */
export function matches(r: Pick<MapRestaurant, 'name' | 'area' | 'kind' | 'michelin'>, q: string): boolean {
  const hay = loose([r.name, r.area, KIND_WORD[r.kind] ?? '', michelinWords(r) ?? ''].join(' '));
  return loose(q).split(/\s+/).every((w) => hay.includes(w));
}

function Flame() {
  return (
    <svg className="mk-flame" viewBox="0 0 5 7" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="2" y="0" width="1" height="1" fill="#f26b1d" />
      <rect x="1" y="1" width="3" height="2" fill="#f26b1d" />
      <rect x="0" y="3" width="5" height="3" fill="#f26b1d" />
      <rect x="1" y="6" width="3" height="1" fill="#f26b1d" />
      <rect x="2" y="3" width="1" height="3" fill="#ffcf4a" />
    </svg>
  );
}

/** The marks after a name: MICHELIN, hard to get. `words` spells them out (the card). */
export function Marks({ r, words = false }: { r: MapRestaurant; words?: boolean }) {
  const m = michelinText(r);
  const label = [michelinWords(r), r.hot ? 'hard to get' : null].filter(Boolean).join(', ');
  if (!m && !r.hot) return null;
  return (
    <span className="marks" title={label} aria-label={label} role="img">
      {m && <span className={`mk-michelin${r.michelin === 'bib' ? ' bib' : ''}`}>{m}</span>}
      {r.hot ? <Flame /> : null}
      {words && <span className="mk-words">{label}</span>}
    </span>
  );
}

/** A day in the strip: Friday to Sunday are tinted. */
export const dayClass = (date: string) => `day${[0, 5, 6].includes(weekday(date)) ? ' weekend' : ''}`;

/** What a day cell shows: weekday, date, and a bar for the share of restaurants with a table (full at half of them). */
export function DayFace({ date, share }: { date: string; share: number }) {
  return (
    <>
      <div className="wd">{dayLabel(date).slice(0, 3)}</div>
      <div className="dn">{Number(date.slice(8))}</div>
      <span className="bar">
        <i style={{ width: `${Math.min(100, share * 100 * 2)}%` }} />
      </span>
    </>
  );
}

/**
 * The room, drawn once. With `animate` and free tables the candles flicker: the second frame is drawn once too and
 * stacked on top, and CSS (candle-flicker) shows and hides it, so nothing is drawn again per frame.
 */
export function RoomCanvas({ kind, status, free, seed, animate = false }: { kind: string; status: Status; free: number; seed: number; animate?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const flicker = useRef<HTMLCanvasElement>(null);
  const lit = animate && status === 'open';
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.getContext('2d')!.putImageData(drawRoom({ kind, status, free, seed }).toImageData(), 0, 0);
    flicker.current?.getContext('2d')!.putImageData(drawRoom({ kind, status, free, seed, frame: 1 }).toImageData(), 0, 0);
  }, [kind, status, free, seed, lit]);
  const room = <canvas ref={ref} width={ROOM_W} height={ROOM_H} role="img" aria-label={`Inside: ${STATUS_WORD[status].toLowerCase()}`} />;
  if (!lit) return room;
  return (
    <span className="room-anim">
      {room}
      <canvas ref={flicker} className="flicker" width={ROOM_W} height={ROOM_H} aria-hidden="true" />
    </span>
  );
}

/** Metres between two points (haversine). */
export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/** Cycling time (Joel, 17 Nov 2026: "noone walks in ams"): streets add about a third to the straight line, and people
 * cycle about 15 km/h in the city. */
export function bike(m: number): string {
  const min = Math.max(1, Math.round((m * 1.3) / (15000 / 60)));
  return min < 60 ? `${min} min by bike` : `${(m / 1000).toFixed(1)} km`;
}

/** A setting this device remembers. Storage can be blocked or empty; then it is just not remembered. */
export function useRemembered<T>(key: string, initial: T): [T, (v: T | ((old: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? ({ ...initial, ...JSON.parse(raw) } as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* not remembered */
    }
  }, [key, value]);
  return [value, setValue];
}

/** True while a scrolling box has more below its fold (then a MoreBar shows under it). */
export function useMore<T extends HTMLElement>(key: unknown): [RefObject<T | null>, boolean, () => void] {
  const ref = useRef<T>(null);
  const [more, setMore] = useState(false);
  const check = useCallback(() => {
    const e = ref.current;
    if (e) setMore(e.scrollTop + e.clientHeight < e.scrollHeight - 4);
  }, []);
  useEffect(() => {
    const e = ref.current;
    if (!e) return;
    check();
    const ro = new ResizeObserver(check);
    ro.observe(e);
    for (const child of e.children) ro.observe(child);
    return () => ro.disconnect();
  }, [check, key]);
  return [ref, more, check];
}
