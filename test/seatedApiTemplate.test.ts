// Every PGlite project is now a copy of one template (src/server/seatedApiDev.ts). A copy must behave like a project
// built straight from supabase/schema.sql: same grants, same row-level security, and nothing shared between copies.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSeatedApi, type SeatedApi } from '../src/server/seatedApiDev';

let a: SeatedApi;
let b: SeatedApi;
let direct: PGlite;

beforeAll(async () => {
  [a, b] = await Promise.all([createSeatedApi(), createSeatedApi()]); // at once: both wait for the same template
  direct = await PGlite.create({ extensions: { pgcrypto } });
  await direct.exec(readFileSync('supabase/schema.sql', 'utf8'));
});

afterAll(async () => {
  await Promise.all([a?.db.close(), b?.db.close(), direct?.close()]);
});

async function character(api: SeatedApi, name: string, ip?: string): Promise<{ key: string; account: { id: string } }> {
  const r = await api.rpc('create_account', { p_name: name }, ip);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { key: string; account: { id: string } };
}

const accounts = async (api: SeatedApi) => (await api.db.query<{ n: number }>('select count(*)::int n from seated.accounts')).rows[0]!.n;

const FUNCTIONS = `
  select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as name,
         p.prosecdef as definer, md5(p.prosrc) as source, p.proconfig::text as config,
         has_function_privilege('anon', p.oid, 'execute') as anon,
         has_function_privilege('authenticated', p.oid, 'execute') as authenticated
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'seated') order by 1`;
const TABLES = `
  select c.relname::text as name, c.relrowsecurity as rls,
         has_table_privilege('anon', c.oid, 'select, insert, update, delete') as anon,
         has_table_privilege('authenticated', c.oid, 'select, insert, update, delete') as authenticated
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'seated' and c.relkind = 'r' order by 1`;
const CONSTRAINTS = `
  select c.conrelid::regclass::text || '.' || c.conname as name, pg_get_constraintdef(c.oid) as def
  from pg_constraint c join pg_namespace n on n.oid = c.connamespace
  where n.nspname = 'seated' order by 1`;
const INDEXES = `select indexname::text as name, indexdef as def from pg_indexes where schemaname = 'seated' order by 1`;

describe('a project copied from the template', () => {
  it.each([
    ['functions and their grants', FUNCTIONS],
    ['tables, row-level security and grants', TABLES],
    ['constraints', CONSTRAINTS],
    ['indexes', INDEXES],
  ])('has the same %s as one built straight from schema.sql', async (_name, sql) => {
    const expected = (await direct.query(sql)).rows;
    expect(expected.length).toBeGreaterThan(0);
    expect((await a.db.query(sql)).rows).toEqual(expected);
  });

  it('keeps every table closed to the public key', async () => {
    const tables = (await a.db.query<{ name: string; rls: boolean; anon: boolean; authenticated: boolean }>(TABLES)).rows;
    expect(tables.map((t) => t.name)).toContain('accounts');
    for (const t of tables) expect(t, t.name).toMatchObject({ rls: true, anon: false, authenticated: false });
    await expect(
      a.db.transaction(async (tx) => {
        await tx.exec('set local role anon');
        await tx.query('select * from seated.accounts');
      }),
    ).rejects.toThrow(/permission denied/);
  });

  it('shares no character with another copy, and a later copy starts empty', async () => {
    const [ana, bo] = await Promise.all([character(a, 'Ana'), character(b, 'Bo')]);
    expect(ana.key).not.toBe(bo.key); // a copied random state would hand out the same key twice
    expect(ana.account.id).not.toBe(bo.account.id);

    expect((await a.rpc('get_me', { p_key: ana.key })).status).toBe(200);
    expect(await b.rpc('get_me', { p_key: ana.key })).toMatchObject({ status: 400, body: { message: 'No character has this key.' } });
    expect(await a.rpc('get_me', { p_key: bo.key })).toMatchObject({ status: 400, body: { message: 'No character has this key.' } });

    const later = await createSeatedApi();
    expect(await accounts(later)).toBe(0);
    expect((await later.rpc('get_me', { p_key: ana.key })).status).toBe(400);
    await later.db.close();
  });

  it('counts the limit of 10 new characters an hour on its own', async () => {
    const ip = '9.9.9.9';
    for (let i = 0; i < 10; i++) await character(a, `Guest ${i}`, ip);
    expect((await a.rpc('create_account', { p_name: 'Guest 11' }, ip)).status).toBe(400);
    await character(b, 'Elsewhere', ip);
  });
});
