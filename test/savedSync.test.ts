import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type SavedPlaceRow } from '../src/map/api';
import type { MapRestaurant } from '../src/map/data';
import { change, cleanNote, createSavedSync, markOf, mergeServer, parseSaved, SAVED_KEY, type PlaceMark, type SavedStore, type StoredSaved } from '../src/map/saved';
import { BeenButton, TipInput } from '../src/map/SavedUi';
import type { You } from '../src/map/you';

// Your list was on one device only. Now it follows your character, and your friends read it: a tap must never be lost
// offline, and one character's list must never end up on another's.

const row = (id: string, o: Partial<SavedPlaceRow> = {}): SavedPlaceRow => ({ id, saved: true, been: false, note: '', savedAt: '2026-12-01T12:00:00Z', ...o });
const stored = (o: Partial<StoredSaved> = {}): StoredSaved => ({ ids: [], owner: null, meta: {}, queue: {}, ...o });
const mark = (saved: boolean, been = false, note = ''): PlaceMark => ({ saved, been, note });

function box(first?: object) {
  const m = new Map<string, string>(first ? [[SAVED_KEY, JSON.stringify(first)]] : []);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), read: () => JSON.parse(m.get(SAVED_KEY) ?? 'null') as StoredSaved };
}

const offline = () => new ApiError('Seated could not reach its server.', 'Check your connection and try again.');
const refused = (message: string) => new ApiError(message, 'Take a place off your list first.', true);

/** save_place and get_me as the store sees them: what the server holds, every call, and a way to make a call fail. */
function server(rows: SavedPlaceRow[] = []) {
  const s = {
    places: new Map<string, PlaceMark>(rows.map((r) => [r.id, mark(r.saved, r.been, r.note)])),
    calls: [] as string[],
    fail: null as null | ((fn: string, id: string) => unknown),
    call: async (fn: string, a: Record<string, unknown>) => {
      const id = String(a.p_restaurant ?? '');
      s.calls.push(fn === 'save_place' ? `${id}:${a.p_saved ? 's' : '-'}${a.p_been ? 'b' : '-'}${a.p_note ? `:${a.p_note}` : ''}` : fn);
      await Promise.resolve();
      const e = s.fail?.(fn, id);
      if (e) throw e;
      if (fn !== 'save_place') return {};
      if (!a.p_saved && !a.p_been) s.places.delete(id);
      else s.places.set(id, mark(!!a.p_saved, !!a.p_been, String(a.p_note)));
      return null;
    },
  };
  return s;
}
const make = (storage: ReturnType<typeof box>, srv: ReturnType<typeof server>) => createSavedSync(storage, srv.call as never);
const settle = () => new Promise((r) => setTimeout(r, 0));

const va = vi.fn();
beforeEach(() => vi.stubGlobal('window', { va }));
afterEach(() => {
  va.mockReset();
  vi.unstubAllGlobals();
});
const tracked = () => va.mock.calls.map(([, e]) => e as { name: string; data?: object });

describe('what this device remembers', () => {
  it('reads a list from before the sync', () => {
    expect(parseSaved('{"ids":["kid","klepel"]}')).toEqual(stored({ ids: ['kid', 'klepel'] }));
  });

  it('starts empty on nothing or on something unreadable', () => {
    for (const raw of [null, '', '{', '[]', '{"ids":"kid","meta":[],"queue":3,"owner":7}']) expect(parseSaved(raw)).toEqual(stored());
  });

  it('keeps the ids where the e2e tests and an older page read them', () => {
    const b = box();
    make(b, server()).toggleSaved('kid');
    expect(b.read().ids).toEqual(['kid']);
  });
});

describe('case 1: no character', () => {
  it('keeps list, been and tip on this device, unstamped, and calls nothing', async () => {
    const b = box({ ids: ['klepel'] });
    const srv = server();
    const s = make(b, srv);
    await s.session(null, null, null);
    s.toggleSaved('kid');
    s.toggleBeen('kid');
    s.setNote('kid', 'Sit at the bar');
    await settle();
    expect(b.read()).toEqual(stored({ ids: ['kid', 'klepel'], meta: { kid: { been: true, note: 'Sit at the bar' } } }));
    expect(srv.calls).toEqual([]);
  });
});

