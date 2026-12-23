// How this works: three steps shown with the map's own parts, the colour key, and the details folded under them
// (Joel, 22 Dec 2026: "you've explained with words instead of UI"). The specimens are aria-hidden and take no clicks;
// the headings, captions and folds carry the same in words. A status in the key is a button: it shows that day on the
// sign of step 2 and in the restaurant card of step 3.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import releases from '../../data/releases.json';
import { ago, badgeStyle, dateAt, dayIndex, dayLabel, STATUS_COLOUR, STATUS_WORD, type MapData, type MapRestaurant, type Status } from './data';
import { DayFace, dayClass, Marks, RoomCanvas, useMore } from './marks';
import { Host } from './picker';
import { Pix, rgb } from './pix';
import { INK, OPEN_BOARD, OTHER_BOARD, OTHER_INK } from './render';
import { OUR_ART } from './world';

/** The booking systems the census reads. */
const SYSTEMS = ['Tebi', 'Zenchef', 'Formitable', 'SevenRooms', 'TableCheck', 'Guestplan', 'Frank'];
/** Each status as its badge reads on the map. Filled column by column, so "full" stands right above "no tables". */
const BADGE: Record<Status, string> = { open: '18:00–21:30', later: 'opens 14 Jan', full: 'full', none: 'no tables', closed: 'closed', unknown: 'unknown' };
const STATUSES = Object.keys(BADGE) as Status[];
/** These badges already say their status; a label beside them would repeat it. */
const SAYS_ITSELF: Status[] = ['closed', 'unknown'];
/** What you can do that day: step 3 in words, read out when a status is chosen. */
const SAID: Record<Status, string> = {
  open: 'pick a time and book it on their site',
  full: 'set an alert; we check about every 15 minutes',
  none: 'try calling or walking in, or set an alert',
  later: 'its calendar opens on a later day; set an alert',
  closed: 'pick another day',
  unknown: 'look on their own booking page',
};
const VOORBEELD = { michelin: '1', hot: 1 } as MapRestaurant;
const MARKS: Array<[Partial<MapRestaurant>, string]> = [
  [{ michelin: '1' }, 'MICHELIN Star'],
  [{ michelin: 'bib' }, 'Bib Gourmand'],
  [{ hot: 1 }, 'hard to get'],
];

interface Props {
  kind: 'about' | 'restaurants';
  data: MapData | null;
  day: string | null;
  contact: string;
  onKind: (k: 'about' | 'restaurants' | 'lists') => void;
  onClose: () => void;
}

export function HowItWorks({ kind, data, day, contact, onKind, onClose }: Props) {
  const [ref, more, check] = useMore<HTMLDivElement>(kind);
  // Closing gives the focus back to the button that opened it. This runs before the focus moves in, below.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    return () => opener?.focus();
  }, []);
  useEffect(() => ref.current?.focus(), [kind, ref]);
  const [active, setActive] = useState<Status>('open');
  const [said, setSaid] = useState('');
  const about = kind === 'about';
  return (
    <div className="scrim" onClick={onClose}>
      <div ref={ref} tabIndex={-1} className={`px dialog${about ? ' how' : ''}`} role="dialog" aria-modal="true" aria-labelledby="dlg-title" onClick={(e) => e.stopPropagation()} onScroll={check}>
        <div className="dlg-head">
          <Host size={34} />
          <div>
            <h2 id="dlg-title">{about ? 'How this works' : 'For restaurants'}</h2>
            {about && !OUR_ART && (
              <p>
                City art by <a href="https://sezlab.dev/amsterdam">sezlab</a> · <a href="https://github.com/sponsors/sezkus">Sponsor him</a>
              </p>
            )}
          </div>
          <button className="btn small close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {about ? (
          <>
            <Steps data={data} day={day} status={active} />
            <Key
              active={active}
              onPick={(st) => {
                setActive(st);
                setSaid(`${STATUS_WORD[st]}: ${SAID[st]}.`);
              }}
            />
            <p className="how-said" role="status">
              {said}
            </p>
            <Folds data={data} contact={contact} />
            <div className="how-actions">
              {contact && (
                <button className="btn" onClick={() => onKind('lists')}>
                  Suggest a restaurant
                </button>
              )}
              <button className="btn how-quiet" onClick={() => onKind('restaurants')}>
                For restaurants
              </button>
            </div>
          </>
        ) : (
          <>
            <p>
              This map shows what your public booking calendar already shows: which days have a table for 2 or 4. Every link goes to
              your own booking page, so a guest who finds you here books with you, on your system.
            </p>
            <p>
              <b>Rather not be on it?</b> Send one line and your restaurant is off the map within a day. No questions, no follow-up.
            </p>
            {!contact && <p className="meta">The contact address is not set for this build (VITE_MAP_CONTACT).</p>}
            <div className="how-actions">
              {contact && (
                <a className="btn primary" href={`mailto:${contact}?subject=${encodeURIComponent('Please take us off the Seated map')}`}>
                  Email <span className="how-email">{contact}</span>
                </a>
              )}
              <button className="btn" onClick={() => onKind('about')}>
                Back
              </button>
            </div>
          </>
        )}
        {more && <div className="more-fade" aria-hidden="true" />}
      </div>
    </div>
  );
}

