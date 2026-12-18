-- 20261218135730_marketing_list_emails_stay_lowercase_and_lead_stop_is_an_unsubscribe.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY (owner, 2026-12-18, approving the lead-capture
-- work and asking that every fix be hardened, verbatim): "ONCE YOU ARE
-- COMPLETED AND VERIFIED THAT EVERY SINGLE FIX WAS HARD CODED AND FIXED
-- (WITHOUT PATCHES) YOU NEED TO GO BACK THROUGH EACH ONE, FIGURE OUT WHY IT
-- BROKE AND HOW. THEN HARDEN EACH AND EVERY ONE OF THE ISSUES THAT YOU FIXED SO
-- THEY CAN'T BREAK OR REGRESS AGAIN!"
--
-- Migration 20261218031046 promises that nobody who opted out of the marketing
-- list is ever put back on it. A rolled-back test against production on
-- 2026-12-18 (DML only, ended by RAISE, nothing kept) found two ways round that
-- promise, both outside the lead functions themselves:
--
--  1. CAPITAL LETTERS. public.newsletter_subscribers keys a person on
--     UNIQUE (email), and that comparison is case-sensitive. An opt-out stored as
--     'Name@Example.com' and a lead arriving as 'name@example.com' are two rows,
--     so the lead's ON CONFLICT (email) DO NOTHING never sees the opt-out and the
--     person is subscribed again (test result: mixedcase_optout_readd=added). A
--     STOP for 'name@example.com' likewise missed an active 'Name@...' row. Every
--     writer today happens to lowercase (the World Hub subscribe API, the Resend
--     webhook, the promo import, these lead functions), and no row has a capital
--     letter (measured 2026-12-18: 0 of 123). That is a habit, not a rule: one
--     new writer that forgets breaks the promise silently.
--     FIX AT THE ROOT: the table itself now stores every address lowercased and
--     trimmed. A BEFORE trigger lowercases on every INSERT and every UPDATE OF
--     email, and a validated CHECK refuses anything else, so UNIQUE (email) is a
--     case-insensitive key and every "where email = <normalized>" is exact. The
--     trigger is named trg_newsletter_subscribers_a_... so it fires before
--     trg_newsletter_subscribers_blocks_suppressed_sms (BEFORE triggers fire in
--     name order) and that guard also sees the normalized 'sms:' prefix.
--
--  2. A STOP THAT OTHER CODE DID NOT RECOGNISE AS A STOP. The lead STOP set
--     is_active = false but left source = 'facebook_lead_ad'. The rest of the
--     site recognises an explicit opt-out by source: the World Hub "keep me
--     subscribed" link (pages/api/news/subscribe.js) refuses to re-activate only
--     sources 'unsubscribe', 'resend_complaint' and 'resend_bounce', and the
--     site's own unsubscribe writes source = 'unsubscribe'. So a lead who replied
--     STOP and later clicked a stale keep link from an older email would have
--     been re-subscribed.
--     FIX AT THE ROOT: fn_lead_capture_unsubscribe now writes the same record the
--     site's own unsubscribe writes (is_active false, unsubscribed_at, source
--     'unsubscribe'), on every row for that address, including one that was
--     already inactive for a softer reason (a snooze or wire-only preference),
--     while a complaint or bounce source is kept as it is. The ad the lead came
--     from stays in smarter_private.lead_contacts.
--
-- Locks: newsletter_subscribers is a small, rarely written marketing table (123
-- rows), not one of the hot tables of CLAUDE.md section 2 rule 10, so no install
-- window is needed. One transaction with a short lock_timeout; if it is refused,
-- apply once later, never in a loop.
-- Pinned by tests/a-lead-can-never-be-resubscribed-and-no-browser-reaches-lead-capture.law.test.ts
-- Changelog: docs/changelog/2026-12-18-marketing-list-emails-stay-lowercase-and-a-lead-stop-is-an-unsubscribe.md
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_newsletter_subscribers_a_lowercases_email' AND tgrelid = 'public.newsletter_subscribers'::regclass AND NOT tgisinternal) AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'newsletter_subscribers_email_is_lowercase' AND conrelid = 'public.newsletter_subscribers'::regclass AND convalidated) AND NOT EXISTS (SELECT 1 FROM public.newsletter_subscribers WHERE email IS DISTINCT FROM lower(btrim(email))) AND position('''unsubscribe''' IN pg_get_functiondef('smarter_private.fn_lead_capture_unsubscribe(text,text)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_unsubscribe(text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_unsubscribe(text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_newsletter_subscribers_lowercases_email()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_newsletter_subscribers_lowercases_email()', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '2s';

-- Refuse rather than guess if two rows would become the same address. Measured
-- 2026-12-18: no row has a capital letter or stray space, so this finds none.
do $$
begin
  if exists (
    select 1 from public.newsletter_subscribers
     where email is not null
     group by lower(btrim(email)) having count(*) > 1
  ) then
    raise exception 'newsletter_subscribers holds two rows for one address once lowercased; merge them by hand first'
      using errcode = '23505';
  end if;
end $$;

update public.newsletter_subscribers
   set email = lower(btrim(email))
 where email is distinct from lower(btrim(email));

create or replace function public.fn_newsletter_subscribers_lowercases_email()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.email is not null then
    new.email := lower(btrim(new.email));
  end if;
  return new;
end $$;
revoke all on function public.fn_newsletter_subscribers_lowercases_email() from public, anon, authenticated;

drop trigger if exists trg_newsletter_subscribers_a_lowercases_email on public.newsletter_subscribers;
create trigger trg_newsletter_subscribers_a_lowercases_email
  before insert or update of email on public.newsletter_subscribers
  for each row execute function public.fn_newsletter_subscribers_lowercases_email();

alter table public.newsletter_subscribers
  drop constraint if exists newsletter_subscribers_email_is_lowercase;
alter table public.newsletter_subscribers
  add constraint newsletter_subscribers_email_is_lowercase
  check (email = lower(btrim(email))) not valid;
alter table public.newsletter_subscribers
  validate constraint newsletter_subscribers_email_is_lowercase;

create or replace function smarter_private.fn_lead_capture_unsubscribe(p_key text, p_email text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_email text; v_was_active boolean;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  v_email := smarter_private.fn_lead_capture_norm_email(p_email);
  if v_email is null then return 'invalid'; end if;
  update smarter_private.lead_contacts set list_status = 'unsubscribed', updated_at = now() where email = v_email;
  select bool_or(is_active is distinct from false) into v_was_active
    from public.newsletter_subscribers where email = v_email;
  if v_was_active is not null then
    -- The same record the site's own unsubscribe writes, so every other writer
    -- (keep links, engagement stamps, the subscribe API) treats it as a STOP.
    update public.newsletter_subscribers
       set is_active = false,
           unsubscribed_at = coalesce(unsubscribed_at, now()),
           source = case when source in ('unsubscribe', 'resend_complaint', 'resend_bounce')
                         then source else 'unsubscribe' end
     where email = v_email;
    return case when v_was_active then 'unsubscribed' else 'already_unsubscribed' end;
  end if;
  insert into public.newsletter_subscribers (email, source, is_active, subscribed_at, unsubscribed_at)
  values (v_email, 'unsubscribe', false, null, now()) on conflict (email) do nothing;
  return 'unsubscribed';
end $$;
revoke all on function smarter_private.fn_lead_capture_unsubscribe(text, text) from public, anon, authenticated;

-- Proves both fixes on the live table before COMMIT, inside a subtransaction
-- that is always undone (scripts/ci/templates/function-probe.sql): a
-- capitalised address is stored lowercase, a lowercase lead does not re-add a
-- capitalised opt-out, and a STOP writes source 'unsubscribe' while a bounce
-- keeps its source. Any other outcome raises and rolls the migration back.
-- @probe-for: smarter_private.fn_lead_capture_unsubscribe
DO $probe$
declare
  v_key text := 'probe-' || md5(random()::text || clock_timestamp()::text);
  v_tag text := md5(random()::text || clock_timestamp()::text);
  v_out text;
  v_src text;
begin
  insert into smarter_private.lead_capture_keys (key_hash, label)
  values (encode(sha256(convert_to(v_key, 'UTF8')), 'hex'), 'install probe');
  insert into public.newsletter_subscribers (email, source, is_active)
  values ('  Probe.Optout.' || v_tag || '@Example.INVALID ', 'unsubscribe', false),
         ('probe.active.' || v_tag || '@example.invalid', 'facebook_lead_ad', true),
         ('probe.bounce.' || v_tag || '@example.invalid', 'resend_bounce', false);
  if not exists (select 1 from public.newsletter_subscribers
                  where email = 'probe.optout.' || v_tag || '@example.invalid') then
    raise exception 'probe: a capitalised address was not stored lowercase';
  end if;
  v_out := smarter_private.fn_lead_capture_upsert(v_key, '9999900001',
             'probe.optout.' || v_tag || '@example.invalid', null, null, null, now());
  if v_out <> 'unsubscribed' then
    raise exception 'probe: an opt-out was re-added (%)', v_out;
  end if;
  v_out := smarter_private.fn_lead_capture_unsubscribe(v_key, 'PROBE.ACTIVE.' || v_tag || '@example.invalid');
  select source into v_src from public.newsletter_subscribers
   where email = 'probe.active.' || v_tag || '@example.invalid' and is_active = false;
  if v_out <> 'unsubscribed' or v_src is distinct from 'unsubscribe' then
    raise exception 'probe: STOP did not record an unsubscribe (%, %)', v_out, v_src;
  end if;
  v_out := smarter_private.fn_lead_capture_unsubscribe(v_key, 'probe.bounce.' || v_tag || '@example.invalid');
  select source into v_src from public.newsletter_subscribers
   where email = 'probe.bounce.' || v_tag || '@example.invalid';
  if v_out <> 'already_unsubscribed' or v_src is distinct from 'resend_bounce' then
    raise exception 'probe: STOP overwrote a bounce (%, %)', v_out, v_src;
  end if;
  raise exception 'probe-unwind';
exception when raise_exception then
  if sqlerrm <> 'probe-unwind' then raise; end if;
end $probe$;

COMMIT;
