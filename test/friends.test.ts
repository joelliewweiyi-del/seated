// Friends, saved places and "down to eat" (supabase/schema.sql, Track 4), run in PGlite as the browser's "anon" role.
// These hold the lines that keep it private: only a mutual friend reads your places, a friend link opens a name and a
// face and nothing else, guessing codes stops at 20 an hour, and removing a friend closes the way back in.
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSeatedApi, type SeatedApi } from '../src/server/seatedApiDev';
import { addDays, localDate } from '../src/server/time';

let api: SeatedApi;
// One database for the file, emptied before each test: starting PGlite is most of the time a test takes.
beforeAll(async () => {
  api = await createSeatedApi();
});
beforeEach(async () => {
  await api.db.exec('truncate seated.accounts cascade');
});

async function ok<T = any>(fn: string, args: Record<string, unknown>, ip?: string): Promise<T> {
  const r = await api.rpc(fn, args, ip);
  if (r.status !== 200) throw new Error(`${fn}: ${JSON.stringify(r.body)}`);
  return r.body as T;
}
async function refused(fn: string, args: Record<string, unknown>, ip?: string): Promise<string> {
  const r = await api.rpc(fn, args, ip);
  expect(r.status).toBe(400);
  expect(r.body).toMatchObject({ code: 'P0001', hint: expect.stringMatching(/\w/) }); // every refusal says what to do next
  return (r.body as { message: string }).message;
}
const one = async <T = any>(sql: string, params: unknown[] = []) => (await api.db.query<T>(sql, params)).rows[0]!;
const day = (n: number) => addDays(localDate(new Date()), n); // an Amsterdam day, as seated.today() reads it

/** PGlite's clock counts whole milliseconds: without a pause two saves can carry the same time. */
const tick = () => new Promise((r) => setTimeout(r, 5));

interface Person {
  key: string;
  id: string;
  code: string;
}
async function person(name: string): Promise<Person> {
  const { key, account } = await ok('create_account', { p_name: name, p_avatar: { hair: 2 }, p_answers: { night: 'date' } });
  return { key, id: account.id, code: (await ok('friend_link', { p_key: key })).code };
}
const befriend = (a: Person, b: Person) => ok('add_friend', { p_key: a.key, p_code: b.code });
const friends = (p: Person) => ok<any[]>('get_friends', { p_key: p.key });
const WRONG = '000000000000';

/** Gives a character `n` friends straight in the database: the API allows 10 new characters an hour per connection. */
async function fill(p: Person, n: number) {
  await api.db.query(
    `with made as (insert into seated.accounts (key_hash, name) select seated.sha('crowd-' || $1::text || i), 'Crowd ' || i from generate_series(1, $2::int) i returning id)
     insert into seated.friendships (a, b) select least(id, $1::uuid), greatest(id, $1::uuid) from made`,
    [p.id, n],
  );
}

describe('friend link', () => {
  it('is made on the first ask, stays the same, and changes only when asked', async () => {
    const { key } = await ok('create_account', { p_name: 'Ana' });
    expect((await one('select friend_code from seated.accounts')).friend_code).toBeNull();
    const { code } = await ok('friend_link', { p_key: key });
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
    expect(await ok('friend_link', { p_key: key })).toEqual({ code });
    const next = (await ok('friend_link', { p_key: key, p_rotate: true })).code;
    expect(next).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
    expect(next).not.toBe(code);
    expect(await ok('friend_preview', { p_code: code })).toBeNull();
    expect(await ok('friend_preview', { p_code: next })).toMatchObject({ name: 'Ana' });
  });

  it('is not the account key, and the account answers do not carry it', async () => {
    const ana = await person('Ana');
    expect(await refused('get_me', { p_key: ana.code })).toBe('No character has this key.');
    expect(JSON.stringify(await ok('get_me', { p_key: ana.key }))).not.toContain(ana.code);
  });
});

