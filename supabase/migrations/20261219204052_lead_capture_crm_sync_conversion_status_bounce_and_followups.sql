-- 20261219204052_lead_capture_crm_sync_conversion_status_bounce_and_followups.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY (owner, 2026-12-19, approving full end-to-end
-- lead pipeline hardening and enhancements):
--  1. Bridges smarter_private.lead_contacts into public.meta_lead_ads_intake on
--     every upsert AND backfills existing leads, closing the 0-row CRM gap so
--     Meta Conversions API for CRM matches signups and purchases immediately.
--  2. Adds atomic cross-system welcome-email claiming (fn_lead_capture_welcome_claim
--     and service_role bridge fn_service_lead_welcome_claim) so the Mac Lead
--     Watcher and World Hub /api/webhooks/meta-leads can never double-email a lead.
--  3. Adds hard-bounce suppression (fn_lead_capture_bounce) using canonical
--     source = 'resend_bounce' and is_active = false, protecting domain reputation.
--  4. Adds read-only per-lead conversion & delivery status (fn_lead_capture_day_status)
--     joining auth.users + public.profiles (signed_up, username, is_vip, vip_tier)
--     for End-of-Day and Weekly verification summary emails.
--  5. Adds 24h / 72h non-converter follow-up queue & atomic claim
--     (fn_lead_capture_followup_due, fn_lead_capture_followup_mark) strictly
--     excluding accounts that already signed up, opted out, or bounced.
--  6. Adds service_role-only RPCs in public for World Hub admin Leads CRM
--     (fn_admin_leads_list, fn_admin_lead_update), key check for prefill links
--     (fn_service_lead_key_ok), and cloud watcher heartbeat health
--     (fn_service_lead_pipeline_health).
--
-- Security & lock safety:
--  - Every function revokes EXECUTE from PUBLIC, anon and authenticated.
--  - Every smarter_private function checks fn_lead_capture_key_ok(p_key) first.
--  - Nobody who opted out or bounced is ever re-subscribed.
--  - sms_marketing_consent remains false (no SMS list row created; TCPA).
--  - One transaction with lock_timeout = '2s'; touches only low-volume lead tables.
--
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'smarter_private' AND table_name = 'lead_contacts' AND column_name = 'welcome_email_sent_at') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'smarter_private' AND table_name = 'lead_contacts' AND column_name = 'followup_24h_sent_at') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'smarter_private' AND table_name = 'lead_contacts' AND column_name = 'bounced_at') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'smarter_private' AND table_name = 'lead_contacts' AND column_name = 'admin_status') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_welcome_claim(text,text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_welcome_claim(text,text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_bounce(text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_bounce(text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_day_status(text,text[])', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_day_status(text,text[])', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_followup_due(text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_followup_due(text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_followup_mark(text,text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_followup_mark(text,text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_admin_leads_list(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_admin_leads_list(integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_admin_lead_update(text,text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_admin_lead_update(text,text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_service_lead_key_ok(text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_service_lead_key_ok(text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_service_lead_pipeline_health()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_service_lead_pipeline_health()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_service_lead_welcome_claim(text,text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_service_lead_welcome_claim(text,text,text)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE smarter_private.lead_contacts
  ADD COLUMN IF NOT EXISTS ad_id text CHECK (ad_id IS NULL OR length(ad_id) <= 64),
  ADD COLUMN IF NOT EXISTS form_id text CHECK (form_id IS NULL OR length(form_id) <= 64),
  ADD COLUMN IF NOT EXISTS welcome_email_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS welcome_email_source text CHECK (welcome_email_source IS NULL OR welcome_email_source IN ('mac_watcher', 'meta_webhook', 'backfill')),
  ADD COLUMN IF NOT EXISTS followup_24h_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS followup_72h_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS bounced_at timestamptz,
  ADD COLUMN IF NOT EXISTS replied_at timestamptz,
  ADD COLUMN IF NOT EXISTS admin_status text NOT NULL DEFAULT 'new' CHECK (admin_status IN ('new', 'contacted', 'joined', 'bad_number', 'archived')),
  ADD COLUMN IF NOT EXISTS admin_notes text CHECK (admin_notes IS NULL OR length(admin_notes) <= 2000);

CREATE INDEX IF NOT EXISTS idx_lead_contacts_email ON smarter_private.lead_contacts (email) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lead_contacts_submitted_at ON smarter_private.lead_contacts (submitted_at DESC);

-- Refresh matched_user_id for existing contacts that have since created an account.
UPDATE smarter_private.lead_contacts lc
SET matched_user_id = u.id,
    updated_at = now()
FROM auth.users u
JOIN public.profiles p ON p.id = u.id
WHERE lc.email IS NOT NULL
  AND lower(u.email) = lc.email
  AND lc.matched_user_id IS NULL;

-- Mark existing historical leads as welcomed (backfill) so neither system double-emails them.
UPDATE smarter_private.lead_contacts
SET welcome_email_sent_at = coalesce(welcome_email_sent_at, submitted_at),
    welcome_email_source  = coalesce(welcome_email_source, 'backfill')
WHERE email IS NOT NULL
  AND welcome_email_sent_at IS NULL;

-- Backfill public.meta_lead_ads_intake from smarter_private.lead_contacts so Meta CAPI for CRM
-- immediately has hashed-email -> leadgen_id mappings for every existing Facebook lead.
INSERT INTO public.meta_lead_ads_intake
  (leadgen_id, ad_id, form_id, email_sha256, first_name, welcome_email_sent_at, welcome_email_id, matched_user_id, matched_at, created_at)
SELECT
  lc.meta_lead_id,
  lc.ad_id,
  lc.form_id,
  encode(sha256(convert_to(lc.email, 'UTF8')), 'hex'),
  left(nullif(split_part(btrim(coalesce(lc.full_name, '')), ' ', 1), ''), 64),
  lc.welcome_email_sent_at,
  coalesce(lc.welcome_email_source, 'backfill'),
  lc.matched_user_id,
  case when lc.matched_user_id is not null then coalesce(lc.updated_at, lc.submitted_at) else null end,
  lc.submitted_at
FROM smarter_private.lead_contacts lc
WHERE lc.email IS NOT NULL
ON CONFLICT (leadgen_id) DO UPDATE SET
  email_sha256          = excluded.email_sha256,
  first_name            = coalesce(public.meta_lead_ads_intake.first_name, excluded.first_name),
  welcome_email_sent_at = coalesce(public.meta_lead_ads_intake.welcome_email_sent_at, excluded.welcome_email_sent_at),
  welcome_email_id      = coalesce(public.meta_lead_ads_intake.welcome_email_id, excluded.welcome_email_id),
  matched_user_id       = coalesce(public.meta_lead_ads_intake.matched_user_id, excluded.matched_user_id),
  matched_at            = coalesce(public.meta_lead_ads_intake.matched_at, excluded.matched_at);

-- Upgrade fn_lead_capture_upsert (same 7-arg signature): preserves zero-resubscribe guarantee
-- and mirrors every real lead into public.meta_lead_ads_intake for Meta CAPI CRM matching.
create or replace function smarter_private.fn_lead_capture_upsert(
  p_key text,
  p_lead_id text,
  p_email text,
  p_full_name text,
  p_phone text,
  p_ad_name text,
  p_submitted_at timestamptz
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_status text;
  v_active boolean;
  v_user uuid;
  v_first text;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  if p_lead_id is null or p_lead_id !~ '^[0-9]{5,30}$' then
    raise exception 'invalid lead id' using errcode = '22023';
  end if;
  v_email := smarter_private.fn_lead_capture_norm_email(p_email);
  v_first := left(nullif(split_part(btrim(coalesce(p_full_name, '')), ' ', 1), ''), 64);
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

  if v_email is not null then
    insert into public.meta_lead_ads_intake
      (leadgen_id, email_sha256, first_name, matched_user_id, matched_at, created_at)
    values (
      p_lead_id,
      encode(sha256(convert_to(v_email, 'UTF8')), 'hex'),
      v_first,
      v_user,
      case when v_user is not null then coalesce(p_submitted_at, now()) else null end,
      coalesce(p_submitted_at, now())
    )
    on conflict (leadgen_id) do update set
      first_name      = coalesce(public.meta_lead_ads_intake.first_name, excluded.first_name),
      matched_user_id = coalesce(public.meta_lead_ads_intake.matched_user_id, excluded.matched_user_id),
      matched_at      = coalesce(public.meta_lead_ads_intake.matched_at, excluded.matched_at);
  end if;

  return v_status;
end $$;
revoke all on function smarter_private.fn_lead_capture_upsert(text, text, text, text, text, text, timestamptz) from public, anon, authenticated;

-- Atomic cross-system welcome-email claim so Mac Watcher and World Hub webhook can never double-email a lead.
create or replace function smarter_private.fn_lead_capture_welcome_claim(
  p_key text,
  p_lead_id text,
  p_source text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_bounced timestamptz;
  v_sent timestamptz;
  v_active boolean;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  if p_lead_id is null or p_lead_id !~ '^[0-9]{5,30}$' then
    raise exception 'invalid lead id' using errcode = '22023';
  end if;
  if p_source is null or p_source not in ('mac_watcher', 'meta_webhook') then
    raise exception 'invalid welcome source' using errcode = '22023';
  end if;

  select email, bounced_at, welcome_email_sent_at
    into v_email, v_bounced, v_sent
    from smarter_private.lead_contacts
   where meta_lead_id = p_lead_id
   for update;

  if v_sent is not null then
    return 'already_sent';
  end if;

  if exists (
    select 1 from public.meta_lead_ads_intake
     where leadgen_id = p_lead_id and welcome_email_sent_at is not null
  ) then
    update smarter_private.lead_contacts
       set welcome_email_sent_at = coalesce(welcome_email_sent_at, now()),
           welcome_email_source  = coalesce(welcome_email_source, 'meta_webhook'),
           updated_at = now()
     where meta_lead_id = p_lead_id;
    return 'already_sent';
  end if;

  if v_bounced is not null then
    return 'suppressed';
  end if;

  if v_email is not null then
    if exists (
      select 1 from smarter_private.lead_contacts
       where email = v_email and meta_lead_id <> p_lead_id and welcome_email_sent_at is not null
    ) then
      return 'already_sent';
    end if;

    select is_active into v_active from public.newsletter_subscribers where email = v_email;
    if v_active is false then
      return 'suppressed';
    end if;

    if exists (
      select 1 from auth.users u join public.profiles p on p.id = u.id
       where lower(u.email) = v_email
    ) then
      return 'has_account';
    end if;
  end if;

  update smarter_private.lead_contacts
     set welcome_email_sent_at = now(),
         welcome_email_source  = p_source,
         updated_at = now()
   where meta_lead_id = p_lead_id;

  update public.meta_lead_ads_intake
     set welcome_email_sent_at = coalesce(welcome_email_sent_at, now()),
         welcome_email_id      = coalesce(welcome_email_id, p_source)
   where leadgen_id = p_lead_id;

  return 'claimed';
end $$;
revoke all on function smarter_private.fn_lead_capture_welcome_claim(text, text, text) from public, anon, authenticated;

-- Hard-bounce suppression: marks lead_contacts.bounced_at and suppresses newsletter_subscribers
-- with canonical source = 'resend_bounce' and is_active = false. Never re-activates anyone.
create or replace function smarter_private.fn_lead_capture_bounce(
  p_key text,
  p_email text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_was_active boolean;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  v_email := smarter_private.fn_lead_capture_norm_email(p_email);
  if v_email is null then
    return 'invalid';
  end if;

  update smarter_private.lead_contacts
     set bounced_at  = coalesce(bounced_at, now()),
         list_status = 'unsubscribed',
         updated_at  = now()
   where email = v_email;

  select bool_or(is_active is distinct from false) into v_was_active
    from public.newsletter_subscribers where email = v_email;

  if v_was_active is not null then
    update public.newsletter_subscribers
       set is_active = false,
           unsubscribed_at = coalesce(unsubscribed_at, now()),
           source = case when source in ('resend_complaint', 'resend_bounce')
                         then source else 'resend_bounce' end
     where email = v_email;
    return case when v_was_active then 'suppressed' else 'already_suppressed' end;
  end if;

  insert into public.newsletter_subscribers (email, source, is_active, subscribed_at, unsubscribed_at)
  values (v_email, 'resend_bounce', false, null, now())
  on conflict (email) do nothing;
  return 'suppressed';
end $$;
revoke all on function smarter_private.fn_lead_capture_bounce(text, text) from public, anon, authenticated;

-- Read-only per-lead live conversion & delivery status for End-of-Day and Weekly summaries.
create or replace function smarter_private.fn_lead_capture_day_status(
  p_key text,
  p_lead_ids text[]
)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v json;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  if p_lead_ids is null or coalesce(array_length(p_lead_ids, 1), 0) = 0 then
    return '{}'::json;
  end if;

  select coalesce(json_object_agg(row_data.meta_lead_id, row_data.info), '{}'::json)
    into v
    from (
      select
        lc.meta_lead_id,
        json_build_object(
          'signed_up',         (acc.user_id is not null),
          'username',          acc.username,
          'signed_up_at',      acc.signed_up_at,
          'is_vip',            coalesce(acc.is_vip, false),
          'vip_tier',          acc.vip_tier,
          'list_active',       ns.is_active,
          'bounced',           (lc.bounced_at is not null),
          'unsubscribed',      (ns.is_active is false),
          'welcome_sent',      (lc.welcome_email_sent_at is not null),
          'followup_24h_sent', (lc.followup_24h_sent_at is not null),
          'followup_72h_sent', (lc.followup_72h_sent_at is not null),
          'capi_synced',       (mi.leadgen_id is not null)
        ) as info
      from smarter_private.lead_contacts lc
      left join public.newsletter_subscribers ns on ns.email = lc.email
      left join public.meta_lead_ads_intake mi on mi.leadgen_id = lc.meta_lead_id
      left join lateral (
        select u.id as user_id, p.username, p.created_at as signed_up_at,
               (coalesce(p.is_vip, false) and (p.vip_expires_at is null or p.vip_expires_at > now())) as is_vip,
               p.vip_tier
          from auth.users u
          join public.profiles p on p.id = u.id
         where lc.email is not null and lower(u.email) = lc.email
         order by p.created_at asc
         limit 1
      ) acc on true
      where lc.meta_lead_id = any(p_lead_ids[1:500])
    ) row_data;

  return v;
end $$;
revoke all on function smarter_private.fn_lead_capture_day_status(text, text[]) from public, anon, authenticated;

-- Returns real leads due for a 24h or 72h non-converter follow-up email (strictly excludes
-- accounts that already signed up, bounced, or opted out, and leads older than 6 days).
create or replace function smarter_private.fn_lead_capture_followup_due(
  p_key text
)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v json;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;

  select coalesce(json_agg(q order by q.submitted_at asc), '[]'::json)
    into v
    from (
      select distinct on (lc.email)
        lc.meta_lead_id as lead_id,
        lc.email,
        lc.full_name,
        lc.phone,
        lc.ad_name,
        lc.submitted_at,
        case
          when lc.followup_24h_sent_at is null and lc.welcome_email_sent_at <= now() - interval '24 hours'
            then '24h'
          when lc.followup_24h_sent_at is not null and lc.followup_72h_sent_at is null
               and lc.welcome_email_sent_at <= now() - interval '72 hours'
            then '72h'
        end as stage
      from smarter_private.lead_contacts lc
      left join public.newsletter_subscribers ns on ns.email = lc.email
      where lc.email is not null
        and lc.bounced_at is null
        and coalesce(ns.is_active, true) = true
        and lc.welcome_email_sent_at is not null
        and lc.submitted_at >= now() - interval '6 days'
        and (
          (lc.followup_24h_sent_at is null and lc.welcome_email_sent_at <= now() - interval '24 hours')
          or (lc.followup_24h_sent_at is not null and lc.followup_72h_sent_at is null
              and lc.welcome_email_sent_at <= now() - interval '72 hours')
        )
        and not exists (
          select 1 from auth.users u join public.profiles p on p.id = u.id
           where lower(u.email) = lc.email
        )
      order by lc.email, lc.submitted_at desc
      limit 25
    ) q;

  return v;
end $$;
revoke all on function smarter_private.fn_lead_capture_followup_due(text) from public, anon, authenticated;

-- Atomically marks a 24h or 72h follow-up BEFORE sending so a crash can never double-send.
create or replace function smarter_private.fn_lead_capture_followup_mark(
  p_key text,
  p_lead_id text,
  p_stage text
)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  if p_lead_id is null or p_lead_id !~ '^[0-9]{5,30}$' then
    raise exception 'invalid lead id' using errcode = '22023';
  end if;
  if p_stage = '24h' then
    update smarter_private.lead_contacts
       set followup_24h_sent_at = now(), updated_at = now()
     where meta_lead_id = p_lead_id and followup_24h_sent_at is null;
    return case when found then 'marked' else 'already_sent' end;
  elsif p_stage = '72h' then
    update smarter_private.lead_contacts
       set followup_72h_sent_at = now(), updated_at = now()
     where meta_lead_id = p_lead_id and followup_72h_sent_at is null;
    return case when found then 'marked' else 'already_sent' end;
  else
    raise exception 'invalid followup stage' using errcode = '22023';
  end if;
end $$;
revoke all on function smarter_private.fn_lead_capture_followup_mark(text, text, text) from public, anon, authenticated;

-- Records a human lead reply timestamp on smarter_private.lead_contacts.
create or replace function smarter_private.fn_lead_capture_record_reply(
  p_key text,
  p_email text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  v_email := smarter_private.fn_lead_capture_norm_email(p_email);
  if v_email is null then
    return 'invalid';
  end if;
  update smarter_private.lead_contacts
     set replied_at = now(), updated_at = now()
   where email = v_email;
  return case when found then 'recorded' else 'not_found' end;
end $$;
revoke all on function smarter_private.fn_lead_capture_record_reply(text, text) from public, anon, authenticated;

-- ── service_role-only bridge RPCs for World Hub server endpoints ──────────────
-- Zero browser access (revoked from PUBLIC, anon, authenticated; granted ONLY to service_role).

create or replace function public.fn_service_lead_key_ok(p_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  return smarter_private.fn_lead_capture_key_ok(p_key);
end $$;
revoke all on function public.fn_service_lead_key_ok(text) from public, anon, authenticated;
grant execute on function public.fn_service_lead_key_ok(text) to service_role;

create or replace function public.fn_service_lead_welcome_claim(
  p_lead_id text,
  p_email text,
  p_source text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_active boolean;
begin
  if p_lead_id is null or p_lead_id !~ '^[0-9]{5,30}$' then
    return 'invalid';
  end if;
  if p_source is null or p_source not in ('mac_watcher', 'meta_webhook') then
    return 'invalid';
  end if;
  v_email := smarter_private.fn_lead_capture_norm_email(p_email);

  if exists (
    select 1 from smarter_private.lead_contacts
     where meta_lead_id = p_lead_id and welcome_email_sent_at is not null
  ) or exists (
    select 1 from public.meta_lead_ads_intake
     where leadgen_id = p_lead_id and welcome_email_sent_at is not null
  ) then
    return 'already_sent';
  end if;

  if v_email is not null then
    if exists (
      select 1 from smarter_private.lead_contacts
       where email = v_email and (welcome_email_sent_at is not null or bounced_at is not null)
    ) then
      return 'already_sent';
    end if;
    select is_active into v_active from public.newsletter_subscribers where email = v_email;
    if v_active is false then
      return 'suppressed';
    end if;
    if exists (
      select 1 from auth.users u join public.profiles p on p.id = u.id
       where lower(u.email) = v_email
    ) then
      return 'has_account';
    end if;
  end if;

  update smarter_private.lead_contacts
     set welcome_email_sent_at = coalesce(welcome_email_sent_at, now()),
         welcome_email_source  = coalesce(welcome_email_source, p_source),
         updated_at = now()
   where meta_lead_id = p_lead_id;

  update public.meta_lead_ads_intake
     set welcome_email_sent_at = coalesce(welcome_email_sent_at, now()),
         welcome_email_id      = coalesce(welcome_email_id, p_source)
   where leadgen_id = p_lead_id;

  return 'claimed';
end $$;
revoke all on function public.fn_service_lead_welcome_claim(text, text, text) from public, anon, authenticated;
grant execute on function public.fn_service_lead_welcome_claim(text, text, text) to service_role;

create or replace function public.fn_admin_leads_list(p_limit integer default 300)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 300), 1000));
  v json;
begin
  select json_build_object(
    'leads', coalesce((
      select json_agg(r order by r.submitted_at desc)
        from (
          select
            lc.meta_lead_id as lead_id,
            lc.full_name,
            lc.email,
            lc.phone,
            lc.ad_name,
            lc.submitted_at,
            lc.list_status,
            lc.welcome_email_sent_at,
            lc.welcome_email_source,
            lc.followup_24h_sent_at,
            lc.followup_72h_sent_at,
            lc.bounced_at,
            lc.replied_at,
            lc.admin_status,
            lc.admin_notes,
            (acc.user_id is not null) as signed_up,
            acc.username,
            acc.signed_up_at,
            coalesce(acc.is_vip, false) as is_vip,
            acc.vip_tier,
            ns.is_active as list_active,
            (mi.leadgen_id is not null) as capi_synced,
            mi.matched_at as capi_matched_at
          from smarter_private.lead_contacts lc
          left join public.newsletter_subscribers ns on ns.email = lc.email
          left join public.meta_lead_ads_intake mi on mi.leadgen_id = lc.meta_lead_id
          left join lateral (
            select u.id as user_id, p.username, p.created_at as signed_up_at,
                   (coalesce(p.is_vip, false) and (p.vip_expires_at is null or p.vip_expires_at > now())) as is_vip,
                   p.vip_tier
              from auth.users u
              join public.profiles p on p.id = u.id
             where lc.email is not null and lower(u.email) = lc.email
             order by p.created_at asc
             limit 1
          ) acc on true
          order by lc.submitted_at desc
          limit v_limit
        ) r
    ), '[]'::json),
    'watcher', (
      select json_build_object(
        'last_used_at', max(last_used_at),
        'active_keys',  count(*) filter (where revoked_at is null)
      )
      from smarter_private.lead_capture_keys
    )
  ) into v;
  return v;
end $$;
revoke all on function public.fn_admin_leads_list(integer) from public, anon, authenticated;
grant execute on function public.fn_admin_leads_list(integer) to service_role;

create or replace function public.fn_admin_lead_update(
  p_lead_id text,
  p_admin_status text,
  p_admin_notes text
)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v json;
begin
  if p_lead_id is null or p_lead_id !~ '^[0-9]{5,30}$' then
    raise exception 'invalid lead id' using errcode = '22023';
  end if;
  if p_admin_status is not null and p_admin_status not in ('new', 'contacted', 'joined', 'bad_number', 'archived') then
    raise exception 'invalid admin status' using errcode = '22023';
  end if;
  update smarter_private.lead_contacts
     set admin_status = coalesce(p_admin_status, admin_status),
         admin_notes  = case when p_admin_notes is null then admin_notes else left(p_admin_notes, 2000) end,
         updated_at   = now()
   where meta_lead_id = p_lead_id
   returning json_build_object(
     'lead_id', meta_lead_id,
     'admin_status', admin_status,
     'admin_notes', admin_notes,
     'updated_at', updated_at
   ) into v;
  return v;
end $$;
revoke all on function public.fn_admin_lead_update(text, text, text) from public, anon, authenticated;
grant execute on function public.fn_admin_lead_update(text, text, text) to service_role;

create or replace function public.fn_service_lead_pipeline_health()
returns json language plpgsql security definer set search_path = '' as $$
declare
  v json;
begin
  select json_build_object(
    'total_leads',          (select count(*) from smarter_private.lead_contacts),
    'capi_intake_rows',     (select count(*) from public.meta_lead_ads_intake),
    'last_lead_at',         (select max(submitted_at) from smarter_private.lead_contacts),
    'watcher_last_used_at', (select max(last_used_at) from smarter_private.lead_capture_keys where revoked_at is null),
    'active_keys',          (select count(*) from smarter_private.lead_capture_keys where revoked_at is null)
  ) into v;
  return v;
end $$;
revoke all on function public.fn_service_lead_pipeline_health() from public, anon, authenticated;
grant execute on function public.fn_service_lead_pipeline_health() to service_role;

-- ── Rollback-only subtransaction probes for every new/updated function ────────

-- @probe-for: smarter_private.fn_lead_capture_upsert
DO $probe$
DECLARE v text; c int;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('r', 40), 'UTF8')), 'hex'), 'migration probe');
  v := smarter_private.fn_lead_capture_upsert(repeat('r', 40), '200000000000001', 'Crm.Probe@Lead-Capture.invalid',
         'Crm Probe', '+15555550101', 'probe-ad', now());
  IF v <> 'added' THEN RAISE EXCEPTION 'probe: upsert returned %', v; END IF;
  SELECT count(*) INTO c FROM public.meta_lead_ads_intake WHERE leadgen_id = '200000000000001';
  IF c <> 1 THEN RAISE EXCEPTION 'probe: meta_lead_ads_intake mirror missing'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_welcome_claim
DO $probe$
DECLARE v1 text; v2 text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('r', 40), 'UTF8')), 'hex'), 'migration probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('r', 40), '200000000000002', 'Claim.Probe@Lead-Capture.invalid',
         'Claim Probe', '+15555550102', 'probe-ad', now());
  v1 := smarter_private.fn_lead_capture_welcome_claim(repeat('r', 40), '200000000000002', 'mac_watcher');
  v2 := smarter_private.fn_lead_capture_welcome_claim(repeat('r', 40), '200000000000002', 'meta_webhook');
  IF v1 <> 'claimed' OR v2 <> 'already_sent' THEN
    RAISE EXCEPTION 'probe: welcome_claim returned % / %', v1, v2;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_bounce
DO $probe$
DECLARE v1 text; v2 text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('r', 40), 'UTF8')), 'hex'), 'migration probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('r', 40), '200000000000003', 'Bounce.Probe@Lead-Capture.invalid',
         'Bounce Probe', null, null, now());
  v1 := smarter_private.fn_lead_capture_bounce(repeat('r', 40), 'Bounce.Probe@Lead-Capture.invalid');
  v2 := smarter_private.fn_lead_capture_upsert(repeat('r', 40), '200000000000004', 'Bounce.Probe@Lead-Capture.invalid',
         'Bounce Probe', null, null, now());
  IF v1 <> 'suppressed' OR v2 <> 'unsubscribed' THEN
    RAISE EXCEPTION 'probe: bounce returned % / re-add returned %', v1, v2;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_day_status
DO $probe$
DECLARE v json;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('r', 40), 'UTF8')), 'hex'), 'migration probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('r', 40), '200000000000005', 'Day.Probe@Lead-Capture.invalid',
         'Day Probe', null, 'probe-ad', now());
  v := smarter_private.fn_lead_capture_day_status(repeat('r', 40), array['200000000000005']);
  IF (v->'200000000000005'->>'capi_synced') <> 'true' THEN
    RAISE EXCEPTION 'probe: day_status returned %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_followup_due
DO $probe$
DECLARE v json;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('r', 40), 'UTF8')), 'hex'), 'migration probe');
  v := smarter_private.fn_lead_capture_followup_due(repeat('r', 40));
  IF v IS NULL THEN RAISE EXCEPTION 'probe: followup_due returned null'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_followup_mark
