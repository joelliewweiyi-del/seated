// Where friends (friends.ts) show: the invite, the card, the friends lens and You.
import { useEffect, useRef, useState } from 'react';
import { ApiError, rpc, type Friend, type FriendPreview } from './api';
import { Avatar, cleanLook, randomLook, type Look } from './avatar';
import type { MapRestaurant, Status } from './data';
import { downLabel, friendsLine, namedFriends, pickOpenPlanIds, type AcceptOptions, type FriendAtPlace, type FriendsState } from './friends';
import { useMore } from './marks';
import { track } from './track';
import type { Problem, You } from './you';
import './friends.css';

/** Up to three heads that overlap, for the line or the thumbnail next to them. One pixel of a head is one on the screen. */
function Heads({ rows }: { rows: FriendAtPlace[] }) {
  return (
    <span className="fr-heads" aria-hidden="true">
      {rows.slice(0, 3).map(({ friend }) => (
        <Avatar key={friend.id} look={cleanLook(friend.avatar)} size={16} />
      ))}
    </span>
  );
}

/** Beside the ♥ of a row in the list: the friends who saved this place too. */
export function MutualHeads({ restaurantId, friends }: { restaurantId: string; friends: FriendsState }) {
  const rows = friends.friendsForPlace(restaurantId).filter((x) => x.place.saved && (!friends.activeFriendId || x.friend.id === friends.activeFriendId));
  if (!rows.length) return null;
  return (
    <span className="fr-mutual" role="img" aria-label={friendsLine(rows)}>
      <Heads rows={rows} />
    </span>
  );
}

/** Two taps for what cannot be undone: the first asks "Sure?", for 4 seconds; the second does it. */
function useSure(act: () => void) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const t = setTimeout(() => setSure(false), 4000);
    return () => clearTimeout(t);
  }, [sure]);
  return {
    sure,
    onBlur: () => setSure(false),
    onClick: () => {
      setSure(!sure);
      if (sure) act();
    },
  };
}

/** A name to join with at once; typing replaces it. */
const NICKNAMES = ['Ollie', 'Milo', 'Sora', 'Bram', 'Noor', 'Kiki', 'Pip', 'Saar', 'Teun', 'Mochi'];
/** Another one than these: the name shown now, and the friend's own. */
const nickname = (...not: string[]) => {
  const left = NICKNAMES.filter((n) => !not.includes(n));
  return left[Math.floor(Math.random() * left.length)]!;
};

function FriendTrouble({ problem }: { problem: Problem }) {
  return (
    <p className="trouble" role="alert">
      <b>{problem.message}</b> {problem.hint}
    </p>
  );
}

/** The table between the two heads of an invite: a cloth, a leg and a candle. */
function Table() {
  return (
    <svg className="fr-table" viewBox="0 0 10 16" width="33" height="52" shapeRendering="crispEdges" aria-hidden="true">
      <rect className="flame a" x="4" y="3" width="1" height="2" fill="#f26b1d" />
      <rect className="flame b" x="5" y="3" width="1" height="2" fill="#f26b1d" />
      <rect x="4" y="5" width="2" height="4" fill="#fffaf0" />
      <rect x="0" y="9" width="10" height="1" fill="#2b2733" />
      <rect x="1" y="10" width="8" height="2" fill="#e0604c" />
      <rect x="4" y="12" width="2" height="4" fill="#2b2733" />
    </svg>
  );
}

function Die() {
  return (
    <svg viewBox="0 0 9 9" width="18" height="18" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M1 0h7v1h1v7h-1v1h-7v-1h-1v-7h1z" fill="#2b2733" />
      <path d="M1 1h7v7h-7z" fill="#fffaf0" />
      <path d="M2 2h1v1h-1zM6 2h1v1h-1zM4 4h1v1h-1zM2 6h1v1h-1zM6 6h1v1h-1z" fill="#2b2733" />
    </svg>
  );
}

interface InviteProps {
  code: string | null;
  you: You;
  onAccept: (code: string, opts?: AcceptOptions) => Promise<Friend | null>;
  onClose: () => void;
}

/** Opened by a friend link (?friend=<code>). App closes it on Escape too. Nothing is added before the tap. */
export function FriendInviteModal({ code, ...rest }: InviteProps) {
  return code ? <Invite key={code} code={code} {...rest} /> : null;
}