describe('friend_preview', () => {
  it('gives a name and a face, nothing else', async () => {
    const ana = await person('Ana');
    await ok('save_place', { p_key: ana.key, p_restaurant: 'klepel', p_note: 'secret tip' });
    await ok('set_down', { p_key: ana.key, p_day: day(0) });
    const preview = await ok('friend_preview', { p_code: ana.code });
    expect(preview).toEqual({ name: 'Ana', avatar: { hair: 2 } });
    for (const k of ['id', 'key_hash', 'answers', 'lists', 'saved', 'places', 'down']) expect(k in preview).toBe(false);
  });

  it('a wrong, short, long or empty code gives null', async () => {
    const ana = await person('Ana');
    await ok('create_account', { p_name: 'No link yet' }); // friend_code is null: an empty code must not match it
    for (const c of [WRONG, ana.code.slice(0, 11), `${ana.code}0`, '', null]) expect(await ok('friend_preview', { p_code: c })).toBeNull();
  });

  it('forgives dashes, spaces, case, and O, I and L', async () => {
    const ana = await person('Ana');
    await api.db.query(`update seated.accounts set friend_code = 'A0B1C1D2E3F4' where id = $1`, [ana.id]);
    for (const typed of ['a0b1-c1d2-e3f4', ' aObI cLd2 e3f4 ', 'AoBlCiD2E3F4']) expect(await ok('friend_preview', { p_code: typed })).toMatchObject({ name: 'Ana' });
    const bo = await person('Bo');
    expect((await ok('add_friend', { p_key: bo.key, p_code: 'aobl-cid2-e3f4' })).friend.name).toBe('Ana');
  });
});

describe('add_friend', () => {
  it('makes both friends: each reads the other\'s places, tips and day', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    await ok('save_place', { p_key: ana.key, p_restaurant: 'klepel', p_saved: true, p_been: true, p_note: 'Sit at the bar' });
    await ok('save_place', { p_key: bo.key, p_restaurant: 'kid', p_saved: false, p_been: true });
    await ok('set_down', { p_key: ana.key, p_day: day(3) });

    const { friend } = await befriend(bo, ana);
    const seenByBo = { id: ana.id, name: 'Ana', avatar: { hair: 2 }, down: day(3), places: [{ id: 'klepel', saved: true, been: true, note: 'Sit at the bar', savedAt: expect.any(String) }] };
    expect(friend).toEqual(seenByBo);
    expect(await friends(bo)).toEqual([seenByBo]);
    expect(await friends(ana)).toEqual([{ id: bo.id, name: 'Bo', avatar: { hair: 2 }, down: null, places: [{ id: 'kid', saved: false, been: true, note: '', savedAt: null }] }]);
  });

  it('a stranger reads nothing, before and after others become friends', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    const cas = await person('Cas');
    await ok('save_place', { p_key: ana.key, p_restaurant: 'klepel' });
    for (const p of [ana, bo, cas]) expect(await friends(p)).toEqual([]);
    await befriend(ana, bo);
    await befriend(bo, cas); // a friend of a friend is still a stranger
    expect(await friends(cas)).toMatchObject([{ id: bo.id }]);
    expect(await friends(ana)).toMatchObject([{ id: bo.id }]);
    expect(await refused('get_friends', { p_key: ana.id })).toBe('No character has this key.');
  });

  it('the newest friend comes first', async () => {
    const ana = await person('Ana');
    for (const name of ['Bo', 'Cas', 'Dee']) {
      await befriend(ana, await person(name));
      await tick();
    }
    expect((await friends(ana)).map((f) => f.name)).toEqual(['Dee', 'Cas', 'Bo']);
  });

  it('adding again, from either side, gives the friend back and makes no second row', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    await befriend(ana, bo);
    expect((await befriend(ana, bo)).friend.id).toBe(bo.id);
    expect((await befriend(bo, ana)).friend.id).toBe(ana.id);
    expect((await one('select count(*)::int n from seated.friendships')).n).toBe(1);
  });

  it('refuses your own link', async () => {
    const ana = await person('Ana');
    expect(await refused('add_friend', { p_key: ana.key, p_code: ana.code })).toBe('That is your own friend link.');
    expect(await friends(ana)).toEqual([]);
  });

  it('a wrong code answers { friend: null } and counts; the 21st try in an hour is refused even with a right code', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    // Another address each time: the count is per character, so a new address does not help.
    for (let i = 0; i < 20; i++) {
      expect(await ok('add_friend', { p_key: ana.key, p_code: i % 2 ? WRONG : 'short' }, `10.0.0.${i}`)).toEqual({ friend: null });
      expect((await one('select friend_tries n from seated.accounts where id = $1', [ana.id])).n).toBe(i + 1);
    }
    expect(await refused('add_friend', { p_key: ana.key, p_code: bo.code }, '10.0.1.1')).toMatch(/Too many friend attempts/);
    expect(await friends(ana)).toEqual([]);
    // Someone else is not held back, and the hour passes.
    expect((await befriend(bo, await person('Cas'))).friend.name).toBe('Cas');
    await api.db.query(`update seated.accounts set friend_tries_since = now() - interval '61 minutes' where id = $1`, [ana.id]);
    expect((await befriend(ana, bo)).friend.id).toBe(bo.id);
    expect((await one('select friend_tries n from seated.accounts where id = $1', [ana.id])).n).toBe(1);
  });

  it('the 20th try still works with a right code', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    for (let i = 0; i < 19; i++) await ok('add_friend', { p_key: ana.key, p_code: WRONG });
    expect((await befriend(ana, bo)).friend.id).toBe(bo.id);
  });

  it('holds 50 friends on both sides', async () => {
    const full = await person('Full');
    const bo = await person('Bo');
    const cas = await person('Cas');
    await fill(full, 49);
    expect((await befriend(full, bo)).friend.id).toBe(bo.id); // the 50th
    expect(await refused('add_friend', { p_key: full.key, p_code: cas.code })).toBe('You already have 50 friends.');
    expect(await refused('add_friend', { p_key: cas.key, p_code: full.code })).toBe('This character already has 50 friends.');
    expect(await friends(full)).toHaveLength(50);
    expect(await friends(cas)).toEqual([]);
    expect((await befriend(full, bo)).friend.id).toBe(bo.id); // a friend already: the cap does not matter
  });
});