/** Pick a day, tap a sign, book: each step is the part of the map you use for it. */
function Steps({ data, day, status }: { data: MapData | null; day: string | null; status: Status }) {
  const { days, chosen } = threeDays(data, day);
  const open = status === 'open';
  return (
    <ol className="how-steps">
      <li className="how-days">
        <h3>Pick a day</h3>
        <div className="daynav" aria-hidden="true">
          <span className="step">‹</span>
          <span className="daypill">
            {dayLabel(chosen)} <span className="caret">▾</span>
          </span>
          <span className="step">›</span>
        </div>
        <div className="how-week">
          <div className="how-strip" aria-hidden="true">
            {days.map((d) => (
              <div key={d.date} className={dayClass(d.date)} aria-pressed={d.date === chosen}>
                <DayFace {...d} />
              </div>
            ))}
          </div>
          <p>Longer bar, more tables</p>
        </div>
      </li>
      <li className="how-tap">
        <h3>Tap a sign</h3>
        <div className="how-map" aria-hidden="true">
          <Ground />
          <div
            className="how-sign"
            style={
              {
                '--sign-edge': INK,
                '--sign-ink': open ? INK : OTHER_INK,
                '--sign-board': open ? OPEN_BOARD : OTHER_BOARD,
                '--sign-stripe': open ? STATUS_COLOUR.open : 'transparent',
                '--sign-stud': STATUS_COLOUR[status],
              } as CSSProperties
            }
          >
            <span className="stud" />
            Café Voorbeeld
            <Marks r={VOORBEELD} />
            <span className="badge" style={badgeStyle(status)}>
              {BADGE[status]}
            </span>
            <Hand />
          </div>
        </div>
      </li>
      <li className="how-book">
        <h3>Book on their site</h3>
        <div className="how-room mini-thumb" aria-hidden="true">
          <RoomCanvas kind="bistro" status={status} free={3} seed={7} animate />
        </div>
        <div className="how-card" aria-hidden="true">
          <div className="how-name">
            Café Voorbeeld
            <Marks r={VOORBEELD} />
          </div>
          <div className="how-outcome" data-status={status}>
            <Outcome status={status} />
          </div>
        </div>
      </li>
    </ol>
  );
}

/** What the restaurant's card offers that day: one next step per status, with the card's own parts. */
function Outcome({ status }: { status: Status }) {
  const alert = (
    <span className="btn alert-btn primary">
      <span>Alert me</span>
      <small>we check about every 15 minutes</small>
    </span>
  );
  const line = (text: string) => (
    <p className="how-line">
      <span className="stud" style={{ background: STATUS_COLOUR[status] }} />
      {text}
    </p>
  );
  switch (status) {
    case 'open':
      return (
        <>
          <div className="times strip">
            <span className="time">18:00</span>
            <span className="time" aria-pressed="true">
              19:15
            </span>
            <span className="time">20:30</span>
          </div>
          <span className="btn primary">Book 19:15 on Tebi</span>
        </>
      );
    case 'full':
      return alert;
    case 'none':
      return (
        <>
          {line('Try calling or walking in')}
          {alert}
        </>
      );
    case 'later':
      return (
        <>
          {line('Calendar opens 14 Jan')}
          {alert}
        </>
      );
    case 'closed':
      return line('Closed that day');
    case 'unknown':
      return <span className="btn">Booking page on their site</span>;
  }
}

