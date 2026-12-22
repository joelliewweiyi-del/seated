// Public table-drop alerts: the Supabase SQL (run in PGlite as the browser's anon role) and the radar's dispatcher.
// The SQL holds the caps that keep it small and the secret that keeps endpoints private; the dispatcher must push
// only on news (a free day read after the alert was set) and never lose an alert to a passing push failure.
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createSeatedApi, type SeatedApi } from '../src/server/seatedApiDev';
import { dispatchPublicAlerts, type PushMessage, type SendPush } from '../src/server/alerts';
import { Store } from '../src/server/db';
import type { Platform } from '../src/server/platforms/types';

const SECRET = 'radar-secret-for-tests-only-0123456789';
const DEVICE = 'device-token-aaaaaaaaaaaa';
const PUSH = { p_endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p_p256dh: 'BPkey', p_auth: 'authkey' };

let api: SeatedApi;
let today: string;
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

beforeEach(async () => {
  api = await createSeatedApi();
  await api.db.query(`insert into seated.radar_config values ('alerts_secret', decode($1, 'hex'))`, [createHash('sha256').update(SECRET).digest('hex')]);
  today = (await api.db.query<{ d: string }>(`select seated.today()::text d`)).rows[0]!.d;
});

async function ok<T = any>(fn: string, args: Record<string, unknown>, ip?: string): Promise<T> {
  const r = await api.rpc(fn, args, ip);
  if (r.status !== 200) throw new Error(`${fn}: ${JSON.stringify(r.body)}`);
  return r.body as T;
}
async function refused(fn: string, args: Record<string, unknown>, ip?: string): Promise<string> {
  const r = await api.rpc(fn, args, ip);
  expect(r.status).toBe(400);
  return (r.body as { message: string }).message;
}
const add = (o: Partial<Record<string, unknown>> = {}, ip?: string) =>
  api.rpc('add_alert', { p_device: DEVICE, p_restaurant: 'choux', p_date: plus(today, 3), p_party: 2, ...PUSH, ...o }, ip);
const count = async () => (await api.db.query<{ n: number }>(`select count(*)::int n from seated.alerts`)).rows[0]!.n;
/** Rows straight into the table (as the owner), to reach a cap without hundreds of calls. */
const fill = (n: number, date = plus(today, 1)) =>
  api.db.query(
    `insert into seated.alerts (restaurant_id, date, party, endpoint, p256dh, auth, device_hash, ip_hash)
     select 'r' || i, $2::date, 2, 'https://push.example/' || i, 'k', 'a', seated.sha('dev' || i), seated.sha('ip' || i) from generate_series(1, $1::int) i`,
    [n, date],
  );