function Invite({ code, you, onAccept, onClose }: InviteProps & { code: string }) {
  const [from, setFrom] = useState<FriendPreview | null | 'reading'>('reading');
  const [trouble, setTrouble] = useState<Problem | null>(null);
  const [look, setLook] = useState<Look>(() => you.profile?.look ?? randomLook());
  const [name, setName] = useState(() => nickname());
  const [busy, setBusy] = useState<'joining' | 'adding' | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    box.current?.focus();
    track('friend_invite_open');
    let live = true;
    rpc<FriendPreview | null>('friend_preview', { p_code: code })
      .then((p) => {
        if (!live) return;
        setFrom(p);
        if (p) setName((n) => (n === p.name ? nickname(n) : n));
      })
      .catch((e: unknown) => {
        if (!live) return;
        setFrom(null);
        setTrouble(e instanceof ApiError ? { message: e.message, hint: 'Check your connection, then open the link again.' } : { message: 'This page could not read the link.', hint: 'Open the link again.' });
      });
    return () => {
      live = false;
    };
  }, [code]);

  const accept = async (key?: string) => {
    if (await onAccept(code, { key, onProblem: setTrouble })) onClose();
  };
  const run = async (what: 'joining' | 'adding', f: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    setTrouble(null);
    await f();
    setBusy(null);
  };
  const join = () =>
    run('joining', async () => {
      const key = await you.create(name.trim(), look);
      if (key) await accept(key);
    });

  const me = you.account;
  // A key without its character yet: never offer a new one here, it would replace the key on this device.
  const opening = !!you.key && !me;
  const said = trouble ?? you.problem;
  const suggested = NICKNAMES.includes(name);
  const quiet = (
    <button type="button" className="link fr-quiet" onClick={onClose}>
      Not now
    </button>
  );

  return (
    <div className="scrim fr-scrim" onClick={onClose}>
      <div ref={box} tabIndex={-1} className="px dialog fr-invite" role="dialog" aria-modal="true" aria-labelledby="fr-title" aria-busy={from === 'reading' || !!busy} onClick={(e) => e.stopPropagation()}>
        <div className="fr-two">
          <Avatar look={from && from !== 'reading' ? cleanLook(from.avatar) : null} size={48} title={from && from !== 'reading' ? from.name : 'Your friend'} />
          <Table />
          <Avatar look={me ? cleanLook(me.avatar) : opening ? null : look} size={48} title={me?.name ?? 'You'} />
        </div>
        {from === 'reading' ? (
          <h2 id="fr-title">Opening the invite…</h2>
        ) : !from ? (
          <>
            <h2 id="fr-title">{trouble ? 'The invite did not open' : "This friend link isn't active anymore"}</h2>
            {trouble ? <FriendTrouble problem={trouble} /> : <p>Ask your friend for a fresh link.</p>}
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
          </>
        ) : (
          <>
            <h2 id="fr-title">{from.name} wants to eat with you</h2>
            <p>Friends see each other's saved places, tips and free nights.</p>
            {said && <FriendTrouble problem={said} />}
            {opening ? (
              !said && <p className="fr-as">Opening your character…</p>
            ) : me && busy !== 'joining' ? (
              <>
                <p className="fr-as">
                  As <b>{me.name}</b>
                </p>
                <button type="button" className="btn primary" disabled={!!busy} onClick={() => void run('adding', () => accept())}>
                  {busy ? 'One moment…' : 'Be friends'}
                </button>
              </>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (name.trim().length >= 2) void join();
                }}
              >
                <div className="fr-name">
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    // The name we suggested goes at the first letter; one you typed stays as it is.
                    onFocus={(e) => suggested && e.currentTarget.select()}
                    minLength={2}
                    maxLength={24}
                    placeholder="Your name"
                    aria-label="Your name, 2 to 24 letters"
                    autoComplete="nickname"
                    enterKeyHint="go"
                    readOnly={!!busy}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setLook(randomLook());
                      if (suggested || !name.trim()) setName(nickname(name, from.name));
                    }}
                    disabled={!!busy}
                    aria-label="Another look and name"
                    title="Another look and name"
                  >
                    <Die />
                  </button>
                </div>
                <button type="submit" className="btn primary" disabled={!!busy || name.trim().length < 2}>
                  {busy ? `Joining ${from.name}…` : `Join ${from.name}`}
                </button>
              </form>
            )}
            {quiet}
          </>
        )}
      </div>
    </div>
  );
}