describe('remove_friend', () => {
  it('ends it for both sides and kills the old link; the new link works', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    const cas = await person('Cas');
    await befriend(bo, ana);
    await befriend(cas, ana);
    const r = await ok('remove_friend', { p_key: ana.key, p_friend: bo.id });
    expect(r).toEqual({ code: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{12}$/), removed: true });
    expect(r.code).not.toBe(ana.code);
    expect(await friends(bo)).toEqual([]);
    expect(await friends(ana)).toMatchObject([{ id: cas.id }]); // the other friend stays

    expect(await befriend(bo, ana)).toEqual({ friend: null });
    expect(await ok('friend_preview', { p_code: ana.code })).toBeNull();
    expect(await friends(bo)).toEqual([]);
    expect(await ok('friend_link', { p_key: ana.key })).toEqual({ code: r.code });
    expect((await ok('add_friend', { p_key: bo.key, p_code: r.code })).friend.id).toBe(ana.id);
  });

  it('cannot end a friendship between two others', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    const cas = await person('Cas');
    await befriend(ana, bo);
    expect(await ok('remove_friend', { p_key: cas.key, p_friend: ana.id })).toMatchObject({ removed: false });
    expect(await ok('remove_friend', { p_key: cas.key, p_friend: null })).toMatchObject({ removed: false });
    expect(await friends(ana)).toHaveLength(1);
  });
});