describe('alerts in Supabase', () => {
  it('add, list and remove; the device sees ids and days, never push keys', async () => {
    const a = (await add()).body as Record<string, unknown>;
    expect(a).toMatchObject({ restaurantId: 'choux', date: plus(today, 3), party: 2 });
    const mine = await ok<any[]>('my_alerts', { p_device: DEVICE });
    expect(mine).toEqual([{ id: a.id, restaurantId: 'choux', date: plus(today, 3), party: 2 }]);
    expect(JSON.stringify(mine)).not.toMatch(/endpoint|p256dh|auth|fcm/);
    expect(await ok('my_alerts', { p_device: 'another-device-token-bbbb' })).toEqual([]);
    // The same alert again updates in place.
    await add({ p_endpoint: 'https://fcm.googleapis.com/fcm/send/new' });
    expect(await count()).toBe(1);
    expect(await ok('remove_alert', { p_device: DEVICE, p_restaurant: 'choux', p_date: plus(today, 3), p_party: 2 })).toBe(true);
    expect(await ok('my_alerts', { p_device: DEVICE })).toEqual([]);
  });

  it('checks every field', async () => {
    expect((await add({ p_restaurant: 'Bad Id!' })).status).toBe(400);
    expect((await add({ p_date: plus(today, -1) })).status).toBe(400);
    expect((await add({ p_date: plus(today, 66) })).status).toBe(400);
    expect((await add({ p_date: plus(today, 65) })).status).toBe(200);
    expect((await add({ p_party: 3 })).status).toBe(400);
    expect((await add({ p_endpoint: 'http://insecure.example/x' })).status).toBe(400);
    expect((await add({ p_endpoint: `https://x.example/${'a'.repeat(500)}` })).status).toBe(400);
    expect((await add({ p_device: 'short' })).status).toBe(400);
  });

  it('caps: 10 open alerts a device', async () => {
    for (let i = 0; i < 10; i++) expect((await add({ p_restaurant: `r${i}` })).status).toBe(200);
    expect(await refused('add_alert', { p_device: DEVICE, p_restaurant: 'r10', p_date: plus(today, 3), p_party: 2, ...PUSH })).toMatch(/10 alerts/);
  });

  it('caps: 30 new alerts a connection an hour', async () => {
    for (let i = 0; i < 30; i++) expect((await add({ p_device: `device-token-${String(i).padStart(12, '0')}` }, '7.7.7.7')).status).toBe(200);
    expect(await refused('add_alert', { p_device: 'device-token-zzzzzzzzzzzz', p_restaurant: 'choux', p_date: plus(today, 3), p_party: 2, ...PUSH }, '7.7.7.7')).toMatch(/Too many new alerts/);
    expect((await add({ p_device: 'device-token-zzzzzzzzzzzz' }, '6.6.6.6')).status).toBe(200);
  });

  it('caps: 300 open alerts in all, after expired ones are purged', async () => {
    await fill(300);
    expect((await add()).body).toMatchObject({ message: expect.stringMatching(/as many alerts/) });
    await api.db.query(`update seated.alerts set date = $1::date - 1 where restaurant_id = 'r1'`, [today]);
    expect((await add()).status).toBe(200); // the expired one went first
    expect(await count()).toBe(300);
  });

  it('the radar needs its secret; it gets endpoints and deletes what it pushed', async () => {
    await add();
    await fill(1, plus(today, -2)); // expired
    expect(await refused('radar_alerts', { p_secret: 'wrong' })).toBe('Wrong radar secret.');
    expect(await refused('radar_alerts', { p_secret: null })).toBe('Wrong radar secret.');
    const all = await ok<any[]>('radar_alerts', { p_secret: SECRET });
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ restaurantId: 'choux', endpoint: PUSH.p_endpoint, p256dh: 'BPkey', auth: 'authkey' });
    expect(all[0].createdAt).toBeTruthy();
    expect(await count()).toBe(1); // the expired row was purged
    expect(await refused('radar_alert_done', { p_secret: 'wrong', p_ids: [all[0].id] })).toBe('Wrong radar secret.');
    expect(await ok('radar_alert_done', { p_secret: SECRET, p_ids: [all[0].id] })).toBe(1);
    expect(await count()).toBe(0);
  });

  it('the browser role cannot read the alerts or the radar key', async () => {
    await add();
    for (const sql of ['select * from seated.alerts', 'select * from seated.radar_config', `select seated.radar_ok('x')`]) {
      await expect(
        api.db.transaction(async (tx) => {
          await tx.exec('set local role anon');
          await tx.query(sql);
        }),
      ).rejects.toThrow(/permission denied/);
    }
  });
});