/** On the whole card, under the area line: who saved it; a tap opens their tips. One friend with a tip: the tip itself. */
export function FriendCardSummary({ restaurantId, friends, onOpenFriend }: { restaurantId: string; friends: FriendsState; onOpenFriend?: (friendId: string) => void }) {
  const [openAt, setOpenAt] = useState<string | null>(null); // the restaurant it was opened on: the next card starts shut
  const open = openAt === restaurantId;
  const [list, more, check] = useMore<HTMLUListElement>(open);
  useEffect(() => {
    if (open) list.current?.scrollIntoView({ block: 'nearest' }); // clear of the Book bar on a phone (friends.css)
  }, [open, list]);
  const rows = friends.friendsForPlace(restaurantId);
  if (!rows.length) return null;
  const nameOf = (friend: Friend) =>
    onOpenFriend ? (
      <button type="button" className="link" onClick={() => onOpenFriend(friend.id)} title={`Show ${friend.name}'s places on the map`}>
        {friend.name}
      </button>
    ) : (
      <b>{friend.name}</b>
    );
  const [only] = rows;
  if (rows.length === 1 && only!.place.note)
    return (
      <div className="fr-card">
        <p className="fr-line inline">
          <Heads rows={rows} />
          <span className="fr-say">
            {nameOf(only!.friend)}: “{only!.place.note}”
          </span>
          {only!.place.been && <span className="fr-pill">Been ✓</span>}
        </p>
      </div>
    );
  const tips = rows.filter((x) => x.place.note).length;
  return (
    <div className="fr-card">
      <button type="button" className="fr-line" aria-expanded={open} aria-controls="fr-tips" onClick={() => setOpenAt(open ? null : restaurantId)}>
        <Heads rows={namedFriends(rows)} />
        <span className="fr-who">{friendsLine(rows)}</span>
        {tips > 0 && (
          <span className="fr-tips-n">
            · {tips} {tips === 1 ? 'tip' : 'tips'}
          </span>
        )}
        <span className="fr-caret" aria-hidden="true" />
      </button>
      {open && (
        <ul className={`fr-tips${more ? ' fade' : ''}`} id="fr-tips" ref={list} onScroll={check}>
          {rows.map(({ friend, place }) => (
            <li key={friend.id}>
              <Avatar look={cleanLook(friend.avatar)} size={16} title="" />
              <span className="fr-say">
                {nameOf(friend)}
                {place.note ? `: “${place.note}”` : place.saved ? ' saved this' : ''}
              </span>
              {place.been && <span className="fr-pill">Been ✓</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** On the small phone card: a sibling right after `.mini-thumb`, laid over its corner. Takes no room of its own. */
export function FriendCardThumbHeads({ restaurantId, friends }: { restaurantId: string; friends: FriendsState }) {
  const rows = friends.friendsForPlace(restaurantId);
  if (!rows.length) return null;
  return (
    <span className="fr-thumb" role="img" aria-label={friendsLine(rows)}>
      <Heads rows={rows} />
    </span>
  );
}

/** Under the "Showing" row while the map shows your friends' places: all of them, or you and one. */
export function FriendsStrip({ friends, day, restaurants, statusOf, onFriend, onSharePicks }: { friends: FriendsState; day: string; restaurants: MapRestaurant[]; statusOf: (r: MapRestaurant) => Status; onFriend: (friendId: string | null) => void; onSharePicks?: (ids: string[]) => Promise<void> }) {
  const [sending, setSending] = useState(false);
  const [trouble, setTrouble] = useState<Problem | null>(null);
  const active = friends.activeFriendId;
  useEffect(() => setTrouble(null), [active, day]);
  const pills = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // In braces: Chrome's scrollIntoView gives a promise, and React would call that as the effect's cleanup and crash.
    pills.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  if (!friends.friends.length) return null;
  const byId = new Map(restaurants.map((r) => [r.id, r]));
  const ranked = friends.friendLensIds();
  const picks = pickOpenPlanIds(ranked, (id) => {
    const r = byId.get(id);
    return !!r && statusOf(r) === 'open';
  });
  const send = async () => {
    if (!onSharePicks || sending) return;
    setSending(true);
    setTrouble(null);
    try {
      await onSharePicks(picks);
    } catch (e) {
      setTrouble(e instanceof ApiError ? { message: e.message, hint: e.hint } : { message: 'The picks were not sent.', hint: 'Try again.' });
    }
    setSending(false);
  };
  return (
    <div className="fr-strip">
      <div className="fr-row">
        <div className="fr-pills" ref={pills} role="group" aria-label="Whose places">
          <button type="button" className="chip" aria-pressed={!active} onClick={() => onFriend(null)}>
            All friends
          </button>
          {friends.friends.map((f) => {
            const both = friends.bothSaved(f.id).filter((id) => byId.has(id)).length;
            return (
              <button type="button" className="chip" key={f.id} aria-pressed={active === f.id} onClick={() => onFriend(f.id)} title={both ? `You both saved ${both}` : undefined}>
                <Avatar look={cleanLook(f.avatar)} size={16} title="" />
                <span className="fr-pill-name">{f.name}</span>
                {both > 0 && <span className="fr-both">{both} in common</span>}
              </button>
            );
          })}
        </div>
        {onSharePicks && picks.length > 0 && (
          <button type="button" className="btn small primary fr-send" onClick={() => void send()} disabled={sending} title={`Vote on ${picks.length} open places`}>
            {sending ? 'Sending…' : `Send ${picks.length} picks`}
          </button>
        )}
      </div>
      {!ranked.some((id) => byId.has(id)) && <p className="fr-none">No saved places yet.</p>}
      {trouble && <FriendTrouble problem={trouble} />}
    </div>
  );
}

function FriendRow({ f, onOpen, onRemove }: { f: Friend; onOpen: () => void; onRemove: () => void }) {
  const { sure, ...taps } = useSure(onRemove);
  const down = downLabel(f.down);
  return (
    <li>
      <button type="button" className="fr-friend" onClick={onOpen} title={`Show ${f.name}'s places on the map`}>
        <Avatar look={cleanLook(f.avatar)} size={24} title="" />
        <span className="fr-friend-name">{f.name}</span>
        {down && <span className="fr-pill down">{down}</span>}
        <span className="fr-saved">{f.places.filter((p) => p.saved).length} saved</span>
      </button>
      <button type="button" className={`link fr-remove${sure ? ' sure' : ''}`} aria-label={sure ? `Yes, remove ${f.name}` : `Remove ${f.name}`} {...taps}>
        {sure ? 'Sure?' : 'Remove'}
      </button>
    </li>
  );
}

/** In the You dialog: your link, and your friends. */
export function YouFriendsSection({ you, friends, onOpenOverlap }: { you: You; friends: FriendsState; onOpenOverlap: (friendId: string) => void }) {
  const [said, setSaid] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 3000);
    return () => clearTimeout(t);
  }, [said]);
  // The link in use dies with a reset: it asks first.
  const { sure, ...resetTaps } = useSure(() => void run(friends.rotateLink, 'Old link disabled'));
  if (!you.account) return you.key ? null : <p className="fr-hint">Make your character to add friends.</p>;

  async function run(f: () => Promise<string | null>, done: string) {
    if (busy) return;
    setBusy(true);
    setSaid(null);
    setLink(null);
    const url = await f();
    setLink(url);
    if (url) setSaid(done);
    setBusy(false);
  }
  const list = friends.friends;
  return (
    <section className="fr-you" aria-labelledby="fr-you-title">
      <h3 id="fr-you-title">Friends</h3>
      <div className="fr-you-actions">
        <button type="button" className="btn primary" disabled={busy} onClick={() => void run(() => friends.copyInviteLink(), 'Link copied — send in WhatsApp')}>
          Add a friend
        </button>
        {(list.length > 0 || friends.friendCode) && (
          <button type="button" className={`link fr-reset${sure ? ' sure' : ''}`} disabled={busy} aria-label={sure ? 'Yes, reset your friend link' : 'Reset link'} title="The link you sent before stops working" {...resetTaps}>
            {sure ? 'Sure?' : 'Reset link'}
          </button>
        )}
        <span className="fr-said" role="status">
          {!friends.problem && said}
        </span>
      </div>
      {friends.problem && <FriendTrouble problem={friends.problem} />}
      {friends.problem && link && <input className="fr-link" readOnly value={link} aria-label="Your friend link" onFocus={(e) => e.currentTarget.select()} />}
      {list.length > 0 && (
        <ul className="fr-list">
          {list.map((f) => (
            <FriendRow key={f.id} f={f} onOpen={() => onOpenOverlap(f.id)} onRemove={() => void friends.removeFriend(f.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}