DO $probe$
DECLARE v1 text; v2 text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('r', 40), 'UTF8')), 'hex'), 'migration probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('r', 40), '200000000000006', 'Fu.Probe@Lead-Capture.invalid',
         'Fu Probe', null, 'probe-ad', now());
  v1 := smarter_private.fn_lead_capture_followup_mark(repeat('r', 40), '200000000000006', '24h');
  v2 := smarter_private.fn_lead_capture_followup_mark(repeat('r', 40), '200000000000006', '24h');
  IF v1 <> 'marked' OR v2 <> 'already_sent' THEN
    RAISE EXCEPTION 'probe: followup_mark returned % / %', v1, v2;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_record_reply
DO $probe$
DECLARE v text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('r', 40), 'UTF8')), 'hex'), 'migration probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('r', 40), '200000000000007', 'Reply.Probe@Lead-Capture.invalid',
         'Reply Probe', null, 'probe-ad', now());
  v := smarter_private.fn_lead_capture_record_reply(repeat('r', 40), 'Reply.Probe@Lead-Capture.invalid');
  IF v <> 'recorded' THEN RAISE EXCEPTION 'probe: record_reply returned %', v; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_service_lead_key_ok
DO $probe$
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('r', 40), 'UTF8')), 'hex'), 'migration probe');
  IF NOT public.fn_service_lead_key_ok(repeat('r', 40)) THEN RAISE EXCEPTION 'probe: service key_ok refused'; END IF;
  IF public.fn_service_lead_key_ok(repeat('s', 40)) THEN RAISE EXCEPTION 'probe: service key_ok accepted bad key'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_service_lead_welcome_claim