describe('save_place', () => {
  it('saves, edits and takes off a place; the date you saved it stays', async () => {
    const { key } = await person('Ana');
    const first = await ok('save_place', { p_key: key, p_restaurant: 'klepel' });
    expect(first).toEqual({ id: 'klepel', saved: true, been: false, note: '', savedAt: expect.any(String), updatedAt: expect.any(String) });
    await tick();
    const been = await ok('save_place', { p_key: key, p_restaurant: 'klepel', p_been: true, p_note: 'Duck' });
    expect(been).toMatchObject({ saved: true, been: true, note: 'Duck', savedAt: first.savedAt });
    expect(been.updatedAt).not.toBe(first.updatedAt);
    expect(await ok('save_place', { p_key: key, p_restaurant: 'klepel', p_saved: false, p_been: true })).toMatchObject({ saved: false, been: true, savedAt: null });
    expect((await ok('save_place', { p_key: key, p_restaurant: 'klepel' })).savedAt).not.toBe(first.savedAt); // saved anew
    expect(await ok('save_place', { p_key: key, p_restaurant: 'klepel', p_saved: false, p_been: false })).toBeNull();
    expect((await one('select count(*)::int n from seated.saved_places')).n).toBe(0);
    expect((await ok('get_me', { p_key: key })).saved).toEqual([]);
  });

  it('get_me gives your places, newest first, next to the account and lists it always gave', async () => {
    const { key } = await person('Ana');
    for (const r of ['klepel', 'kid', 'bacalar']) {
      await ok('save_place', { p_key: key, p_restaurant: r });
      await tick();
    }
    await ok('save_place', { p_key: key, p_restaurant: 'klepel', p_note: 'an edit does not move it up' });
    const me = await ok('get_me', { p_key: key });
    expect(Object.keys(me).sort()).toEqual(['account', 'down', 'lists', 'saved']);
    expect(me).toMatchObject({ account: { name: 'Ana' }, lists: [], down: null });
    expect(me.saved.map((s: { id: string }) => s.id)).toEqual(['bacalar', 'kid', 'klepel']);
    expect(Object.keys(me.saved[0]).sort()).toEqual(['been', 'id', 'note', 'saved', 'savedAt', 'updatedAt']);
  });

  it('a tip is one clean line of at most 60 characters', async () => {
    const { key } = await person('Ana');
    const tip = async (p_note: string) => (await ok('save_place', { p_key: key, p_restaurant: 'klepel', p_note })).note;
    expect(await tip('  Sit \u0007at\u001b the\u007f \u0001 bar  ')).toBe('Sit at the bar');
    expect(await tip('Line one\nline\ttwo')).toBe('Line one line two');
    expect(await tip('é'.repeat(60))).toHaveLength(60);
    expect(await tip(` ${'x'.repeat(60)}\n`)).toHaveLength(60); // counted after cleaning
    expect(await refused('save_place', { p_key: key, p_restaurant: 'klepel', p_note: 'x'.repeat(61) })).toMatch(/at most 60/);
  });

  it('takes Seated restaurant ids only', async () => {
    const { key } = await person('Ana');
    for (const r of ['Not An Id', '', null, '-klepel', '<script>', 'a'.repeat(50)]) expect(await refused('save_place', { p_key: key, p_restaurant: r })).toMatch(/Seated restaurants only/);
  });

  it('holds 300 places: the 301st is refused, an edit is not, and taking one off makes room', async () => {
    const ana = await person('Ana');
    await api.db.query(`insert into seated.saved_places (account_id, restaurant_id, saved, saved_at) select $1, 'r' || i, true, now() from generate_series(1, 299) i`, [ana.id]);
    await ok('save_place', { p_key: ana.key, p_restaurant: 'r300' });
    expect(await refused('save_place', { p_key: ana.key, p_restaurant: 'r301' })).toBe('You can save at most 300 places.');
    expect(await ok('save_place', { p_key: ana.key, p_restaurant: 'r1', p_note: 'still editable' })).toMatchObject({ note: 'still editable' });
    expect(await ok('save_place', { p_key: ana.key, p_restaurant: 'r2', p_saved: false })).toBeNull();
    expect(await ok('save_place', { p_key: ana.key, p_restaurant: 'r301' })).toMatchObject({ id: 'r301' });
  });
});