describe('case 2: a list that was never synced meets a character', () => {
  it('joins both lists, sends only what the server lacks, and stamps the list', async () => {
    const b = box({ ids: ['new', 'both', 'old'], meta: { ate: { been: true, note: '' } } });
    const rows = [row('both'), row('there', { been: true, note: 'Duck' })];
    const srv = server(rows);
    const s = make(b, srv);
    await s.session('KEY', 'me', rows);
    expect(b.read()).toEqual(stored({ ids: ['new', 'both', 'old', 'there'], owner: 'me', meta: { ate: { been: true, note: '' }, there: { been: true, note: 'Duck' } } }));
    expect(srv.calls.sort()).toEqual(['ate:-b', 'new:s-', 'old:s-']);
    expect([...srv.places.keys()].sort()).toEqual(['ate', 'both', 'new', 'old', 'there']);
  });

  // The server dates a place when it arrives and gives the newest first: sent the other way round, your list flips.
  it('sends the oldest first, so the order survives the next load', () => {
    expect(Object.keys(mergeServer(stored({ ids: ['c', 'b', 'a'] }), 'me', []).queue)).toEqual(['a', 'b', 'c']);
  });

  it('joins the marks of a place both know; the tip friends already read stays', () => {
    const next = mergeServer(stored({ ids: ['kid'], meta: { kid: { been: false, note: 'mine' } } }), 'me', [row('kid', { saved: false, been: true, note: 'theirs' })]);
    expect(markOf(next, 'kid')).toEqual(mark(true, true, 'theirs'));
    expect(next.queue).toEqual({ kid: mark(true, true, 'theirs') });
  });

  it('waits until the server list is read', async () => {
    const b = box({ ids: ['kid'] });
    const srv = server();
    const s = make(b, srv);
    await s.session('KEY', null, null);
    await s.session('KEY', 'me', null);
    expect(srv.calls).toEqual([]);
    expect(parseSaved(JSON.stringify(b.read())).owner).toBeNull();
  });
});

describe('case 3: the same character again', () => {
  it('takes the server list, also what another device took off', async () => {
    const b = box(stored({ ids: ['gone', 'kid'], owner: 'me', meta: { gone: { been: false, note: 'x' } } }));
    const srv = server();
    await make(b, srv).session('KEY', 'me', [row('klepel'), row('kid')]);
    expect(b.read()).toEqual(stored({ ids: ['klepel', 'kid'], owner: 'me' }));
    expect(srv.calls).toEqual([]);
  });

  it('sends the waiting changes and keeps them over the older answer', async () => {
    const rows = [row('off'), row('kid')];
    const b = box(stored({ ids: ['add', 'kid'], owner: 'me', queue: { off: mark(false), add: mark(true, true, 'Crab toast') } }));
    const srv = server(rows);
    await make(b, srv).session('KEY', 'me', rows);
    expect(srv.calls).toEqual(['off:--', 'add:sb:Crab toast']);
    expect(b.read()).toEqual(stored({ ids: ['add', 'kid'], owner: 'me', meta: { add: { been: true, note: 'Crab toast' } } }));
    expect([...srv.places.keys()].sort()).toEqual(['add', 'kid']);
  });

  // While get_me is under way the key is known but the character is not: a tap then must outlive the answer.
  it('keeps a tap made while the character was still loading', async () => {
    const b = box(stored({ ids: ['kid'], owner: 'me' }));
    const srv = server([row('kid')]);
    const s = make(b, srv);
    await s.session('KEY', null, null);
    s.toggleSaved('klepel');
    expect(srv.calls).toEqual([]);
    await s.session('KEY', 'me', [row('kid')]);
    expect(s.get().state.ids).toEqual(['klepel', 'kid']);
    expect(srv.places.has('klepel')).toBe(true);
  });

  it('does not take the same old answer twice', async () => {
    const rows = [row('kid')];
    const s = make(box(stored({ ids: ['kid'], owner: 'me' })), server(rows));
    await s.session('KEY', 'me', rows);
    s.toggleSaved('klepel');
    await settle();
    await s.session('KEY', 'me', rows);
    expect(s.get().state.ids).toEqual(['klepel', 'kid']);
  });

  it('keeps the same ids array when nothing on the list changed, so the map does not redraw', () => {
    const s = stored({ ids: ['kid', 'klepel'], owner: 'me' });
    expect(mergeServer(s, 'me', [row('kid'), row('klepel')]).ids).toBe(s.ids);
    expect(change(s, 'kid', mark(true, true, 'Duck')).ids).toBe(s.ids);
  });
});

describe('case 4: another character on this device', () => {
  it('replaces the list, drops the queue, and sends nothing of the first character', async () => {
    const b = box(stored({ ids: ['hers'], owner: 'ana', meta: { hers: { been: true, note: 'secret' } }, queue: { hers: mark(true, true, 'secret') } }));
    const srv = server();
    await make(b, srv).session('KEY2', 'bo', [row('his')]);
    expect(b.read()).toEqual(stored({ ids: ['his'], owner: 'bo' }));
    expect(srv.calls).toEqual([]);
  });

  it('an answer still under way for the first character changes nothing for the second', async () => {
    const srv = server();
    const s = make(box(stored({ owner: 'ana' })), srv);
    await s.session('KEY', 'ana', []);
    srv.fail = () => offline();
    s.toggleSaved('kid');
    await s.session('KEY2', 'bo', [row('his')]);
    await settle();
    expect(s.get()).toMatchObject({ busy: false, problem: null, state: { ids: ['his'], owner: 'bo', queue: {} } });
  });
});

