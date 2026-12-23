-- Seated's small public backend: characters (accounts), their lists, and reports on community lists.
-- Supabase project "seated" (Joel AI org, eu-central-1). Applied by scripts/api-schema.ts; safe to run again.
--
-- The browser holds the project's public key, so it can call only the functions below (PostgREST RPC). Tables live
-- in the private schema "seated", which PostgREST does not expose, and have row-level security on with no policies.
-- An account is a random key that only its holder knows: we store its SHA-256, never the key, and no email.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists seated;

do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;

create table if not exists seated.accounts (
  id uuid primary key default gen_random_uuid(),
  key_hash bytea not null unique,
  name text not null check (char_length(name) between 2 and 24),
  avatar jsonb not null default '{}' check (jsonb_typeof(avatar) = 'object' and length(avatar::text) <= 400),
  answers jsonb not null default '{}' check (jsonb_typeof(answers) = 'object' and length(answers::text) <= 400),
  profile text check (profile is null or profile ~ '^[a-z-]{1,40}$'),
  ip_hash bytea,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists seated.lists (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references seated.accounts (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 60),
  note text not null default '' check (char_length(note) <= 200),
  places text[] not null default '{}' check (cardinality(places) <= 50),
  public boolean not null default false,
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists lists_owner on seated.lists (owner);
create index if not exists lists_community on seated.lists (updated_at desc) where public and not hidden;

create table if not exists seated.reports (
  list_id uuid not null references seated.lists (id) on delete cascade,
  reporter bytea not null,
  created_at timestamptz not null default now(),
  primary key (list_id, reporter)
);

alter table seated.accounts enable row level security;
alter table seated.lists enable row level security;
alter table seated.reports enable row level security;
revoke all on schema seated from public, anon, authenticated;
revoke all on all tables in schema seated from public, anon, authenticated;

-- Private helpers ---------------------------------------------------------------------------------------------------

create or replace function seated.sha(t text) returns bytea
language sql immutable set search_path = seated, extensions as $$
  select extensions.digest(t, 'sha256')
$$;

-- Keys are 16 characters of Crockford base32 (80 bits), shown as XXXX-XXXX-XXXX-XXXX. Typing is forgiving:
-- case, dashes and spaces are ignored, O reads as 0 and I or L as 1.
create or replace function seated.norm_key(k text) returns text
language sql immutable as $$
  select translate(regexp_replace(upper(coalesce(k, '')), '[^0-9A-Z]', '', 'g'), 'OIL', '011')
$$;

create or replace function seated.new_key() returns text
language plpgsql volatile set search_path = seated, extensions as $$
declare
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  b bytea := extensions.gen_random_bytes(16);
  k text := '';
begin
  for i in 0..15 loop
    k := k || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
    if i in (3, 7, 11) then k := k || '-'; end if;
  end loop;
  return k;
end $$;

create or replace function seated.me(p_key text) returns seated.accounts
language plpgsql stable set search_path = seated, extensions as $$
declare
  a seated.accounts;
begin
  select * into a from seated.accounts where key_hash = seated.sha(seated.norm_key(p_key));
  if not found then
    raise exception 'No character has this key.'
      using errcode = 'P0001', hint = 'Check the key for typos, or start a new character on this device.';
  end if;
  return a;
end $$;

-- The visitor's address, hashed with a fixed label, for rate limits and reports. The raw address is never stored.
create or replace function seated.client() returns bytea
language sql stable set search_path = seated, extensions as $$
  select seated.sha('seated-ip:' || coalesce(
    nullif(trim(split_part(coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ''), ',', 1)), ''),
    'unknown'))
$$;

create or replace function seated.clean_name(p text) returns text
language plpgsql immutable as $$
declare
  n text := regexp_replace(trim(coalesce(p, '')), '\s+', ' ', 'g');
begin
  if char_length(n) < 2 or char_length(n) > 24 or n !~ '^[[:alnum:] ._''-]+$' then
    raise exception 'A name needs 2 to 24 letters, digits, spaces, dots, dashes or apostrophes.'
      using errcode = 'P0001', hint = 'Pick another name.';
  end if;
  return n;
end $$;

create or replace function seated.clean_places(p text[]) returns text[]
language plpgsql immutable as $$
declare
  out_ text[] := '{}';
  x text;
begin
  foreach x in array coalesce(p, '{}') loop
    if x !~ '^[a-z0-9][a-z0-9-]{0,48}$' then
      raise exception 'A list holds Seated restaurant ids only.' using errcode = 'P0001', hint = 'Add restaurants from the map.';
    end if;
    if not x = any (out_) then out_ := out_ || x; end if;
  end loop;
  if cardinality(out_) > 50 then
    raise exception 'A list holds at most 50 restaurants.' using errcode = 'P0001', hint = 'Split it into two lists.';
  end if;
  return out_;
end $$;

create or replace function seated.small_object(p jsonb, what text) returns jsonb
language plpgsql immutable as $$
begin
  if p is null then return '{}'::jsonb; end if;
  if jsonb_typeof(p) <> 'object' or length(p::text) > 400 then
    raise exception '% is too large.', what using errcode = 'P0001', hint = 'Nothing to do: the page sends this itself.';
  end if;
  return p;
end $$;

create or replace function seated.account_json(a seated.accounts) returns json
language sql stable as $$
  select json_build_object('id', a.id, 'name', a.name, 'avatar', a.avatar, 'answers', a.answers, 'profile', a.profile,
    'createdAt', a.created_at)
$$;

create or replace function seated.list_json(l seated.lists) returns json
language sql stable set search_path = seated as $$
  select json_build_object('id', l.id, 'title', l.title, 'note', l.note, 'places', l.places, 'public', l.public,
    'hidden', l.hidden, 'updatedAt', l.updated_at,
    'by', (select json_build_object('name', a.name, 'avatar', a.avatar, 'profile', a.profile) from seated.accounts a where a.id = l.owner))
$$;

-- Public functions (the API) ------------------------------------------------------------------------------------------

create or replace function public.create_account(p_name text, p_avatar jsonb default '{}', p_answers jsonb default '{}', p_profile text default null)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  k text := seated.new_key();
  ip bytea := seated.client();
  a seated.accounts;
begin
  if (select count(*) from seated.accounts where ip_hash = ip and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'Too many new characters from this connection in the last hour.'
      using errcode = 'P0001', hint = 'Try again in an hour, or use the key of a character you already have.';
  end if;
  insert into seated.accounts (key_hash, name, avatar, answers, profile, ip_hash)
  values (seated.sha(seated.norm_key(k)), seated.clean_name(p_name), seated.small_object(p_avatar, 'The character'),
    seated.small_object(p_answers, 'The answers'), p_profile, ip)
  returning * into a;
  return json_build_object('key', k, 'account', seated.account_json(a));
end $$;

create or replace function public.get_me(p_key text)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  a seated.accounts := seated.me(p_key);
begin
  return json_build_object('account', seated.account_json(a),
    'lists', coalesce((select json_agg(seated.list_json(l) order by l.updated_at desc) from seated.lists l where l.owner = a.id), '[]'::json),
    'saved', coalesce((select json_agg(seated.saved_json(s) order by coalesce(s.saved_at, s.updated_at) desc, s.restaurant_id)
      from seated.saved_places s where s.account_id = a.id), '[]'::json),
    'down', seated.down_day(a.id));
end $$;

create or replace function public.update_me(p_key text, p_name text default null, p_avatar jsonb default null, p_answers jsonb default null, p_profile text default null)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  a seated.accounts := seated.me(p_key);
begin
  update seated.accounts set
    name = case when p_name is null then name else seated.clean_name(p_name) end,
    avatar = case when p_avatar is null then avatar else seated.small_object(p_avatar, 'The character') end,
    answers = case when p_answers is null then answers else seated.small_object(p_answers, 'The answers') end,
    profile = coalesce(p_profile, profile),
    updated_at = now()
  where id = a.id
  returning * into a;
  return seated.account_json(a);
end $$;

create or replace function public.delete_me(p_key text)
returns boolean language plpgsql security definer set search_path = seated, extensions as $$
declare
  a seated.accounts := seated.me(p_key);
begin
  delete from seated.accounts where id = a.id;
  return true;
end $$;

create or replace function public.save_list(p_key text, p_id uuid default null, p_title text default null, p_note text default '',
  p_places text[] default '{}', p_public boolean default false)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  a seated.accounts := seated.me(p_key);
  l seated.lists;
  t text := regexp_replace(trim(coalesce(p_title, '')), '\s+', ' ', 'g');
begin
  if char_length(t) < 1 or char_length(t) > 60 then
    raise exception 'A list needs a name of 1 to 60 characters.' using errcode = 'P0001', hint = 'Give the list a shorter name.';
  end if;
  if char_length(coalesce(p_note, '')) > 200 then
    raise exception 'A note holds at most 200 characters.' using errcode = 'P0001', hint = 'Shorten the note.';
  end if;
  if p_id is null then
    if (select count(*) from seated.lists where owner = a.id) >= 20 then
      raise exception 'A character keeps at most 20 lists.' using errcode = 'P0001', hint = 'Delete a list you no longer use.';
    end if;
    insert into seated.lists (owner, title, note, places, public)
    values (a.id, t, coalesce(p_note, ''), seated.clean_places(p_places), coalesce(p_public, false))
    returning * into l;
  else
    update seated.lists set title = t, note = coalesce(p_note, ''), places = seated.clean_places(p_places),
      public = coalesce(p_public, false), updated_at = now()
    where id = p_id and owner = a.id
    returning * into l;
    if not found then
      raise exception 'This list belongs to another character.' using errcode = 'P0001', hint = 'Make a copy instead: start a new list.';
    end if;
  end if;
  return seated.list_json(l);
end $$;

create or replace function public.delete_list(p_key text, p_id uuid)
returns boolean language plpgsql security definer set search_path = seated, extensions as $$
declare
  a seated.accounts := seated.me(p_key);
begin
  delete from seated.lists where id = p_id and owner = a.id;
  return found;
end $$;

-- Community: public lists that are not hidden and hold at least 3 restaurants, newest first.
create or replace function public.community_lists(p_limit int default 30)
returns json language sql stable security definer set search_path = seated, extensions as $$
  select coalesce(json_agg(seated.list_json(l) order by l.updated_at desc), '[]'::json)
  from (select * from seated.lists where public and not hidden and cardinality(places) >= 3
        order by updated_at desc limit least(greatest(coalesce(p_limit, 30), 1), 100)) l
$$;

-- One list by its id: any public list that is not hidden (the link a maker shares).
create or replace function public.get_list(p_id uuid)
returns json language sql stable security definer set search_path = seated, extensions as $$
  select seated.list_json(l) from seated.lists l where l.id = p_id and l.public and not l.hidden
$$;

-- A report counts once per reporter: the character when a key is given, otherwise the connection. Three hide a list
-- until Joel looks (lists.hidden; seated.reports holds who and when).
create or replace function public.report_list(p_id uuid, p_key text default null)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  who bytea;
  n int;
  h boolean;
begin
  if not exists (select from seated.lists where id = p_id and public) then
    raise exception 'This list is not public (any more).' using errcode = 'P0001', hint = 'Nothing to do.';
  end if;
  who := case when nullif(p_key, '') is null then seated.client() else seated.sha('seated-acct:' || (seated.me(p_key)).id::text) end;
  insert into seated.reports (list_id, reporter) values (p_id, who) on conflict do nothing;
  select count(*) into n from seated.reports where list_id = p_id;
  update seated.lists set hidden = true where id = p_id and n >= 3 and not hidden;
  select hidden into h from seated.lists where id = p_id;
  return json_build_object('reports', n, 'hidden', h);
end $$;

-- ── Track 2: Public table-drop alerts (seated.alerts) ────────────────────────────────────────────────────────
-- [TRACK-2-ALERTS]
-- "Alert me" on a full day: the browser's Web Push subscription for one restaurant, day and party. No account: the
-- device holds a random token and we keep its SHA-256 only. The radar on the Mac mini reads the alerts with its own
-- secret (seated.radar_config keeps its SHA-256, like a character key), pushes when a census read finds the day free,
-- and deletes what it pushed. Hard caps keep it small: 10 open alerts a device, 30 new a connection an hour, 300 in all.
-- Endpoints are short-lived and are not in the nightly backup (src/server/apiBackup.ts names its tables).
create table if not exists seated.alerts (
  id uuid primary key default gen_random_uuid(),
  restaurant_id text not null check (restaurant_id ~ '^[a-z0-9][a-z0-9-]{0,48}$'),
  date date not null,
  party int not null check (party in (2, 4)),
  endpoint text not null check (char_length(endpoint) <= 500),
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  device_hash bytea not null,
  ip_hash bytea,
  created_at timestamptz not null default now(),
  unique (device_hash, restaurant_id, date, party)
);
create index if not exists alerts_ip on seated.alerts (ip_hash, created_at);

create table if not exists seated.radar_config (
  key text primary key,
  value_hash bytea not null
);

alter table seated.alerts enable row level security;
alter table seated.radar_config enable row level security;
revoke all on seated.alerts, seated.radar_config from public, anon, authenticated;

-- Restaurant days are Amsterdam days (CLAUDE.md hard rule 4); the database clock is UTC.
create or replace function seated.today() returns date
language sql stable as $$
  select (now() at time zone 'Europe/Amsterdam')::date
$$;

create or replace function seated.device(p text) returns bytea
language plpgsql stable set search_path = seated, extensions as $$
begin
  if p is null or p !~ '^[A-Za-z0-9_-]{16,64}$' then
    raise exception 'This device has no alert token.' using errcode = 'P0001', hint = 'Reload the page and set the alert again.';
  end if;
  return seated.sha('seated-device:' || p);
end $$;

create or replace function seated.radar_ok(p_secret text) returns void
language plpgsql stable set search_path = seated, extensions as $$
begin
  if p_secret is null or not exists (select from seated.radar_config where key = 'alerts_secret' and value_hash = seated.sha(p_secret)) then
    raise exception 'Wrong radar secret.' using errcode = 'P0001', hint = 'Set SEATED_ALERTS_SECRET on the radar to the secret scripts/api-schema.ts stored.';
  end if;
end $$;

create or replace function seated.alert_json(a seated.alerts) returns json
language sql stable as $$
  select json_build_object('id', a.id, 'restaurantId', a.restaurant_id, 'date', a.date, 'party', a.party)
$$;

create or replace function public.add_alert(p_device text, p_restaurant text, p_date date, p_party int, p_endpoint text, p_p256dh text, p_auth text)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  dev bytea := seated.device(p_device);
  ip bytea := seated.client();
  a seated.alerts;
begin
  if p_restaurant is null or p_restaurant !~ '^[a-z0-9][a-z0-9-]{0,48}$' then
    raise exception 'Alerts are for Seated restaurants only.' using errcode = 'P0001', hint = 'Set the alert from a restaurant on the map.';
  end if;
  if p_date is null or p_date < seated.today() or p_date > seated.today() + 65 then
    raise exception 'Alerts are for the coming nine weeks only.' using errcode = 'P0001', hint = 'Pick a day on the map from today on.';
  end if;
  if p_party is null or p_party not in (2, 4) then
    raise exception 'Alerts are for 2 or 4 people.' using errcode = 'P0001', hint = 'Pick 2 or 4 people.';
  end if;
  if p_endpoint is null or p_endpoint !~ '^https://' or char_length(p_endpoint) > 500
     or char_length(coalesce(p_p256dh, '')) not between 1 and 200 or char_length(coalesce(p_auth, '')) not between 1 and 100 then
    raise exception 'This browser gave no usable push address.' using errcode = 'P0001', hint = 'Allow notifications for seated.food and try again.';
  end if;
  delete from seated.alerts where date < seated.today();
  -- The same alert again (a new push address, say) replaces the old one and counts once.
  update seated.alerts set endpoint = p_endpoint, p256dh = p_p256dh, auth = p_auth
  where device_hash = dev and restaurant_id = p_restaurant and date = p_date and party = p_party
  returning * into a;
  if found then return seated.alert_json(a); end if;
  if (select count(*) from seated.alerts where device_hash = dev) >= 10 then
    raise exception 'This device has 10 alerts already.' using errcode = 'P0001', hint = 'Remove an alert you no longer need, then try again.';
  end if;
  if (select count(*) from seated.alerts where ip_hash = ip and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'Too many new alerts from this connection in the last hour.' using errcode = 'P0001', hint = 'Try again in an hour.';
  end if;
  if (select count(*) from seated.alerts) >= 300 then
    raise exception 'Seated has as many alerts as it can watch right now.' using errcode = 'P0001', hint = 'Try again in a few days, or check the map yourself.';
  end if;
  insert into seated.alerts (restaurant_id, date, party, endpoint, p256dh, auth, device_hash, ip_hash)
  values (p_restaurant, p_date, p_party, p_endpoint, p_p256dh, p_auth, dev, ip)
  returning * into a;
  return seated.alert_json(a);
end $$;

create or replace function public.remove_alert(p_device text, p_restaurant text, p_date date, p_party int)
returns boolean language plpgsql security definer set search_path = seated, extensions as $$
begin
  delete from seated.alerts
  where device_hash = seated.device(p_device) and restaurant_id = p_restaurant and date = p_date and party = p_party;
  return found;
end $$;

create or replace function public.my_alerts(p_device text)
returns json language sql stable security definer set search_path = seated, extensions as $$
  select coalesce(json_agg(seated.alert_json(a) order by a.date, a.restaurant_id), '[]'::json)
  from seated.alerts a where a.device_hash = seated.device(p_device) and a.date >= seated.today()
$$;

create or replace function public.radar_alerts(p_secret text)
returns json language plpgsql security definer set search_path = seated, extensions as $$
begin
  perform seated.radar_ok(p_secret);
  delete from seated.alerts where date < seated.today();
  return coalesce((select json_agg(json_build_object('id', a.id, 'restaurantId', a.restaurant_id, 'date', a.date, 'party', a.party,
    'endpoint', a.endpoint, 'p256dh', a.p256dh, 'auth', a.auth, 'createdAt', a.created_at) order by a.created_at) from seated.alerts a), '[]'::json);
end $$;

create or replace function public.radar_alert_done(p_secret text, p_ids uuid[])
returns int language plpgsql security definer set search_path = seated, extensions as $$
declare
  n int;
begin
  perform seated.radar_ok(p_secret);
  delete from seated.alerts where id = any (coalesce(p_ids, '{}'));
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.add_alert(text, text, date, int, text, text, text), public.remove_alert(text, text, date, int),
  public.my_alerts(text), public.radar_alerts(text), public.radar_alert_done(text, uuid[]) from public;
grant execute on function public.add_alert(text, text, date, int, text, text, text), public.remove_alert(text, text, date, int),
  public.my_alerts(text), public.radar_alerts(text), public.radar_alert_done(text, uuid[]) to anon, authenticated;

-- ── Track 3: Shareable dinner plans & votes (seated.plans) ───────────────────────────────────────────────────
-- [TRACK-3-PLANS]
-- A plan is 2 to 5 restaurants for one evening, shared as ?plan=<id>; friends heart the ones they like. No accounts:
-- a vote counts once per device (a random id the page keeps, stored hashed), so friends on one Wi-Fi each count.
-- Only counts leave the database, never who voted. A plan lives until two days after its evening.
create table if not exists seated.plans (
  id text primary key check (id ~ '^[0-9a-hjkmnp-tv-z]{8}$'),
  title text not null default '' check (char_length(title) <= 60),
  day date not null,
  time_window text check (time_window is null or time_window ~ '^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$'),
  party int not null default 2 check (party in (2, 4)),
  places text[] not null check (cardinality(places) between 2 and 5),
  ip_hash bytea,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists plans_ip on seated.plans (ip_hash, created_at);

create table if not exists seated.plan_votes (
  plan_id text not null references seated.plans (id) on delete cascade,
  restaurant_id text not null,
  voter_hash bytea not null,
  created_at timestamptz not null default now(),
  primary key (plan_id, restaurant_id, voter_hash)
);

alter table seated.plans enable row level security;
alter table seated.plan_votes enable row level security;
revoke all on seated.plans, seated.plan_votes from public, anon, authenticated;

-- 8 characters of lowercase Crockford base32 (40 bits): short enough for a chat message, too many to guess.
create or replace function seated.new_plan_id() returns text
language plpgsql volatile set search_path = seated, extensions as $$
declare
  alphabet constant text := '0123456789abcdefghjkmnpqrstvwxyz';
  b bytea;
  k text;
begin
  loop
    b := extensions.gen_random_bytes(8);
    k := '';
    for i in 0..7 loop
      k := k || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
    end loop;
    exit when not exists (select from seated.plans where id = k);
  end loop;
  return k;
end $$;

-- The plan as the page reads it: counts per restaurant, and which of them this device hearted.
create or replace function seated.plan_json(p seated.plans, p_voter text) returns json
language sql stable set search_path = seated, extensions as $$
  select json_build_object('id', p.id, 'title', p.title, 'day', p.day, 'timeWindow', p.time_window, 'party', p.party,
    'places', p.places, 'expiresAt', p.expires_at,
    'votes', coalesce((select json_object_agg(restaurant_id, n) from (
      select restaurant_id, count(*) n from seated.plan_votes where plan_id = p.id group by restaurant_id) v), '{}'::json),
    'myVotes', coalesce((select json_agg(restaurant_id order by restaurant_id) from seated.plan_votes
      where plan_id = p.id and p_voter is not null and voter_hash = seated.sha('seated-voter:' || p_voter)), '[]'::json))
$$;

create or replace function seated.live_plan(p_id text) returns seated.plans
language plpgsql stable set search_path = seated, extensions as $$
declare
  p seated.plans;
begin
  select * into p from seated.plans where id = lower(trim(coalesce(p_id, '')));
  if not found then
    raise exception 'This plan does not exist.' using errcode = 'P0001', hint = 'Check the link, or ask for a new one.';
  end if;
  if p.expires_at <= now() then
    raise exception 'This plan has ended.' using errcode = 'P0001', hint = 'Its evening is over: make a new plan from your list.';
  end if;
  return p;
end $$;

create or replace function public.create_plan(p_places text[], p_day date, p_time_window text default null, p_party int default 2,
  p_title text default '')
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  ip bytea := seated.client();
  places_ text[] := seated.clean_places(p_places);
  t text := regexp_replace(trim(coalesce(p_title, '')), '\s+', ' ', 'g');
  p seated.plans;
begin
  if cardinality(places_) < 2 or cardinality(places_) > 5 then
    raise exception 'A plan holds 2 to 5 restaurants.' using errcode = 'P0001', hint = 'Tick 2 to 5 places on your list.';
  end if;
  if p_day is null or p_day < seated.today() or p_day > seated.today() + 100 then
    raise exception 'A plan needs a day from today on.' using errcode = 'P0001', hint = 'Pick a day on the map first.';
  end if;
  if coalesce(p_party, 2) not in (2, 4) then
    raise exception 'A plan is for 2 or 4 people.' using errcode = 'P0001', hint = 'Nothing to do: the page sends this itself.';
  end if;
  if p_time_window is not null and p_time_window !~ '^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$' then
    raise exception 'A time window reads HH:mm-HH:mm.' using errcode = 'P0001', hint = 'Nothing to do: the page sends this itself.';
  end if;
  if char_length(t) > 60 then
    raise exception 'A plan name holds at most 60 characters.' using errcode = 'P0001', hint = 'Shorten the name.';
  end if;
  if (select count(*) from seated.plans where ip_hash = ip and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many new plans from this connection in the last hour.'
      using errcode = 'P0001', hint = 'Try again in an hour, or share a plan you already made.';
  end if;
  insert into seated.plans (id, title, day, time_window, party, places, ip_hash, expires_at)
  values (seated.new_plan_id(), t, p_day, p_time_window, coalesce(p_party, 2), places_, ip,
    ((p_day + 2)::timestamp at time zone 'UTC'))
  returning * into p;
  return seated.plan_json(p, null);
end $$;

create or replace function public.get_plan(p_id text, p_voter text default null)
returns json language plpgsql stable security definer set search_path = seated, extensions as $$
begin
  return seated.plan_json(seated.live_plan(p_id), p_voter);
end $$;

create or replace function public.toggle_plan_vote(p_id text, p_restaurant text, p_voter text)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  p seated.plans := seated.live_plan(p_id);
  who bytea;
  j json;
begin
  if p_voter is null or p_voter !~ '^[A-Za-z0-9_-]{16,64}$' then
    raise exception 'This device has no voter id.' using errcode = 'P0001', hint = 'Reload the page: it makes one itself.';
  end if;
  if not coalesce(p_restaurant = any (p.places), false) then
    raise exception 'This restaurant is not in the plan.' using errcode = 'P0001', hint = 'Heart one of the plan''s places.';
  end if;
  who := seated.sha('seated-voter:' || p_voter);
  delete from seated.plan_votes where plan_id = p.id and restaurant_id = p_restaurant and voter_hash = who;
  if not found then
    insert into seated.plan_votes (plan_id, restaurant_id, voter_hash) values (p.id, p_restaurant, who);
  end if;
  j := seated.plan_json(p, p_voter);
  return json_build_object('votes', j -> 'votes', 'myVotes', j -> 'myVotes');
end $$;

revoke all on function public.create_plan(text[], date, text, int, text), public.get_plan(text, text),
  public.toggle_plan_vote(text, text, text) from public;
grant execute on function public.create_plan(text[], date, text, int, text), public.get_plan(text, text),
  public.toggle_plan_vote(text, text, text) to anon, authenticated;

-- ── Track 4: Friends, saved places & "down to eat" (seated.friendships) ─────────────────────────────────────
-- [TRACK-4-FRIENDS]
-- Two characters become friends when one opens the other's friend link (?friend=<code>). Friendship is mutual and is
-- the only thing that lets one character read another's places: get_friends joins it at read time, so removing a friend
-- or deleting a character closes the view at once. The code is not the account key: it opens a name and a face, no more.
-- Rate limits count per account (an address is easy to change). presence is one day that passes: not in the backup.
alter table seated.accounts add column if not exists friend_code text unique;
alter table seated.accounts add column if not exists friend_tries int not null default 0;
alter table seated.accounts add column if not exists friend_tries_since timestamptz;

create table if not exists seated.friendships (
  a uuid not null references seated.accounts (id) on delete cascade,
  b uuid not null references seated.accounts (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (a, b),
  check (a < b)
);
create index if not exists friendships_b on seated.friendships (b);

create table if not exists seated.saved_places (
  account_id uuid not null references seated.accounts (id) on delete cascade,
  restaurant_id text not null check (restaurant_id ~ '^[a-z0-9][a-z0-9-]{0,48}$'),
  saved boolean not null default false,
  been boolean not null default false,
  note text not null default '' check (char_length(note) <= 60),
  saved_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (account_id, restaurant_id),
  check (saved or been)
);

create table if not exists seated.presence (
  account_id uuid primary key references seated.accounts (id) on delete cascade,
  day date not null,
  updated_at timestamptz not null default now()
);

alter table seated.friendships enable row level security;
alter table seated.saved_places enable row level security;
alter table seated.presence enable row level security;
revoke all on seated.friendships, seated.saved_places, seated.presence from public, anon, authenticated;

-- A tip is one line. Tabs and line breaks become a space (so words stay apart); other control characters go.
create or replace function seated.clean_tip(p text) returns text
language plpgsql immutable as $$
declare
  t text := trim(regexp_replace(regexp_replace(coalesce(p, ''), '[\x01-\x08\x0e-\x1f\x7f]', '', 'g'), '\s+', ' ', 'g'));
begin
  if char_length(t) > 60 then
    raise exception 'A tip holds at most 60 characters.' using errcode = 'P0001', hint = 'Shorten the tip.';
  end if;
  return t;
end $$;

-- 12 characters of Crockford base32 (60 bits), stored without dashes; seated.norm_key forgives how it is typed.
create or replace function seated.new_friend_code() returns text
language plpgsql volatile set search_path = seated, extensions as $$
declare
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  b bytea;
  k text;
begin
  loop
    b := extensions.gen_random_bytes(12);
    k := '';
    for i in 0..11 loop
      k := k || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
    end loop;
    exit when not exists (select from seated.accounts where friend_code = k);
  end loop;
  return k;
end $$;

-- coalesce inside the update: two first calls at once end with the same code, so neither shared link is dead.
create or replace function seated.ensure_friend_code(a seated.accounts) returns text
language plpgsql volatile set search_path = seated, extensions as $$
declare
  c text := a.friend_code;
begin
  if c is null then
    update seated.accounts set friend_code = coalesce(friend_code, seated.new_friend_code()) where id = a.id
    returning friend_code into c;
  end if;
  return c;
end $$;

create or replace function seated.friend_count(p_id uuid) returns bigint
language sql stable set search_path = seated as $$
  select count(*) from seated.friendships f where f.a = p_id or f.b = p_id
$$;

create or replace function seated.down_day(p_id uuid) returns text
language sql stable set search_path = seated as $$
  select p.day::text from seated.presence p where p.account_id = p_id and p.day >= seated.today()
$$;

-- What a friend may see of a character. Call it only for a friend: it checks nothing itself.
create or replace function seated.friend_json(o seated.accounts) returns json
language sql stable set search_path = seated as $$
  select json_build_object('id', o.id, 'name', o.name, 'avatar', o.avatar, 'down', seated.down_day(o.id),
    'places', coalesce((select json_agg(json_build_object('id', s.restaurant_id, 'saved', s.saved, 'been', s.been, 'note', s.note,
      'savedAt', s.saved_at) order by coalesce(s.saved_at, s.updated_at) desc, s.restaurant_id)
      from seated.saved_places s where s.account_id = o.id), '[]'::json))
$$;

create or replace function seated.saved_json(s seated.saved_places) returns json
language sql stable as $$
  select json_build_object('id', s.restaurant_id, 'saved', s.saved, 'been', s.been, 'note', s.note, 'savedAt', s.saved_at,
    'updatedAt', s.updated_at)
$$;

create or replace function public.friend_link(p_key text, p_rotate boolean default false)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  self seated.accounts := seated.me(p_key);
  c text;
begin
  if coalesce(p_rotate, false) then
    update seated.accounts set friend_code = seated.new_friend_code() where id = self.id returning friend_code into c;
  else
    c := seated.ensure_friend_code(self);
  end if;
  return json_build_object('code', c);
end $$;

-- Who a friend link belongs to, before you add them: a name and a face only. null for a code nobody has.
create or replace function public.friend_preview(p_code text)
returns json language sql stable security definer set search_path = seated, extensions as $$
  select json_build_object('name', o.name, 'avatar', o.avatar) from seated.accounts o
  where char_length(seated.norm_key(p_code)) = 12 and o.friend_code = seated.norm_key(p_code)
$$;

-- A wrong code answers { friend: null } and never raises: a raise would roll back the count of tries.
create or replace function public.add_friend(p_key text, p_code text)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  c text := seated.norm_key(p_code);
  self seated.accounts;
  other seated.accounts;
begin
  -- Lock both characters first, always in the same order: calls at the same moment then count every try and keep the
  -- cap of 50, and two people who add each other at once do not deadlock.
  perform 1 from seated.accounts where key_hash = seated.sha(seated.norm_key(p_key)) or friend_code = c
  order by id for no key update;
  self := seated.me(p_key);
  if self.friend_tries_since is null or self.friend_tries_since < now() - interval '1 hour' then
    self.friend_tries := 0;
    self.friend_tries_since := now();
  end if;
  if self.friend_tries >= 20 then
    raise exception 'Too many friend attempts in the last hour.' using errcode = 'P0001', hint = 'Try again in an hour.';
  end if;
  update seated.accounts set friend_tries = self.friend_tries + 1, friend_tries_since = self.friend_tries_since where id = self.id;

  if char_length(c) <> 12 then return json_build_object('friend', null); end if;
  select * into other from seated.accounts where friend_code = c;
  if not found then return json_build_object('friend', null); end if;
  if other.id = self.id then
    raise exception 'That is your own friend link.' using errcode = 'P0001', hint = 'Share it with a friend instead.';
  end if;
  if not exists (select from seated.friendships f where f.a = least(self.id, other.id) and f.b = greatest(self.id, other.id)) then
    if seated.friend_count(self.id) >= 50 then
      raise exception 'You already have 50 friends.' using errcode = 'P0001', hint = 'Remove a friend, then open the link again.';
    end if;
    if seated.friend_count(other.id) >= 50 then
      raise exception 'This character already has 50 friends.' using errcode = 'P0001', hint = 'Ask them to remove a friend, then open the link again.';
    end if;
    insert into seated.friendships (a, b) values (least(self.id, other.id), greatest(self.id, other.id)) on conflict do nothing;
  end if;
  return json_build_object('friend', seated.friend_json(other));
end $$;

-- Removing a friend also changes your link, or they could walk back in through the old one. The new code comes first:
-- it locks your row, so an add through the old link either finishes before this (and is deleted) or finds no code.
create or replace function public.remove_friend(p_key text, p_friend uuid)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  self seated.accounts := seated.me(p_key);
  c text;
begin
  update seated.accounts set friend_code = seated.new_friend_code() where id = self.id returning friend_code into c;
  delete from seated.friendships f where f.a = least(self.id, p_friend) and f.b = greatest(self.id, p_friend);
  return json_build_object('code', c, 'removed', found);
end $$;

create or replace function public.get_friends(p_key text)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  self seated.accounts := seated.me(p_key);
begin
  return coalesce((select json_agg(seated.friend_json(o) order by f.created_at desc, o.id)
    from seated.friendships f join seated.accounts o on o.id = case when f.a = self.id then f.b else f.a end
    where f.a = self.id or f.b = self.id), '[]'::json);
end $$;

-- One place: on your list (saved), eaten at (been), or both, with a tip your friends read. Neither takes it off.
create or replace function public.save_place(p_key text, p_restaurant text, p_saved boolean default true, p_been boolean default false,
  p_note text default '')
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  self seated.accounts := seated.me(p_key);
  tip text := seated.clean_tip(p_note);
  s seated.saved_places;
begin
  if p_restaurant is null or p_restaurant !~ '^[a-z0-9][a-z0-9-]{0,48}$' then
    raise exception 'You can save Seated restaurants only.' using errcode = 'P0001', hint = 'Save a restaurant from the map.';
  end if;
  if not coalesce(p_saved, false) and not coalesce(p_been, false) then
    delete from seated.saved_places where account_id = self.id and restaurant_id = p_restaurant;
    return null;
  end if;
  if not exists (select from seated.saved_places where account_id = self.id and restaurant_id = p_restaurant)
     and (select count(*) from seated.saved_places where account_id = self.id) >= 300 then
    raise exception 'You can save at most 300 places.' using errcode = 'P0001', hint = 'Take a place off your list first.';
  end if;
  insert into seated.saved_places as sp (account_id, restaurant_id, saved, been, note, saved_at)
  values (self.id, p_restaurant, coalesce(p_saved, false), coalesce(p_been, false), tip, case when p_saved then now() end)
  on conflict (account_id, restaurant_id) do update set saved = excluded.saved, been = excluded.been, note = excluded.note,
    saved_at = case when excluded.saved then coalesce(sp.saved_at, now()) end, updated_at = now()
  returning * into s;
  return seated.saved_json(s);
end $$;

-- "Down to eat" on one day, today up to 13 days ahead; null takes it back.
create or replace function public.set_down(p_key text, p_day date default null)
returns json language plpgsql security definer set search_path = seated, extensions as $$
declare
  self seated.accounts := seated.me(p_key);
begin
  if p_day is null then
    delete from seated.presence where account_id = self.id;
    return json_build_object('down', null);
  end if;
  if p_day < seated.today() or p_day > seated.today() + 13 then
    raise exception 'Pick a day within the next two weeks.' using errcode = 'P0001', hint = 'Pick today or one of the 13 days after it.';
  end if;
  insert into seated.presence (account_id, day) values (self.id, p_day)
  on conflict (account_id) do update set day = excluded.day, updated_at = now();
  return json_build_object('down', p_day::text);
end $$;

revoke all on function public.friend_link(text, boolean), public.friend_preview(text), public.add_friend(text, text),
  public.remove_friend(text, uuid), public.get_friends(text), public.save_place(text, text, boolean, boolean, text),
  public.set_down(text, date) from public;
grant execute on function public.friend_link(text, boolean), public.friend_preview(text), public.add_friend(text, text),
  public.remove_friend(text, uuid), public.get_friends(text), public.save_place(text, text, boolean, boolean, text),
  public.set_down(text, date) to anon, authenticated;

-- Only the API is callable from outside.
revoke all on all functions in schema seated from public, anon, authenticated;
revoke execute on function public.create_account(text, jsonb, jsonb, text), public.get_me(text), public.update_me(text, text, jsonb, jsonb, text),
  public.delete_me(text), public.save_list(text, uuid, text, text, text[], boolean), public.delete_list(text, uuid),
  public.community_lists(int), public.get_list(uuid), public.report_list(uuid, text) from public;
grant execute on function public.create_account(text, jsonb, jsonb, text), public.get_me(text), public.update_me(text, text, jsonb, jsonb, text),
  public.delete_me(text), public.save_list(text, uuid, text, text, text[], boolean), public.delete_list(text, uuid),
  public.community_lists(int), public.get_list(uuid), public.report_list(uuid, text) to anon, authenticated;