DO $probe$
DECLARE v1 text; v2 text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('r', 40), 'UTF8')), 'hex'), 'migration probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('r', 40), '200000000000008', 'SvcClaim.Probe@Lead-Capture.invalid',
         'Svc Probe', null, 'probe-ad', now());
  v1 := public.fn_service_lead_welcome_claim('200000000000008', 'SvcClaim.Probe@Lead-Capture.invalid', 'meta_webhook');
  v2 := public.fn_service_lead_welcome_claim('200000000000008', 'SvcClaim.Probe@Lead-Capture.invalid', 'mac_watcher');
  IF v1 <> 'claimed' OR v2 <> 'already_sent' THEN
    RAISE EXCEPTION 'probe: service_welcome_claim returned % / %', v1, v2;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_admin_leads_list
DO $probe$
DECLARE v json;
BEGIN
  v := public.fn_admin_leads_list(5);
  IF v->'leads' IS NULL OR v->'watcher' IS NULL THEN RAISE EXCEPTION 'probe: admin_leads_list invalid'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_admin_lead_update
DO $probe$
DECLARE v json;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('r', 40), 'UTF8')), 'hex'), 'migration probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('r', 40), '200000000000009', 'Upd.Probe@Lead-Capture.invalid',
         'Upd Probe', null, 'probe-ad', now());
  v := public.fn_admin_lead_update('200000000000009', 'contacted', 'Called back');
  IF v->>'admin_status' <> 'contacted' THEN RAISE EXCEPTION 'probe: admin_lead_update returned %', v; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_service_lead_pipeline_health
DO $probe$
DECLARE v json;
BEGIN
  v := public.fn_service_lead_pipeline_health();
  IF v->>'total_leads' IS NULL THEN RAISE EXCEPTION 'probe: pipeline_health returned %', v; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