describe('case 5: offline and refused', () => {
  const signedIn = async (rows: SavedPlaceRow[] = []) => {
    const b = box(stored({ owner: 'me', ids: rows.map((r) => r.id) }));
    const srv = server(rows);
    const s = make(b, srv);
    await s.session('KEY', 'me', rows);
    return { b, srv, s };
  };

  it('shows the change at once, keeps it for later, says so, and sends it when back online', async () => {
    const { b, srv, s } = await signedIn();
    srv.fail = () => offline();
    s.toggleSaved('kid');
    expect(s.get().state.ids).toEqual(['kid']);
    await settle();
    expect(b.read().queue).toEqual({ kid: mark(true) });
    expect(s.get().busy).toBe(false);
    expect(s.get().problem?.hint).toMatch(/kept on this device/);

    srv.fail = null;
    await s.flush(); // the `online` event
    expect(srv.places.get('kid')).toEqual(mark(true));
    expect(b.read().queue).toEqual({});
    expect(s.get().problem).toBeNull();
  });

  it('survives a reload while offline', async () => {
    const { b, srv, s } = await signedIn([row('klepel')]);
    srv.fail = () => offline();
    s.toggleSaved('klepel');
    await settle();
    srv.fail = null;
    await make(b, srv).session('KEY', 'me', [row('klepel')]);
    expect(srv.places.size).toBe(0);
    expect(b.read().ids).toEqual([]);
  });

  it('sends one at a time and ends on your last tap', async () => {
    const { srv, s } = await signedIn();
    s.toggleSaved('kid');
    s.toggleSaved('kid');
    s.toggleSaved('kid');
    s.toggleBeen('kid');
    await settle();
    expect(srv.calls).toEqual(['kid:s-', 'kid:sb']);
    expect(srv.places.get('kid')).toEqual(mark(true, true));
  });

  it('drops a refused change, says why, and still sends the others', async () => {
    const { b, srv, s } = await signedIn();
    srv.fail = (_fn, id) => (id === 'r301' ? refused('You can save at most 300 places.') : null);
    s.setIds(['kid', 'r301']);
    await settle();
    expect(srv.calls).toEqual(['r301:s-', 'kid:s-']);
    expect(b.read().queue).toEqual({});
    expect(s.get().problem).toEqual({ message: 'You can save at most 300 places.', hint: 'Take a place off your list first.' });
  });
});

describe('case 6: signing out', () => {
  const before = stored({ ids: ['kid'], owner: 'me', meta: { kid: { been: true, note: 'Duck' } } });
  const rows = [row('kid', { been: true, note: 'Duck' })];

  it('keeps list, tips and stamp on the device', async () => {
    const b = box(before);
    const s = make(b, server(rows));
    await s.session('KEY', 'me', rows);
    await s.session(null, null, null);
    expect(b.read()).toEqual(before);
  });

  it('keeps what you change signed out for when the same character is back', async () => {
    const srv = server(rows);
    const s = make(box(before), srv);
    await s.session('KEY', 'me', rows);
    await s.session(null, null, null);
    s.toggleSaved('klepel');
    await settle();
    expect(srv.calls).toEqual(['get_me']);
    await s.session('KEY', 'me', [...rows]);
    expect(srv.places.has('klepel')).toBe(true);
    expect(s.get().state.ids).toEqual(['klepel', 'kid']);
  });

  // Delete takes the character's places off the server too: this device then has the only copy left.
  it('a deleted character gives up the list, so the next one takes it over', async () => {
    const srv = server(rows);
    const s = make(box(before), srv);
    await s.session('KEY', 'me', rows);
    srv.fail = (fn) => (fn === 'get_me' ? refused('No character has this key.') : null);
    srv.places.clear();
    await s.session(null, null, null);
    expect(s.get().state).toEqual({ ...before, owner: null });
    await s.session('KEY2', 'next', []);
    expect(s.get().state).toEqual({ ...before, owner: 'next' });
    expect(srv.places.get('kid')).toEqual(mark(true, true, 'Duck'));
  });

  it('keeps the stamp when it cannot ask', async () => {
    const srv = server(rows);
    const s = make(box(before), srv);
    await s.session('KEY', 'me', rows);
    srv.fail = () => offline();
    await s.session(null, null, null);
    expect(s.get().state.owner).toBe('me');
  });
});