describe('set_down', () => {
  it('takes today up to 13 days ahead; one day at a time; null takes it back', async () => {
    const { key } = await person('Ana');
    for (const n of [0, 13]) {
      expect(await ok('set_down', { p_key: key, p_day: day(n) })).toEqual({ down: day(n) });
      expect((await ok('get_me', { p_key: key })).down).toBe(day(n));
    }
    for (const n of [-1, 14]) expect(await refused('set_down', { p_key: key, p_day: day(n) })).toBe('Pick a day within the next two weeks.');
    expect((await ok('get_me', { p_key: key })).down).toBe(day(13)); // a refused day changes nothing
    expect(await ok('set_down', { p_key: key, p_day: null })).toEqual({ down: null });
    expect((await ok('get_me', { p_key: key })).down).toBeNull();
    expect((await one('select count(*)::int n from seated.presence')).n).toBe(0);
  });

  it('a day that passed is never shown, to you or a friend', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    await befriend(ana, bo);
    await ok('set_down', { p_key: ana.key, p_day: day(0) });
    expect((await friends(bo))[0].down).toBe(day(0));
    await api.db.query(`update seated.presence set day = $1::date where account_id = $2`, [day(-1), ana.id]);
    expect((await friends(bo))[0].down).toBeNull();
    expect((await ok('get_me', { p_key: ana.key })).down).toBeNull();
  });
});

describe('delete_me', () => {
  it('takes the friendships, places and day along at once', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    await befriend(ana, bo);
    await ok('save_place', { p_key: ana.key, p_restaurant: 'klepel' });
    await ok('set_down', { p_key: ana.key, p_day: day(1) });
    expect(await friends(bo)).toHaveLength(1);
    expect(await ok('delete_me', { p_key: ana.key })).toBe(true);
    expect(await friends(bo)).toEqual([]);
    expect(await ok('friend_preview', { p_code: ana.code })).toBeNull();
    for (const t of ['friendships', 'saved_places', 'presence']) expect((await one(`select count(*)::int n from seated.${t}`)).n).toBe(0);
  });
});

describe('the browser role and the schema', () => {
  it('cannot read or write the new tables, nor call the private helpers', async () => {
    const ana = await person('Ana');
    const sqls = [
      'select * from seated.friendships',
      'select * from seated.saved_places',
      'select * from seated.presence',
      'select friend_code from seated.accounts',
      `insert into seated.friendships (a, b) values ('${ana.id}', gen_random_uuid())`,
      'select seated.new_friend_code()',
      `select seated.down_day('${ana.id}')`,
    ];
    for (const sql of sqls) {
      await expect(
        api.db.transaction(async (tx) => {
          await tx.exec('set local role anon');
          await tx.query(sql);
        }),
      ).rejects.toThrow(/permission denied/);
    }
    const rls = await one(`select count(*)::int n from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'seated' and c.relkind = 'r' and not c.relrowsecurity`);
    expect(rls.n).toBe(0);
  });

  it('every function refuses a wrong key', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ['friend_link', {}], ['add_friend', { p_code: WRONG }], ['remove_friend', { p_friend: null }], ['get_friends', {}],
      ['save_place', { p_restaurant: 'klepel' }], ['set_down', { p_day: day(0) }],
    ];
    for (const [fn, args] of calls) expect(await refused(fn, { p_key: 'AAAA-BBBB-CCCC-DDDD', ...args })).toBe('No character has this key.');
  });

  it('the schema can be applied again on a project in use: nothing is lost or doubled', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    await befriend(ana, bo);
    await ok('save_place', { p_key: ana.key, p_restaurant: 'klepel' });
    const shape = () => one(`select (select count(*)::int from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname = 'seated') constraints,
      (select count(*)::int from pg_indexes where schemaname = 'seated') indexes`);
    const before = [await shape(), await friends(bo)];
    await api.db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
    expect([await shape(), await friends(bo)]).toEqual(before);
    expect(await ok('friend_link', { p_key: ana.key })).toEqual({ code: ana.code });
  });
});
