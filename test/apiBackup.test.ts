// The nightly backup of the map's Supabase project (scripts/api-backup.ts) must bring everything back: characters
// (their key still opens them), lists, reports, friendships and saved places. Run in PGlite with the real supabase/schema.sql.
import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { createSeatedApi } from '../src/server/seatedApiDev';
import { DUMP_SQL, restoreSql, type Backup } from '../src/server/apiBackup';
import { localDate } from '../src/server/time';

async function ok<T = any>(api: Awaited<ReturnType<typeof createSeatedApi>>, fn: string, args: Record<string, unknown>, ip?: string): Promise<T> {
  const r = await api.rpc(fn, args, ip);
  if (r.status !== 200) throw new Error(`${fn}: ${JSON.stringify(r.body)}`);
  return r.body as T;
}

// The first project builds the Postgres template all others copy: setup, not part of any test's 5 s.
beforeAll(async () => void (await createSeatedApi()));

describe('Supabase backup', () => {
  it('a dump restored into an empty project gives back every character, list and report; the key still works', async () => {
    const src = await createSeatedApi();
    const { key } = await ok(src, 'create_account', { p_name: 'Ana', p_avatar: { hair: 2 }, p_answers: { night: 'date' }, p_profile: 'wine-wanderer' });
    const list = await ok(src, 'save_list', { p_key: key, p_title: 'Wine bars', p_places: ['vrr', 'bottleshop', 'nikotin'], p_public: true });
    await ok(src, 'report_list', { p_id: list.id }, '10.0.0.9');
    const dump = (await src.db.query<{ backup: Backup }>(DUMP_SQL)).rows[0]!.backup;
    expect(dump.accounts).toHaveLength(1);
    expect(dump.lists).toHaveLength(1);
    expect(dump.reports).toHaveLength(1);

    const dst = await createSeatedApi();
    await dst.db.exec(restoreSql(JSON.parse(JSON.stringify(dump)) as Backup));
    const me = await ok(dst, 'get_me', { p_key: key });
    expect(me.account).toMatchObject({ name: 'Ana', avatar: { hair: 2 }, profile: 'wine-wanderer' });
    expect(me.lists[0]).toMatchObject({ title: 'Wine bars', places: ['vrr', 'bottleshop', 'nikotin'], public: true });
    const again = (await dst.db.query<{ backup: Backup }>(DUMP_SQL)).rows[0]!.backup;
    expect({ ...again, at: null }).toEqual({ ...JSON.parse(JSON.stringify(dump)), at: null });

    // Restoring onto a live project only adds what was lost.
    await dst.db.exec(restoreSql(dump));
    expect((await dst.db.query<{ n: number }>('select count(*)::int n from seated.accounts')).rows[0]!.n).toBe(1);
  });

  it('version 2 brings back friendships, saved places and the friend link; "down to eat" is left out', async () => {
    const src = await createSeatedApi();
    const ana = (await ok(src, 'create_account', { p_name: 'Ana' })).key;
    const bo = (await ok(src, 'create_account', { p_name: 'Bo' })).key;
    const { code } = await ok(src, 'friend_link', { p_key: ana });
    await ok(src, 'add_friend', { p_key: bo, p_code: code });
    await ok(src, 'save_place', { p_key: ana, p_restaurant: 'klepel', p_been: true, p_note: "Ask for the chef's table" });
    await ok(src, 'save_place', { p_key: ana, p_restaurant: 'kid', p_saved: false, p_been: true });
    await ok(src, 'set_down', { p_key: ana, p_day: localDate(new Date()) });
    const before = await ok(src, 'get_friends', { p_key: bo });
    expect(before[0].down).toBe(localDate(new Date()));

    const dump = JSON.parse(JSON.stringify((await src.db.query<{ backup: Backup }>(DUMP_SQL)).rows[0]!.backup)) as Backup;
    expect(dump.v).toBe(2);
    expect(dump.friendships).toHaveLength(1);
    expect(dump.saved_places).toHaveLength(2);
    expect(dump).not.toHaveProperty('presence');

    const dst = await createSeatedApi();
    await dst.db.exec(restoreSql(dump));
    await dst.db.exec(restoreSql(dump)); // a second time adds nothing and does not fail
    expect(await ok(dst, 'get_friends', { p_key: bo })).toEqual([{ ...before[0], down: null }]);
    expect(await ok(dst, 'get_friends', { p_key: ana })).toMatchObject([{ name: 'Bo', places: [] }]);
    expect(await ok(dst, 'friend_link', { p_key: ana })).toEqual({ code }); // a link already shared still works
    const again = (await dst.db.query<{ backup: Backup }>(DUMP_SQL)).rows[0]!.backup;
    expect({ ...JSON.parse(JSON.stringify(again)), at: null }).toEqual({ ...dump, at: null });
  });

  it('a version 1 backup, written before friends existed, still restores', async () => {
    const key = 'ABCD-EFGH-JKMN-PQRS';
    const id = '11111111-1111-4111-8111-111111111111';
    const at = '2026-11-20T03:17:00+00:00';
    const v1: Backup = {
      v: 1,
      at,
      accounts: [{ id, key_hash: createHash('sha256').update(key.replaceAll('-', '')).digest('hex'), name: 'Ana', avatar: { hair: 2 }, answers: {}, profile: null, ip_hash: null, created_at: at, updated_at: at }],
      lists: [{ id: '22222222-2222-4222-8222-222222222222', owner: id, title: 'Wine bars', note: '', places: ['vrr'], public: false, hidden: false, created_at: at, updated_at: at }],
      reports: [{ list_id: '22222222-2222-4222-8222-222222222222', reporter: 'ab', created_at: at }],
    };
    const dst = await createSeatedApi();
    await dst.db.exec(restoreSql(v1));
    expect(await ok(dst, 'get_me', { p_key: key })).toMatchObject({ account: { id, name: 'Ana' }, lists: [{ title: 'Wine bars', places: ['vrr'] }], saved: [], down: null });
    expect(await ok(dst, 'get_friends', { p_key: key })).toEqual([]);
    expect((await ok(dst, 'friend_link', { p_key: key })).code).toHaveLength(12);
  });

  it('refuses a backup of an unknown version', () => {
    expect(() => restoreSql({ v: 3 } as unknown as Backup)).toThrow(/Unknown backup version/);
  });
});
