// Shareable dinner plans (supabase/schema.sql, Track 3), run in PGlite as the browser's "anon" role. These hold the
// lines that make a link-only vote fair: a vote counts per device, not per connection (friends share one Wi-Fi), only
// counts leave the database, a vote goes only to a place in the plan, and an ended plan takes no votes.
import { beforeEach, describe, expect, it } from 'vitest';
import { createSeatedApi, type SeatedApi } from '../src/server/seatedApiDev';
import { localDate } from '../src/server/time';

let api: SeatedApi;
beforeEach(async () => {
  api = await createSeatedApi();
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
const today = () => localDate(new Date()); // an Amsterdam day, as seated.today() reads it
const plan = (places = ['klepel', 'kid', 'bacalar'], ip?: string) => ok('create_plan', { p_places: places, p_day: today(), p_time_window: '19:00-21:00', p_party: 4, p_title: ' Friday   dinner ' }, ip);
const ANA = 'ana-device-0123456789abcdef';
const BO = 'bo-device-fedcba9876543210';

describe('create_plan', () => {
  it('makes an 8-character link id and returns the plan with no votes', async () => {
    const p = await plan();
    expect(p.id).toMatch(/^[0-9a-hjkmnp-tv-z]{8}$/);
    expect(p).toMatchObject({ title: 'Friday dinner', day: today(), timeWindow: '19:00-21:00', party: 4, places: ['klepel', 'kid', 'bacalar'], votes: {}, myVotes: [] });
    const stored = await api.db.query<{ n: number }>(`select count(*)::int n from seated.plans where expires_at = (day + 2)::timestamp at time zone 'UTC'`);
    expect(stored.rows[0]!.n).toBe(1);
  });

  it('holds 2 to 5 Seated restaurant ids, without repeats', async () => {
    expect(await refused('create_plan', { p_places: ['klepel'], p_day: today() })).toMatch(/2 to 5/);
    expect(await refused('create_plan', { p_places: ['klepel', 'klepel'], p_day: today() })).toMatch(/2 to 5/);
    expect(await refused('create_plan', { p_places: ['a', 'b', 'c', 'd', 'e', 'f'], p_day: today() })).toMatch(/2 to 5/);
    expect(await refused('create_plan', { p_places: ['klepel', '<script>'], p_day: today() })).toMatch(/Seated restaurant ids/);
    expect((await ok('create_plan', { p_places: ['a', 'b', 'c', 'd', 'e'], p_day: today() })).places).toHaveLength(5);
  });

  it('refuses a past day, a party other than 2 or 4 and a malformed time window', async () => {
    expect(await refused('create_plan', { p_places: ['a', 'b'], p_day: '2020-01-01' })).toMatch(/from today on/);
    expect(await refused('create_plan', { p_places: ['a', 'b'], p_day: today(), p_party: 3 })).toMatch(/2 or 4/);
    expect(await refused('create_plan', { p_places: ['a', 'b'], p_day: today(), p_time_window: '7pm' })).toMatch(/HH:mm/);
  });

  it('one connection makes at most 20 plans an hour', async () => {
    for (let i = 0; i < 20; i++) await plan(undefined, '9.9.9.9');
    expect(await refused('create_plan', { p_places: ['a', 'b'], p_day: today() }, '9.9.9.9')).toMatch(/Too many new plans/);
    await plan(undefined, '8.8.8.8');
  });
});

describe('get_plan and toggle_plan_vote', () => {
  it('two devices on one connection count as two votes; toggling off takes one away', async () => {
    const { id } = await plan();
    await ok('toggle_plan_vote', { p_id: id, p_restaurant: 'kid', p_voter: ANA }, '1.1.1.1');
    const both = await ok('toggle_plan_vote', { p_id: id, p_restaurant: 'kid', p_voter: BO }, '1.1.1.1');
    expect(both).toEqual({ votes: { kid: 2 }, myVotes: ['kid'] });

    const off = await ok('toggle_plan_vote', { p_id: id, p_restaurant: 'kid', p_voter: ANA }, '1.1.1.1');
    expect(off).toEqual({ votes: { kid: 1 }, myVotes: [] });
    const last = await ok('toggle_plan_vote', { p_id: id, p_restaurant: 'kid', p_voter: BO });
    expect(last).toEqual({ votes: {}, myVotes: [] });
  });

  it('get_plan gives counts and this device\'s own votes, never who voted', async () => {
    const { id } = await plan();
    await ok('toggle_plan_vote', { p_id: id, p_restaurant: 'kid', p_voter: ANA });
    await ok('toggle_plan_vote', { p_id: id, p_restaurant: 'bacalar', p_voter: BO });
    const forAna = await ok('get_plan', { p_id: id, p_voter: ANA });
    expect(forAna.votes).toEqual({ kid: 1, bacalar: 1 });
    expect(forAna.myVotes).toEqual(['kid']);
    expect((await ok('get_plan', { p_id: id })).myVotes).toEqual([]);
    expect(JSON.stringify(forAna)).not.toContain(BO);
    // The device id is stored hashed only.
    const raw = await api.db.query<{ t: string }>(`select string_agg(row_to_json(v)::text, '') t from seated.plan_votes v`);
    expect(raw.rows[0]!.t).not.toContain(ANA);
  });

  it('refuses a place outside the plan, a missing voter id and an unknown plan', async () => {
    const { id } = await plan();
    expect(await refused('toggle_plan_vote', { p_id: id, p_restaurant: 'esra', p_voter: ANA })).toBe('This restaurant is not in the plan.');
    expect(await refused('toggle_plan_vote', { p_id: id, p_restaurant: 'kid', p_voter: 'short' })).toMatch(/voter id/);
    expect(await refused('get_plan', { p_id: 'zzzzzzzz' })).toBe('This plan does not exist.');
  });

  it('an ended plan cannot be read or voted on', async () => {
    const { id } = await plan();
    await api.db.query(`update seated.plans set expires_at = now() - interval '1 minute' where id = $1`, [id]);
    expect(await refused('get_plan', { p_id: id })).toBe('This plan has ended.');
    expect(await refused('toggle_plan_vote', { p_id: id, p_restaurant: 'kid', p_voter: ANA })).toBe('This plan has ended.');
  });

  it('the browser role cannot read the tables or call the helpers', async () => {
    await plan();
    for (const sql of ['select * from seated.plans', 'select * from seated.plan_votes', 'select seated.new_plan_id()']) {
      await expect(
        api.db.transaction(async (tx) => {
          await tx.exec('set local role anon');
          await tx.query(sql);
        }),
      ).rejects.toThrow(/permission denied/);
    }
  });
});
