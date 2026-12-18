-- 20261218031046_lead_capture_adds_facebook_leads_to_the_marketing_list.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY (owner, 2026-12-17 20:54 Chicago, verbatim):
-- "HOW DO WE MAKE SURE THAT ALL THE CONTACTS WE ARE CAPTURING, AND TEXTING ME
-- GET ADDED TO OUR CONTACT / EMAILING / MARKETING LIST?" and, approving this
-- change, "YES APPROVED".
--
-- Smarter.Poker runs Facebook lead ads with an Instant Form (name, email,
-- phone). A watcher on the owner's Mac Studio texts him each new lead and sends
-- the welcome email; this lets it also put each real lead on the marketing list
-- the newsletter campaigns send to (public.newsletter_subscribers, audience
-- "active_subscribers"), and keep the full contact (name, phone, ad) in a
-- private table.
--
-- SHAPE, chosen to stay inside scripts/ci/check-definer-authorization.mjs:
--   * Every object is in smarter_private. No function here is EXECUTE-able by
--     PUBLIC, anon or authenticated (all revoked explicitly). The only caller is
--     the Edge Function supabase/functions/lead-capture, over the runtime's own
--     database connection. No browser can reach any of it.
--   * The Edge Function holds no secret of its own: it passes the caller's
--     x-lead-key through, and each function checks its SHA-256 against
--     smarter_private.lead_capture_keys. Only the fingerprint is stored; the key
--     lives on the Mac. Revoke by setting revoked_at.
--   * Nobody who unsubscribed is ever re-subscribed: an existing list row is
--     never touched by the add function (INSERT ... ON CONFLICT DO NOTHING).
--   * Phones are stored but sms_marketing_consent is false: the form does not ask
--     for consent to text, so nothing here creates an SMS ("sms:") list row.
--
-- Writes to public.newsletter_subscribers take row locks only; nothing here
-- locks a hot table, so no install window is needed. One transaction (CLAUDE.md
-- section 2, production DDL policy). Proved on a scratch Postgres 16 with the
-- same table shape: applied twice, 25 behaviour checks (adds, repeats, owner-list
-- contact untouched, unsubscribed never re-added, STOP from a stranger blocks a
-- later add, wrong and revoked keys refused, anon and authenticated refused).
-- Changelog: docs/changelog/2026-12-18-facebook-leads-join-the-marketing-list.md
-- @live-proof: (SELECT to_regclass('smarter_private.lead_contacts') IS NOT NULL AND to_regclass('smarter_private.lead_capture_keys') IS NOT NULL AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_upsert(text,text,text,text,text,text,timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_upsert(text,text,text,text,text,text,timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_unsubscribe(text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_unsubscribe(text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_stats(text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_stats(text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_key_ok(text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_key_ok(text)', 'EXECUTE') AND NOT has_table_privilege('anon', 'smarter_private.lead_contacts', 'SELECT') AND NOT has_table_privilege('authenticated', 'smarter_private.lead_contacts', 'SELECT') AND NOT has_table_privilege('anon', 'smarter_private.lead_capture_keys', 'SELECT') AND NOT has_table_privilege('authenticated', 'smarter_private.lead_capture_keys', 'SELECT') AND EXISTS (SELECT 1 FROM smarter_private.lead_capture_keys WHERE key_hash = '94ba0df8924e4358578ce7205d015b66f28d0be4d8593744cc7a21670be8d63d' AND revoked_at IS NULL))

BEGIN;

SET LOCAL lock_timeout = '2s';

create table if not exists smarter_private.lead_capture_keys (
  key_hash     text primary key check (key_hash ~ '^[0-9a-f]{64}$'),
  label        text not null,
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz,
  last_used_at timestamptz
);
alter table smarter_private.lead_capture_keys enable row level security;
revoke all on smarter_private.lead_capture_keys from public, anon, authenticated;

create table if not exists smarter_private.lead_contacts (
  meta_lead_id          text primary key check (meta_lead_id ~ '^[0-9]{5,30}$'),
  email                 text check (email is null or length(email) <= 254),
  full_name             text check (full_name is null or length(full_name) <= 120),
  phone                 text check (phone is null or length(phone) <= 32),
  ad_name               text check (ad_name is null or length(ad_name) <= 200),
  source                text not null default 'facebook_lead_ad',
  submitted_at          timestamptz not null,
  sms_marketing_consent boolean not null default false,
  list_status           text not null check (list_status in ('added','already_on_list','unsubscribed','no_email')),
  matched_user_id       uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index if not exists lead_contacts_email_idx on smarter_private.lead_contacts (email);
alter table smarter_private.lead_contacts enable row level security;
revoke all on smarter_private.lead_contacts from public, anon, authenticated;

create or replace function smarter_private.fn_lead_capture_key_ok(p_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_hash text;
begin
  if p_key is null or length(p_key) < 32 or length(p_key) > 128 then return false; end if;
  v_hash := encode(sha256(convert_to(p_key, 'UTF8')), 'hex');
  update smarter_private.lead_capture_keys set last_used_at = now()
   where key_hash = v_hash and revoked_at is null;
  return found;
end $$;
revoke all on function smarter_private.fn_lead_capture_key_ok(text) from public, anon, authenticated;

create or replace function smarter_private.fn_lead_capture_norm_email(p_email text)
returns text language sql immutable set search_path = '' as $$
  select case when e is not null and length(e) <= 254
                   and e ~ '^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,24}$' then e end
    from (select nullif(lower(btrim(p_email)), '') e) x
$$;
revoke all on function smarter_private.fn_lead_capture_norm_email(text) from public, anon, authenticated;

create or replace function smarter_private.fn_lead_capture_upsert(
  p_key text, p_lead_id text, p_email text, p_full_name text, p_phone text,
  p_ad_name text, p_submitted_at timestamptz)
returns text language plpgsql security definer set search_path = '' as $$
declare v_email text; v_status text; v_active boolean; v_user uuid;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  if p_lead_id is null or p_lead_id !~ '^[0-9]{5,30}$' then
    raise exception 'invalid lead id' using errcode = '22023';
  end if;
  v_email := smarter_private.fn_lead_capture_norm_email(p_email);
  if v_email is not null then
    select u.id into v_user from auth.users u join public.profiles p on p.id = u.id
     where lower(u.email) = v_email limit 1;
    -- Never re-activates anyone who unsubscribed: an existing row is left exactly as it is.
    insert into public.newsletter_subscribers (email, source, is_active, subscribed_at, user_id)
    values (v_email, 'facebook_lead_ad', true, coalesce(p_submitted_at, now()), v_user)
    on conflict (email) do nothing;
    if found then
      v_status := 'added';
    else
      select is_active into v_active from public.newsletter_subscribers where email = v_email;
      v_status := case when v_active is false then 'unsubscribed' else 'already_on_list' end;
    end if;
  else
    v_status := 'no_email';
  end if;
  insert into smarter_private.lead_contacts
    (meta_lead_id, email, full_name, phone, ad_name, submitted_at, list_status, matched_user_id)
  values (p_lead_id, v_email, left(nullif(btrim(p_full_name), ''), 120), left(nullif(btrim(p_phone), ''), 32),
          left(nullif(btrim(p_ad_name), ''), 200), coalesce(p_submitted_at, now()), v_status, v_user)
  on conflict (meta_lead_id) do update set
    email           = coalesce(smarter_private.lead_contacts.email, excluded.email),
    full_name       = coalesce(smarter_private.lead_contacts.full_name, excluded.full_name),
    phone           = coalesce(smarter_private.lead_contacts.phone, excluded.phone),
    ad_name         = coalesce(smarter_private.lead_contacts.ad_name, excluded.ad_name),
    list_status     = case when smarter_private.lead_contacts.list_status = 'added' and excluded.list_status <> 'unsubscribed'
                           then 'added' else excluded.list_status end,
    matched_user_id = coalesce(excluded.matched_user_id, smarter_private.lead_contacts.matched_user_id),
    updated_at      = now();
  return v_status;
end $$;
revoke all on function smarter_private.fn_lead_capture_upsert(text, text, text, text, text, text, timestamptz) from public, anon, authenticated;

create or replace function smarter_private.fn_lead_capture_unsubscribe(p_key text, p_email text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_email text;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  v_email := smarter_private.fn_lead_capture_norm_email(p_email);
  if v_email is null then return 'invalid'; end if;
  update smarter_private.lead_contacts set list_status = 'unsubscribed', updated_at = now() where email = v_email;
  update public.newsletter_subscribers set is_active = false, unsubscribed_at = coalesce(unsubscribed_at, now())
   where email = v_email and is_active is distinct from false;
  if found then return 'unsubscribed'; end if;
  if exists (select 1 from public.newsletter_subscribers where email = v_email) then return 'already_unsubscribed'; end if;
  insert into public.newsletter_subscribers (email, source, is_active, subscribed_at, unsubscribed_at)
  values (v_email, 'unsubscribe', false, null, now()) on conflict (email) do nothing;
  return 'unsubscribed';
end $$;
revoke all on function smarter_private.fn_lead_capture_unsubscribe(text, text) from public, anon, authenticated;

create or replace function smarter_private.fn_lead_capture_stats(p_key text)
returns json language plpgsql security definer set search_path = '' as $$
declare v json;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  select json_build_object(
    'leads',        count(*),
    'on_list',      count(*) filter (where ns.is_active),
    'unsubscribed', count(*) filter (where ns.is_active = false),
    'no_email',     count(*) filter (where lc.email is null),
    'with_account', count(*) filter (where exists (select 1 from auth.users u join public.profiles p on p.id = u.id
                                                   where lower(u.email) = lc.email)))
    into v
    from smarter_private.lead_contacts lc
    left join public.newsletter_subscribers ns on ns.email = lc.email;
  return v;
end $$;
revoke all on function smarter_private.fn_lead_capture_stats(text) from public, anon, authenticated;

-- Each probe runs the new body once inside a subtransaction that is always
-- undone (scripts/ci/templates/function-probe.sql). The fixture key and the
-- probe email exist only inside it. A wrong answer raises a different message
-- and rolls the whole migration back.

-- @probe-for: smarter_private.fn_lead_capture_key_ok
DO $probe$
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('p', 40), 'UTF8')), 'hex'), 'migration probe');
  IF NOT smarter_private.fn_lead_capture_key_ok(repeat('p', 40)) THEN RAISE EXCEPTION 'probe: fixture key refused'; END IF;
  IF smarter_private.fn_lead_capture_key_ok(repeat('q', 40)) THEN RAISE EXCEPTION 'probe: unknown key accepted'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_upsert
DO $probe$
DECLARE v text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('p', 40), 'UTF8')), 'hex'), 'migration probe');
  v := smarter_private.fn_lead_capture_upsert(repeat('p', 40), '100000000000001', 'Migration.Probe@Lead-Capture.invalid',
         'Migration Probe', '+15555550100', 'probe', now());
  IF v <> 'added' THEN RAISE EXCEPTION 'probe: first add returned %', v; END IF;
  v := smarter_private.fn_lead_capture_upsert(repeat('p', 40), '100000000000001', 'migration.probe@lead-capture.invalid',
         'Migration Probe', '+15555550100', 'probe', now());
  IF v <> 'already_on_list' THEN RAISE EXCEPTION 'probe: repeat add returned %', v; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_unsubscribe
DO $probe$
DECLARE v text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('p', 40), 'UTF8')), 'hex'), 'migration probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('p', 40), '100000000000002', 'stop.probe@lead-capture.invalid',
         'Stop Probe', null, null, now());
  v := smarter_private.fn_lead_capture_unsubscribe(repeat('p', 40), 'Stop.Probe@lead-capture.invalid');
  IF v <> 'unsubscribed' THEN RAISE EXCEPTION 'probe: unsubscribe returned %', v; END IF;
  v := smarter_private.fn_lead_capture_upsert(repeat('p', 40), '100000000000003', 'stop.probe@lead-capture.invalid',
         'Stop Probe', null, null, now());
  IF v <> 'unsubscribed' THEN RAISE EXCEPTION 'probe: opted-out email was re-added (%)', v; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_stats
DO $probe$
DECLARE v json;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('p', 40), 'UTF8')), 'hex'), 'migration probe');
  v := smarter_private.fn_lead_capture_stats(repeat('p', 40));
  IF v->>'leads' IS NULL OR v->>'with_account' IS NULL THEN RAISE EXCEPTION 'probe: stats returned %', v; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The Mac lead watcher's key (only its SHA-256 fingerprint is stored; the key itself stays on the Mac).
insert into smarter_private.lead_capture_keys (key_hash, label)
values ('94ba0df8924e4358578ce7205d015b66f28d0be4d8593744cc7a21670be8d63d', 'Mac Studio lead watcher')
on conflict (key_hash) do nothing;

COMMIT;