describe('the whole list at once (setIds)', () => {
  it('sends only what was added or taken off, and keeps the order given', async () => {
    const rows = [row('a'), row('b', { been: true }), row('c')];
    const b = box(stored({ ids: ['a', 'b', 'c'], owner: 'me', meta: { b: { been: true, note: '' } } }));
    const srv = server(rows);
    const s = make(b, srv);
    await s.session('KEY', 'me', rows);
    s.setIds(['e', 'd', 'c', 'a']);
    await settle();
    expect(srv.calls.sort()).toEqual(['b:-b', 'd:s-', 'e:s-']); // b is off the list; that you ate there stays
    expect(b.read().ids).toEqual(['e', 'd', 'c', 'a']);
  });

  it('a new order alone sends nothing', async () => {
    const rows = [row('a'), row('b')];
    const srv = server(rows);
    const s = make(box(stored({ ids: ['a', 'b'], owner: 'me' })), srv);
    await s.session('KEY', 'me', rows);
    s.setIds(['b', 'a']);
    await settle();
    expect(s.get().state.ids).toEqual(['b', 'a']);
    expect(srv.calls).toEqual([]);
  });
});

describe('been and tips', () => {
  it('✓ flips, and counts each flip', () => {
    const s = make(box(), server());
    s.toggleBeen('kid');
    expect(markOf(s.get().state, 'kid').been).toBe(true);
    s.toggleBeen('kid');
    expect(s.get().state.meta).toEqual({});
    expect(tracked()).toEqual([
      { name: 'place_been', data: { id: 'kid', been: true } },
      { name: 'place_been', data: { id: 'kid', been: false } },
    ]);
  });

  it('cleans a tip as the server does and stops at 60 characters', () => {
    expect(cleanNote('  Sit\u0007 at\tthe\n\n bar \u0000')).toBe('Sit at the bar');
    expect(cleanNote('x'.repeat(80))).toBe('x'.repeat(60));
    expect(cleanNote(`${'x'.repeat(59)} yz`)).toBe('x'.repeat(59));
    expect([...cleanNote('🦀'.repeat(70))]).toHaveLength(60); // the server counts characters, and half an emoji is none
  });

  it('counts a new tip, not a cleared or unchanged one, and never what it says', () => {
    const s = make(box({ ids: ['kid'] }), server());
    s.setNote('kid', ' Duck ');
    s.setNote('kid', 'Duck');
    s.setNote('kid', '');
    expect(tracked()).toEqual([{ name: 'place_tip', data: { id: 'kid' } }]);
    expect(s.get().state.meta).toEqual({});
  });

  it('a tip needs a place you saved or ate at, and goes when the place goes', () => {
    const s = make(box(), server());
    s.setNote('kid', 'Duck');
    expect(s.get().state).toEqual(stored());
    s.toggleSaved('kid');
    s.setNote('kid', 'Duck');
    s.toggleSaved('kid');
    expect(s.get().state).toEqual(stored());
  });
});

describe('the controls on the card', () => {
  const r = { id: 'kid', name: 'KID' } as MapRestaurant;
  const withAccount = { account: { id: 'me' } } as You;
  const stranger = { account: null } as You;
  const saved = (m: PlaceMark, o: Partial<SavedStore> = {}) => ({ ids: m.saved ? ['kid'] : [], beenOf: () => m.been, noteOf: () => m.note, setNote: () => {}, busy: false, problem: null, ...o }) as SavedStore;
  const html = (C: typeof BeenButton | typeof TipInput, m: PlaceMark, you: You, o?: Partial<SavedStore>) => renderToStaticMarkup(createElement(C, { r, saved: saved(m, o), you }));

  it('a visitor without a character sees nothing new, also with places saved on the device', () => {
    expect(html(BeenButton, mark(true, true, 'Duck'), stranger)).toBe('');
    expect(html(TipInput, mark(true, true, 'Duck'), stranger)).toBe('');
  });

  it('✓ says whether you have been', () => {
    expect(html(BeenButton, mark(false), withAccount)).toMatch(/aria-pressed="false".*aria-label="Mark KID as been"/);
    expect(html(BeenButton, mark(false, true), withAccount)).toMatch(/been-btn on".*aria-pressed="true".*aria-label="Been to KID"/);
  });

  it('the tip field shows only for a place you saved or ate at', () => {
    expect(html(TipInput, mark(false), withAccount)).toBe('');
    expect(html(TipInput, mark(true), withAccount)).toContain('maxLength="60"');
    expect(html(TipInput, mark(false, true, 'Duck'), withAccount)).toMatch(/value="Duck".*Clear your tip/);
  });

  it('says what went wrong and what happens next', () => {
    expect(html(TipInput, mark(true), withAccount, { problem: { message: 'Not sent.', hint: 'Nothing to do.' } })).toMatch(/role="status">Not sent. Nothing to do.</);
  });
});
