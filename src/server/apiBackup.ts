// Backups of the map's Supabase project (characters, lists, reports, friendships, saved places). The free plan keeps
// none (Joel's go, 15 Nov 2026), so the Mac mini keeps a nightly copy: scripts/api-backup.ts. One SQL statement reads
// everything as one JSON document; another puts such a document back. Both run the same in PGlite (test/apiBackup.test.ts).

/**
 * Every row of the five tables, as one JSON object. bytea columns travel as hex. Left out on purpose: seated.presence
 * ("down to eat" on a day that passes), the friend rate limit, and the alerts and plans, which expire.
 * Version 2 added friend_code, friendships and saved_places (Dec 2026).
 */
export const DUMP_SQL = `select json_build_object(
  'v', 2,
  'at', now(),
  'accounts', coalesce((select json_agg(json_build_object('id', id, 'key_hash', encode(key_hash, 'hex'), 'name', name,
    'avatar', avatar, 'answers', answers, 'profile', profile, 'ip_hash', encode(ip_hash, 'hex'),
    'friend_code', friend_code, 'created_at', created_at, 'updated_at', updated_at) order by created_at) from seated.accounts), '[]'),
  'lists', coalesce((select json_agg(row_to_json(l) order by l.created_at) from seated.lists l), '[]'),
  'reports', coalesce((select json_agg(json_build_object('list_id', list_id, 'reporter', encode(reporter, 'hex'),
    'created_at', created_at)) from seated.reports), '[]'),
  'friendships', coalesce((select json_agg(row_to_json(f) order by f.created_at, f.a, f.b) from seated.friendships f), '[]'),
  'saved_places', coalesce((select json_agg(row_to_json(s) order by s.account_id, s.restaurant_id) from seated.saved_places s), '[]')
) as backup`;

export interface Backup {
  v: 1 | 2;
  at: string;
  accounts: unknown[];
  lists: unknown[];
  reports: unknown[];
  /** From version 2. */
  friendships?: unknown[];
  saved_places?: unknown[];
}

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * Puts a backup back. Rows that exist are left as they are (on conflict do nothing), so restoring onto a live
 * project only adds what was lost. That includes what someone deleted since the backup: a list, a character, a
 * friend they removed. One transaction: it lands whole or not at all. A version 1 backup has no friends or saved places.
 */
export function restoreSql(b: Backup): string {
  if (b.v !== 1 && b.v !== 2) throw new Error(`Unknown backup version ${String(b.v)}: restore it with the version of this script that wrote it.`);
  const j = (x: unknown) => `${lit(JSON.stringify(x))}::json`;
  return `begin;
insert into seated.accounts (id, key_hash, name, avatar, answers, profile, ip_hash, friend_code, created_at, updated_at)
select id, decode(key_hash, 'hex'), name, avatar, answers, profile, decode(ip_hash, 'hex'), friend_code, created_at, updated_at
from json_to_recordset(${j(b.accounts)}) as x(id uuid, key_hash text, name text, avatar jsonb, answers jsonb, profile text,
  ip_hash text, friend_code text, created_at timestamptz, updated_at timestamptz)
on conflict do nothing;
insert into seated.lists (id, owner, title, note, places, public, hidden, created_at, updated_at)
select id, owner, title, note, places, public, hidden, created_at, updated_at
from json_to_recordset(${j(b.lists)}) as x(id uuid, owner uuid, title text, note text, places text[], public boolean,
  hidden boolean, created_at timestamptz, updated_at timestamptz)
on conflict do nothing;
insert into seated.reports (list_id, reporter, created_at)
select list_id, decode(reporter, 'hex'), created_at
from json_to_recordset(${j(b.reports)}) as x(list_id uuid, reporter text, created_at timestamptz)
on conflict do nothing;
insert into seated.friendships (a, b, created_at)
select a, b, created_at
from json_to_recordset(${j(b.friendships ?? [])}) as x(a uuid, b uuid, created_at timestamptz)
on conflict do nothing;
insert into seated.saved_places (account_id, restaurant_id, saved, been, note, saved_at, updated_at)
select account_id, restaurant_id, saved, been, note, saved_at, updated_at
from json_to_recordset(${j(b.saved_places ?? [])}) as x(account_id uuid, restaurant_id text, saved boolean, been boolean, note text,
  saved_at timestamptz, updated_at timestamptz)
on conflict do nothing;
commit;`;
}