describe('dispatchPublicAlerts', () => {
  const VAPID = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:test@example.com' };
  const DAY = '2026-12-30';
  const CREATED = '2026-12-22T10:00:00.000Z';
  const NOW = new Date('2026-12-22T12:00:00Z');

  function setup(alerts: Array<{ id: string; restaurantId: string; endpoint?: string; createdAt?: string }>) {
    const store = new Store(':memory:');
    store.seedRestaurants([
      { id: 'a', name: 'Bistro A', platform: 'fake', platformUid: 'a', website: null, city: 'Amsterdam', address: null },
      { id: 'b', name: 'Bistro B', platform: 'fake', platformUid: 'b', website: null, city: 'Amsterdam', address: null },
    ]);
    const platform = { bookingUrl: (_r: unknown, d: string, t: string, p: number) => `https://book.example/a?d=${d}&t=${t}&p=${p}` } as unknown as Platform;
    const done: string[][] = [];
    const calls: string[] = [];
    const api = async (fn: string, args: Record<string, unknown>) => {
      calls.push(fn);
      if (fn === 'radar_alerts') {
        expect(args.p_secret).toBe('s');
        return alerts.map((a) => ({ date: DAY, party: 2, p256dh: 'k', auth: 'x', endpoint: `https://push.example/${a.id}`, createdAt: CREATED, ...a }));
      }
      done.push(args.p_ids as string[]);
      return (args.p_ids as string[]).length;
    };
    const sent: Array<{ endpoint: string; msg: PushMessage }> = [];
    let fail: Record<string, number> = {};
    const sendPush: SendPush = async (sub, msg) => {
      const code = fail[sub.endpoint];
      if (code) throw Object.assign(new Error(`push ${code}`), { statusCode: code });
      sent.push({ endpoint: sub.endpoint, msg });
    };
    const run = () => dispatchPublicAlerts({ store, platforms: { fake: platform }, api, secret: 's', vapid: VAPID, sendPush, now: NOW });
    return { store, done, calls, sent, run, setFail: (f: Record<string, number>) => (fail = f) };
  }

  it('does nothing without a secret or VAPID keys', async () => {
    const { store, calls } = setup([{ id: '1', restaurantId: 'a' }]);
    for (const o of [{ secret: undefined, vapid: VAPID }, { secret: 's', vapid: null }, { secret: 's', vapid: { ...VAPID, privateKey: '' } }]) {
      expect(await dispatchPublicAlerts({ store, platforms: {}, api: async () => [], ...o })).toEqual({ fired: 0, gone: 0, failed: 0 });
    }
    expect(calls).toEqual([]);
  });

  it('pushes only an open day read after the alert was set, then deletes it', async () => {
    const { store, sent, done, run } = setup([{ id: '1', restaurantId: 'a' }, { id: '2', restaurantId: 'b' }]);
    // a: free, read after the alert. b: free, but read only before the alert was set (stale).
    store.saveDayStates('a', 2, '2026-12-22T11:00:00.000Z', [{ date: DAY, state: 'open', times: ['19:00', '21:30'] }], '2026-12-22');
    store.saveDayStates('b', 2, '2026-12-22T09:00:00.000Z', [{ date: DAY, state: 'open', times: ['20:00'] }], '2026-12-22');
    expect(await run()).toEqual({ fired: 1, gone: 0, failed: 0 });
    expect(sent).toEqual([
      {
        endpoint: 'https://push.example/1',
        msg: { title: 'Table open: Bistro A', body: 'Wed 30 Dec (19:00, 21:30), for 2. Tap to book', url: 'https://book.example/a?d=2026-12-30&t=19:00&p=2' },
      },
    ]);
    expect(done).toEqual([['1']]);
  });

  it('a full day, another party size or another day pushes nothing', async () => {
    const { store, sent, done, run } = setup([{ id: '1', restaurantId: 'a' }, { id: '2', restaurantId: 'b', party: 4 } as never]);
    store.saveDayStates('a', 2, '2026-12-22T11:00:00.000Z', [{ date: DAY, state: 'full', times: null }, { date: '2026-12-31', state: 'open', times: ['19:00'] }], '2026-12-22');
    store.saveDayStates('b', 2, '2026-12-22T11:00:00.000Z', [{ date: DAY, state: 'open', times: ['19:00'] }], '2026-12-22');
    expect(await run()).toEqual({ fired: 0, gone: 0, failed: 0 });
    expect(sent).toEqual([]);
    expect(done).toEqual([]);
  });

  it('deletes a subscription that is gone (404, 410) and keeps one that failed for now (500)', async () => {
    const { store, done, run, setFail } = setup([{ id: '1', restaurantId: 'a' }, { id: '2', restaurantId: 'a' }, { id: '3', restaurantId: 'a' }]);
    store.saveDayStates('a', 2, '2026-12-22T11:00:00.000Z', [{ date: DAY, state: 'open', times: ['19:00'] }], '2026-12-22');
    setFail({ 'https://push.example/1': 410, 'https://push.example/2': 500, 'https://push.example/3': 404 });
    expect(await run()).toEqual({ fired: 0, gone: 2, failed: 1 });
    expect(done).toEqual([['1', '3']]);
  });

  it('runs end to end against the SQL: a fired alert is gone from Supabase', async () => {
    const created = (await add({ p_restaurant: 'a', p_date: plus(today, 2) })).body as { id: string };
    const store = new Store(':memory:');
    store.seedRestaurants([{ id: 'a', name: 'Bistro A', platform: 'none', platformUid: null, website: null, city: 'Amsterdam', address: null }]);
    store.saveDayStates('a', 2, new Date(Date.now() + 60_000).toISOString(), [{ date: plus(today, 2), state: 'open', times: null }], today);
    const sent: PushMessage[] = [];
    const call = async (fn: string, args: Record<string, unknown>) => ok(fn, args);
    const r = await dispatchPublicAlerts({ store, platforms: {}, api: call, secret: SECRET, vapid: VAPID, sendPush: async (_s, m) => void sent.push(m) });
    expect(r.fired).toBe(1);
    expect(sent[0]!.url).toBe(`https://seated.food/?r=a&date=${plus(today, 2)}`);
    expect(await ok('my_alerts', { p_device: DEVICE })).toEqual([]);
    expect(created.id).toBeTruthy();
  });
});