/** Three days of the strip around the chosen one, with their real bars; made-up ones while there is no data. */
function threeDays(data: MapData | null, day: string | null): { days: Array<{ date: string; share: number }>; chosen: string } {
  if (!data?.restaurants.length || !day)
    return {
      days: [
        { date: '2026-01-15', share: 0.35 },
        { date: '2026-01-16', share: 0.2 },
        { date: '2026-01-17', share: 0.08 },
      ],
      chosen: '2026-01-16',
    };
  const readable = data.restaurants.filter((r) => r.readable).length || 1;
  const first = Math.max(0, Math.min(dayIndex(data, day) - 1, data.days - 3));
  return {
    days: [first, first + 1, first + 2].map((i) => ({ date: dateAt(data, i), share: data.restaurants.filter((r) => r.d[i] === 'o').length / readable })),
    chosen: day,
  };
}

/** A pointing hand, drawn here pixel by pixel: X is the outline, o the hand. It says the sign is there to tap. */
const HAND = [
  '...XX.......',
  '..XooX......',
  '..XooX......',
  '..XooXXX....',
  '..XooXooXX..',
  'XXXooXooXoX.',
  'XooXoooooooX',
  'XooooooooooX',
  '.XoooooooooX',
  '..XooooooooX',
  '..XoooooooX.',
  '...XXXXXXXX.',
];
const pixels = (of: string) => HAND.flatMap((row, y) => [...row].map((c, x) => (c === of ? `M${x} ${y}h1v1h-1z` : ''))).join('');
function Hand() {
  return (
    <svg className="how-hand" viewBox="0 0 12 12" shapeRendering="crispEdges">
      <path d={pixels('X')} fill={INK} />
      <path d={pixels('o')} fill="#fff" />
    </svg>
  );
}

const GROUND_W = 360;
const GROUND_H = 112;
/** The ground under the sign: paving, a quay and a canal at the map's 2:1 slope, in the map's colours (canal-style.ts). */
function Ground() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const p = new Pix(GROUND_W, GROUND_H);
    const [paving, line, quay, wall, water, ripple] = ['#c9beaf', '#c0b4a5', '#ddd6c8', '#5e5852', '#6cb4c4', '#8cc7d3'].map((c) => rgb(c));
    for (let y = 0; y < GROUND_H; y++)
      for (let x = 0; x < GROUND_W; x++) {
        const d = x - 2 * y; // the same along a quay
        const canal = d >= 150 && d < 236;
        const edge = d >= 142 && d < 244;
        const c = canal ? (d < 156 ? wall : y % 7 === 3 && (x + y * 11) % 46 < 9 ? ripple : water) : edge ? quay : (x + 2 * y) % 24 < 2 || (d + 720) % 24 < 2 ? line : paving;
        p.set(x, y, c!);
      }
    ref.current?.getContext('2d')!.putImageData(p.toImageData(), 0, 0);
  }, []);
  return <canvas ref={ref} width={GROUND_W} height={GROUND_H} />;
}

/** What the colours and marks mean: in How this works, out of the list (Joel, 23 Nov 2026). A status shows itself above. */
function Key({ active, onPick }: { active: Status; onPick: (st: Status) => void }) {
  return (
    <div className="key">
      {STATUSES.map((st) => {
        const word = STATUS_WORD[st].toLowerCase();
        const bare = SAYS_ITSELF.includes(st);
        return (
          <button key={st} type="button" className="key-item" aria-pressed={active === st} aria-label={bare ? word : undefined} onClick={() => onPick(st)}>
            <span className="key-wrap">
              <i className="swatch badge" style={badgeStyle(st)} aria-hidden="true">
                {BADGE[st]}
              </i>
              {!bare && <span className="key-label">{word}</span>}
            </span>
          </button>
        );
      })}
      {MARKS.map(([r, words], i) => (
        <span key={words} className="key-item key-wrap" style={{ gridArea: `3 / ${i + 1}` }}>
          <span className="key-mark" aria-hidden="true">
            <Marks r={r as MapRestaurant} />
          </span>
          <span className="key-label">{words}</span>
        </span>
      ))}
    </div>
  );
}

/** One line that opens. They share a name, so opening one closes the others; the opened one scrolls into view. */
function Fold({ summary, className, children }: { summary: ReactNode; className?: string; children: ReactNode }) {
  return (
    <details name="how" className={className} onToggle={(e) => e.currentTarget.open && e.currentTarget.scrollIntoView({ block: 'nearest' })}>
      <summary>
        <span>{summary}</span>
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

function Folds({ data, contact }: { data: MapData | null; contact: string }) {
  return (
    <div className="how-folds">
      <Fold
        summary={
          data?.generatedAt ? (
            <>
              <i className="live" aria-hidden="true" />
              Read {ago(data.generatedAt)} from {SYSTEMS.length} calendars
            </>
          ) : (
            'Where the tables come from'
          )
        }
      >
        <p>
          Every sign on this map is a restaurant in Amsterdam, most of them hard to book. The signs show who still has a table on the day
          you pick, from the first free time to the last.
        </p>
        <p>
          About every 15 minutes we read each restaurant's own public booking calendar ({SYSTEMS.join(', ')}) for 2 or 4 people: the same
          calendar any guest sees. A few restaurants are watched more closely, so their signs change sooner.
        </p>
        <p>
          <b>“Not bookable yet”:</b> many places open their calendar a set number of days ahead. When a day is past the end of a calendar,
          we say so, and when the window is clear we guess the day it opens.
        </p>
        {contact && (
          <p>
            <b>Missing a place?</b> Tell us which one, and we add it when its booking calendar is public.
          </p>
        )}
      </Fold>
      <Fold summary="Map art & credits">
        {OUR_ART ? (
          <p>
            The city is Seated's own drawing, north up: buildings from the 3DBAG 3D models (TU Delft and 3DGI, CC BY 4.0), façade
            colours from Gemeente Amsterdam street panoramas (CC BY 4.0), roofs from the PDOK aerial photo (CC BY 4.0), streets
            and water from OpenStreetMap. For the hand-tuned drawing by sezlab (north-west up), open{' '}
            <a href="?art=sez">the map in his art</a>.
          </p>
        ) : (
          <p>
            The city is drawn by sezlab, used with his permission; his site and his sponsor page are linked above. His drawing is made from
            3DBAG (TU Delft and 3DGI), the PDOK aerial photo (Beeldmateriaal Nederland) and OpenStreetMap. Noord is drawn by Seated in the
            same style, from 3DBAG, PDOK and OpenStreetMap. Restaurants outside the drawn city appear in the list and have a sign standing
            in the fog. <a href="?">Seated's own drawing</a> is north up.
          </p>
        )}
      </Fold>
      <Fold summary="Privacy & your character">
        <p>
          You always book on the restaurant's own page. We never hold, sell or book tables. This page sets no cookies; it counts visits and
          taps without them (Vercel Web Analytics).
        </p>
        <p>
          The character you choose stays on this device. If you make a character with a name, we keep its name, its look, your choice and
          your lists, tied to a key only you hold: no email, no password, no tracking. Lists you share in Community show your character's
          name. Delete your character any time under You (top right); its lists go with it.
        </p>
        <p>Friends you add through a friend link see your saved places, tips and free nights; removing a friend stops sharing at once and makes a new link.</p>
      </Fold>
      <WhatsNew />
    </div>
  );
}

/** The release notes from data/releases.json, folded shut inside How this works (Joel, 21 Dec 2026). */
function WhatsNew() {
  return (
    <Fold
      className="whats-new"
      summary={
        <>
          What's new <span className="ver">v{releases[0]!.version}</span>
        </>
      }
    >
      {releases.map((r) => (
        <section key={r.version}>
          <h4>
            <span className="ver">v{r.version}</span> <time dateTime={r.date}>{releaseDate(r.date)}</time>
          </h4>
          <p className="title">{r.title}</p>
          <ul>
            {r.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </section>
      ))}
    </Fold>
  );
}

function releaseDate(d: string): string {
  const [y, m, day] = d.split('-').map(Number);
  return `${day} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m! - 1]} ${y}`;
}
