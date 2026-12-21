-- 20261221131058_lead_pipeline_atomic_claims_matched_user_and_capi_hardening.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS FIXES & HARDENS (owner deep forensic audit, 2026-12-21):
--  1. Phone-only Meta leads: drops NOT NULL on public.meta_lead_ads_intake.email_sha256
--     and enforces CHECK (email_sha256 IS NOT NULL OR phone_sha256 IS NOT NULL) so
--     phone-only leads no longer fail silently with SQLSTATE 23502.
--  2. Meta CAPI receipt deduplication: adds 'KingsClubJoined' and 'OfferAutoIssued'
--     to public.meta_conversion_receipts_event_name_check so those events store real
--     deduplication receipts instead of failing with SQLSTATE 23514.
--  3. Opt-out & hard-bounce concurrency race: replaces ON CONFLICT (email) DO NOTHING
--     in fn_lead_capture_unsubscribe & fn_lead_capture_bounce with atomic
--     ON CONFLICT (email) DO UPDATE SET is_active = false, and syncs
--     public.fn_record_lead_bounce to also set lead_contacts.list_status = 'unsubscribed'.
--  4. Full ad/form/phone attribution on upsert: adds smarter_private.fn_lead_capture_upsert_v2
--     (persisting ad_id, form_id, ad_name, phone_sha256 into both lead_contacts and
--     meta_lead_ads_intake, preserving existing matched_user_id from either table, never
--     clobbering 'unsubscribed' with 'no_email', and filtering u.deleted_at IS NULL).
--     Existing 7-arg fn_lead_capture_upsert delegates cleanly to _v2.
--  5. Atomic cross-system welcome claim + rollbackable unclaim: adds pg_advisory_xact_lock
--     serialization to fn_lead_capture_welcome_claim & fn_service_lead_welcome_claim,
--     checks matched_user_id + u.deleted_at IS NULL + meta_lead_ads_intake by email_sha256
--     + bounced_at -> 'suppressed', and adds fn_lead_capture_welcome_unclaim &
--     fn_service_lead_welcome_unclaim so SMTP/Resend failures release the claim cleanly.
--  6. Universal matched_user_id + lifetime VIP + u.deleted_at IS NULL awareness across
--     fn_lead_capture_day_status, fn_admin_leads_list, fn_lead_capture_stats, and
--     fn_lead_capture_followup_due (fixing conversion undercounting for phone-matched
--     OAuth signups and preventing follow-up chase emails to converted players).
--  7. Follow-up deduplication & cross-system coordination: fixes DISTINCT ON duplicate-email
--     bug in fn_lead_capture_followup_due, excludes Resend-scheduled/cancelled rows, replied
--     leads, joined/archived leads, orders oldest-first before LIMIT 25, returns ad_id/form_id,
--     hardens fn_lead_capture_followup_mark, and adds public.fn_service_lead_followup_eligible.
--  8. Admin CRM accuracy: fn_admin_leads_list filters revoked_at IS NULL on watcher heartbeat,
--     coalesces Resend welcome/follow-up telemetry, and returns full-table aggregate totals.
--
-- @live-proof: (SELECT (SELECT is_nullable = 'YES' FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'meta_lead_ads_intake' AND column_name = 'email_sha256') AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'meta_conversion_receipts_event_name_check' AND pg_get_constraintdef(oid) LIKE '%KingsClubJoined%') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_upsert_v2(text,text,text,text,text,text,timestamptz,text,text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_upsert_v2(text,text,text,text,text,text,timestamptz,text,text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_welcome_unclaim(text,text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_welcome_unclaim(text,text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.fn_lead_capture_record_reply(text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_lead_capture_record_reply(text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_service_lead_welcome_unclaim(text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_service_lead_welcome_unclaim(text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_service_lead_followup_eligible(text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_service_lead_followup_eligible(text,text)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '2s';

-- 1. Allow phone-only leads in public.meta_lead_ads_intake (must have at least email_sha256 or phone_sha256).
ALTER TABLE public.meta_lead_ads_intake
  ALTER COLUMN email_sha256 DROP NOT NULL;

ALTER TABLE public.meta_lead_ads_intake
  DROP CONSTRAINT IF EXISTS meta_lead_ads_intake_contact_hash_check;

ALTER TABLE public.meta_lead_ads_intake
  ADD CONSTRAINT meta_lead_ads_intake_contact_hash_check
  CHECK (email_sha256 IS NOT NULL OR phone_sha256 IS NOT NULL) NOT VALID;

ALTER TABLE public.meta_lead_ads_intake
  VALIDATE CONSTRAINT meta_lead_ads_intake_contact_hash_check;

-- 2. Expand meta_conversion_receipts_event_name_check so KingsClubJoined & OfferAutoIssued deduplicate cleanly.
ALTER TABLE public.meta_conversion_receipts
  DROP CONSTRAINT IF EXISTS meta_conversion_receipts_event_name_check;

ALTER TABLE public.meta_conversion_receipts
  ADD CONSTRAINT meta_conversion_receipts_event_name_check
  CHECK (event_name = ANY (ARRAY[
    'CompleteRegistration'::text,
    'PhoneVerified'::text,
    'FirstHandPlayed'::text,
    'FirstDrillCompleted'::text,
    'FirstTriviaCompleted'::text,
    'StartTrial'::text,
    'Purchase'::text,
    'KingsClubJoined'::text,
    'OfferAutoIssued'::text
  ])) NOT VALID;

ALTER TABLE public.meta_conversion_receipts
  VALIDATE CONSTRAINT meta_conversion_receipts_event_name_check;

-- 3. Backfill drifted matched_user_id & ad/form metadata between meta_lead_ads_intake and lead_contacts.
UPDATE smarter_private.lead_contacts lc
SET matched_user_id = mi.matched_user_id,
    ad_id           = coalesce(lc.ad_id, mi.ad_id),
    form_id         = coalesce(lc.form_id, mi.form_id),
    updated_at      = now()
FROM public.meta_lead_ads_intake mi
WHERE mi.leadgen_id = lc.meta_lead_id
  AND (
    (lc.matched_user_id IS NULL AND mi.matched_user_id IS NOT NULL)
    OR (lc.ad_id IS NULL AND mi.ad_id IS NOT NULL)
    OR (lc.form_id IS NULL AND mi.form_id IS NOT NULL)
  );

UPDATE public.meta_lead_ads_intake mi
SET matched_user_id = lc.matched_user_id,
    matched_at      = coalesce(mi.matched_at, lc.updated_at, lc.submitted_at),
    ad_name         = coalesce(mi.ad_name, lc.ad_name)
FROM smarter_private.lead_contacts lc
WHERE lc.meta_lead_id = mi.leadgen_id
  AND (
    (mi.matched_user_id IS NULL AND lc.matched_user_id IS NOT NULL)
    OR (mi.ad_name IS NULL AND lc.ad_name IS NOT NULL)
  );

-- 4. Full-attribution upsert v2 (and backwards-compatible 7-arg delegate).
create or replace function smarter_private.fn_lead_capture_upsert_v2(
  p_key text,
  p_lead_id text,
  p_email text,
  p_full_name text,
  p_phone text,
  p_ad_name text,
  p_submitted_at timestamptz,
  p_ad_id text default null,
  p_form_id text default null,
  p_phone_sha256 text default null
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_status text;
  v_active boolean;
  v_user uuid;
  v_existing_intake_user uuid;
  v_first text;
  v_ad_id text;
  v_form_id text;
  v_ad_name text;
  v_phone_sha text;
  v_email_sha text;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  if p_lead_id is null or p_lead_id !~ '^[0-9]{5,30}$' then
    raise exception 'invalid lead id' using errcode = '22023';
  end if;

  v_email := smarter_private.fn_lead_capture_norm_email(p_email);
  v_first := left(nullif(split_part(btrim(coalesce(p_full_name, '')), ' ', 1), ''), 64);
  v_ad_id := left(nullif(btrim(coalesce(p_ad_id, '')), ''), 64);
  v_form_id := left(nullif(btrim(coalesce(p_form_id, '')), ''), 64);
  v_ad_name := left(nullif(btrim(coalesce(p_ad_name, '')), ''), 200);
  v_phone_sha := case
    when p_phone_sha256 is not null and lower(btrim(p_phone_sha256)) ~ '^[0-9a-f]{64}$'
      then lower(btrim(p_phone_sha256))
    else null
  end;

  select matched_user_id into v_existing_intake_user
    from public.meta_lead_ads_intake
   where leadgen_id = p_lead_id;

  if v_email is not null then
    v_email_sha := encode(sha256(convert_to(v_email, 'UTF8')), 'hex');
    select u.id into v_user
      from auth.users u
      join public.profiles p on p.id = u.id
     where u.deleted_at is null
       and lower(u.email) = v_email
     order by p.created_at asc
     limit 1;
    v_user := coalesce(v_existing_intake_user, v_user);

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
    v_user := v_existing_intake_user;
    v_status := 'no_email';
  end if;

  insert into smarter_private.lead_contacts
    (meta_lead_id, email, full_name, phone, ad_name, ad_id, form_id, submitted_at, list_status, matched_user_id)
  values (
    p_lead_id, v_email, left(nullif(btrim(p_full_name), ''), 120),
    left(nullif(btrim(p_phone), ''), 32), v_ad_name, v_ad_id, v_form_id,
    coalesce(p_submitted_at, now()), v_status, v_user
  )
  on conflict (meta_lead_id) do update set
    email           = coalesce(smarter_private.lead_contacts.email, excluded.email),
    full_name       = coalesce(smarter_private.lead_contacts.full_name, excluded.full_name),
    phone           = coalesce(smarter_private.lead_contacts.phone, excluded.phone),
    ad_name         = coalesce(smarter_private.lead_contacts.ad_name, excluded.ad_name),
    ad_id           = coalesce(smarter_private.lead_contacts.ad_id, excluded.ad_id),
    form_id         = coalesce(smarter_private.lead_contacts.form_id, excluded.form_id),
    list_status     = case
      when smarter_private.lead_contacts.list_status = 'unsubscribed' then 'unsubscribed'
      when smarter_private.lead_contacts.list_status = 'added' and excluded.list_status <> 'unsubscribed' then 'added'
      else excluded.list_status
    end,
    matched_user_id = coalesce(smarter_private.lead_contacts.matched_user_id, excluded.matched_user_id),
    updated_at      = now();

  if v_email_sha is not null or v_phone_sha is not null then
    insert into public.meta_lead_ads_intake
      (leadgen_id, ad_id, form_id, ad_name, email_sha256, phone_sha256, first_name, matched_user_id, matched_at, created_at)
    values (
      p_lead_id,
      v_ad_id,
      v_form_id,
      v_ad_name,
      v_email_sha,
      v_phone_sha,
      v_first,
      v_user,
      case when v_user is not null then coalesce(p_submitted_at, now()) else null end,
      coalesce(p_submitted_at, now())
    )
    on conflict (leadgen_id) do update set
      ad_id           = coalesce(public.meta_lead_ads_intake.ad_id, excluded.ad_id),
      form_id         = coalesce(public.meta_lead_ads_intake.form_id, excluded.form_id),
      ad_name         = coalesce(public.meta_lead_ads_intake.ad_name, excluded.ad_name),
      email_sha256    = coalesce(public.meta_lead_ads_intake.email_sha256, excluded.email_sha256),
      phone_sha256    = coalesce(public.meta_lead_ads_intake.phone_sha256, excluded.phone_sha256),
      first_name      = coalesce(public.meta_lead_ads_intake.first_name, excluded.first_name),
      matched_user_id = coalesce(public.meta_lead_ads_intake.matched_user_id, excluded.matched_user_id),
      matched_at      = coalesce(public.meta_lead_ads_intake.matched_at, excluded.matched_at);
  end if;

  return v_status;
end $$;
revoke all on function smarter_private.fn_lead_capture_upsert_v2(text, text, text, text, text, text, timestamptz, text, text, text) from public, anon, authenticated;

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
begin
  return smarter_private.fn_lead_capture_upsert_v2(
    p_key, p_lead_id, p_email, p_full_name, p_phone, p_ad_name, p_submitted_at, null, null, null
  );
end $$;
revoke all on function smarter_private.fn_lead_capture_upsert(text, text, text, text, text, text, timestamptz) from public, anon, authenticated;

-- 5. Atomic opt-out & bounce suppression (ON CONFLICT DO UPDATE prevents lost STOP/bounce under concurrency).
create or replace function smarter_private.fn_lead_capture_unsubscribe(p_key text, p_email text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_was_active boolean;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  v_email := smarter_private.fn_lead_capture_norm_email(p_email);
  if v_email is null then return 'invalid'; end if;

  perform pg_advisory_xact_lock(hashtext('lead_sub:' || v_email));

  update smarter_private.lead_contacts
     set list_status = 'unsubscribed', updated_at = now()
   where email = v_email;

  select bool_or(is_active is distinct from false) into v_was_active
    from public.newsletter_subscribers where email = v_email;

  insert into public.newsletter_subscribers (email, source, is_active, subscribed_at, unsubscribed_at)
  values (v_email, 'unsubscribe', false, null, now())
  on conflict (email) do update set
    is_active       = false,
    unsubscribed_at = coalesce(public.newsletter_subscribers.unsubscribed_at, now()),
    source          = case
      when public.newsletter_subscribers.source in ('unsubscribe', 'resend_complaint', 'resend_bounce')
        then public.newsletter_subscribers.source
      else 'unsubscribe'
    end;

  if v_was_active is false then
    return 'already_unsubscribed';
  end if;
  return 'unsubscribed';
end $$;
revoke all on function smarter_private.fn_lead_capture_unsubscribe(text, text) from public, anon, authenticated;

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

  perform pg_advisory_xact_lock(hashtext('lead_sub:' || v_email));

  update smarter_private.lead_contacts
     set bounced_at  = coalesce(bounced_at, now()),
         list_status = 'unsubscribed',
         updated_at  = now()
   where email = v_email;

  select bool_or(is_active is distinct from false) into v_was_active
    from public.newsletter_subscribers where email = v_email;

  insert into public.newsletter_subscribers (email, source, is_active, subscribed_at, unsubscribed_at)
  values (v_email, 'resend_bounce', false, null, now())
  on conflict (email) do update set
    is_active       = false,
    unsubscribed_at = coalesce(public.newsletter_subscribers.unsubscribed_at, now()),
    source          = case
      when public.newsletter_subscribers.source in ('resend_complaint', 'resend_bounce')
        then public.newsletter_subscribers.source
      else 'resend_bounce'
    end;

  if v_was_active is false then
    return 'already_suppressed';
  end if;
  return 'suppressed';
end $$;
revoke all on function smarter_private.fn_lead_capture_bounce(text, text) from public, anon, authenticated;

-- Keep World Hub's Resend bounce bridge in sync with lead_contacts.list_status = 'unsubscribed'.
create or replace function public.fn_record_lead_bounce(p_email text)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_norm text := lower(btrim(coalesce(p_email, '')));
  v_updated integer := 0;
begin
  if v_norm = '' or length(v_norm) > 254 or position('@' in v_norm) = 0 then
    return 0;
  end if;

  update smarter_private.lead_contacts
     set bounced_at  = coalesce(bounced_at, now()),
         list_status = 'unsubscribed',
         updated_at  = now()
   where lower(btrim(email)) = v_norm
     and (bounced_at is null or list_status <> 'unsubscribed');

  get diagnostics v_updated = row_count;
  return v_updated;
end $$;
revoke all on function public.fn_record_lead_bounce(text) from public, anon, authenticated;
grant execute on function public.fn_record_lead_bounce(text) to service_role;

-- 6. Atomic, serialized cross-system welcome claim + rollbackable unclaim.
create or replace function smarter_private.fn_lead_capture_welcome_claim(
  p_key text,
  p_lead_id text,
  p_source text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_email_sha text;
  v_bounced timestamptz;
  v_sent timestamptz;
  v_matched uuid;
  v_intake_sent timestamptz;
  v_intake_matched uuid;
  v_active boolean;
  v_found_contact boolean := false;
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

  -- Serialize per lead_id first so concurrent webhook/watcher calls cannot race.
  perform pg_advisory_xact_lock(hashtext('lead_welcome_id:' || p_lead_id));

  select email, bounced_at, welcome_email_sent_at, matched_user_id
    into v_email, v_bounced, v_sent, v_matched
    from smarter_private.lead_contacts
   where meta_lead_id = p_lead_id
   for update;
  v_found_contact := found;

  select email_sha256, welcome_email_sent_at, matched_user_id
    into v_email_sha, v_intake_sent, v_intake_matched
    from public.meta_lead_ads_intake
   where leadgen_id = p_lead_id
   for update;

  if v_email is not null then
    perform pg_advisory_xact_lock(hashtext('lead_welcome_email:' || v_email));
    v_email_sha := coalesce(v_email_sha, encode(sha256(convert_to(v_email, 'UTF8')), 'hex'));
  elsif v_email_sha is not null then
    perform pg_advisory_xact_lock(hashtext('lead_welcome_sha:' || v_email_sha));
  end if;

  if not v_found_contact and v_email_sha is null then
    return 'not_synced';
  end if;

  if v_sent is not null or v_intake_sent is not null then
    if v_found_contact and v_sent is null then
      update smarter_private.lead_contacts
         set welcome_email_sent_at = coalesce(welcome_email_sent_at, v_intake_sent, now()),
             welcome_email_source  = coalesce(welcome_email_source, 'meta_webhook'),
             updated_at = now()
       where meta_lead_id = p_lead_id;
    end if;
    return 'already_sent';
  end if;

  if v_bounced is not null then
    return 'suppressed';
  end if;

  if coalesce(v_matched, v_intake_matched) is not null then
    return 'has_account';
  end if;

  if v_email is not null then
    if exists (
      select 1 from smarter_private.lead_contacts
       where email = v_email and bounced_at is not null
    ) then
      return 'suppressed';
    end if;

    select is_active into v_active from public.newsletter_subscribers where email = v_email;
    if v_active is false then
      return 'suppressed';
    end if;

    if exists (
      select 1 from smarter_private.lead_contacts
       where email = v_email and meta_lead_id <> p_lead_id and welcome_email_sent_at is not null
    ) then
      return 'already_sent';
    end if;

    if exists (
      select 1 from auth.users u join public.profiles p on p.id = u.id
       where u.deleted_at is null and lower(u.email) = v_email
    ) then
      return 'has_account';
    end if;
  end if;

  if v_email_sha is not null then
    if exists (
      select 1 from public.meta_lead_ads_intake
       where email_sha256 = v_email_sha and leadgen_id <> p_lead_id and welcome_email_sent_at is not null
    ) then
      return 'already_sent';
    end if;
  end if;

  update smarter_private.lead_contacts
     set welcome_email_sent_at = now(),
         welcome_email_source  = p_source,
         updated_at = now()
   where meta_lead_id = p_lead_id
     and welcome_email_sent_at is null;

  update public.meta_lead_ads_intake
     set welcome_email_sent_at = coalesce(welcome_email_sent_at, now()),
         welcome_email_id      = coalesce(welcome_email_id, p_source)
   where leadgen_id = p_lead_id
     and welcome_email_sent_at is null;

  return 'claimed';
end $$;
revoke all on function smarter_private.fn_lead_capture_welcome_claim(text, text, text) from public, anon, authenticated;

create or replace function smarter_private.fn_lead_capture_welcome_unclaim(
  p_key text,
  p_lead_id text,
  p_source text
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_released boolean := false;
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

  perform pg_advisory_xact_lock(hashtext('lead_welcome_id:' || p_lead_id));

  update smarter_private.lead_contacts
     set welcome_email_sent_at = null,
         welcome_email_source  = null,
         updated_at            = now()
   where meta_lead_id = p_lead_id
     and welcome_email_source = p_source
     and followup_24h_sent_at is null;
  v_released := found;

  update public.meta_lead_ads_intake
     set welcome_email_sent_at = null,
         welcome_email_id      = null
   where leadgen_id = p_lead_id
     and welcome_email_id = p_source;
  v_released := v_released or found;

  return v_released;
end $$;
revoke all on function smarter_private.fn_lead_capture_welcome_unclaim(text, text, text) from public, anon, authenticated;

-- 7. Conversion & status RPCs: honor matched_user_id, lifetime VIP, u.deleted_at IS NULL, and Resend telemetry.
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
          'bounced',           (lc.bounced_at is not null or ns.source = 'resend_bounce'),
          'unsubscribed',      (ns.is_active is false),
          'welcome_sent',      (coalesce(lc.welcome_email_sent_at, mi.welcome_email_sent_at) is not null),
          'followup_24h_sent', (lc.followup_24h_sent_at is not null or mi.followup_24h_email_id is not null),
          'followup_72h_sent', (lc.followup_72h_sent_at is not null or mi.followup_72h_email_id is not null),
          'capi_synced',       (mi.leadgen_id is not null)
        ) as info
      from smarter_private.lead_contacts lc
      left join public.newsletter_subscribers ns on ns.email = lc.email
      left join public.meta_lead_ads_intake mi on mi.leadgen_id = lc.meta_lead_id
      left join lateral (
        select u.id as user_id, p.username, p.created_at as signed_up_at,
               (
                 p.vip_tier = 'lifetime'
                 or (coalesce(p.is_vip, false) and (p.vip_expires_at is null or p.vip_expires_at > now()))
               ) as is_vip,
               p.vip_tier
          from auth.users u
          join public.profiles p on p.id = u.id
         where u.deleted_at is null
           and (
             u.id = coalesce(lc.matched_user_id, mi.matched_user_id)
             or (lc.email is not null and lower(u.email) = lc.email)
           )
         order by (u.id = coalesce(lc.matched_user_id, mi.matched_user_id)) desc, p.created_at asc
         limit 1
      ) acc on true
      where lc.meta_lead_id = any(p_lead_ids[1:500])
    ) row_data;

  return v;
end $$;
revoke all on function smarter_private.fn_lead_capture_day_status(text, text[]) from public, anon, authenticated;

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
    'with_account', count(*) filter (where
      coalesce(lc.matched_user_id, mi.matched_user_id) is not null
      or exists (
        select 1 from auth.users u join public.profiles p on p.id = u.id
         where u.deleted_at is null and lc.email is not null and lower(u.email) = lc.email
      )))
    into v
    from smarter_private.lead_contacts lc
    left join public.newsletter_subscribers ns on ns.email = lc.email
    left join public.meta_lead_ads_intake mi on mi.leadgen_id = lc.meta_lead_id;
  return v;
end $$;
revoke all on function smarter_private.fn_lead_capture_stats(text) from public, anon, authenticated;

-- 8. Follow-up due & mark: email-level dedupe (fixes DISTINCT ON dup bug), Resend coordination,
--    matched_user_id / replied / joined / archived exclusions, oldest-first ordering, and ad/form attribution.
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
      select *
        from (
          select distinct on (lc.email)
            lc.meta_lead_id as lead_id,
            lc.email,
            lc.full_name,
            lc.phone,
            lc.ad_name,
            coalesce(lc.ad_id, mi.ad_id) as ad_id,
            coalesce(lc.form_id, mi.form_id) as form_id,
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
          left join public.meta_lead_ads_intake mi on mi.leadgen_id = lc.meta_lead_id
          where lc.email is not null
            and lc.bounced_at is null
            and lc.replied_at is null
            and lc.matched_user_id is null
            and mi.matched_user_id is null
            and mi.followups_cancelled_at is null
            and lc.admin_status not in ('joined', 'archived')
            and coalesce(ns.is_active, true) = true
            and lc.welcome_email_sent_at is not null
            and lc.submitted_at >= now() - interval '6 days'
            and (
              (
                lc.followup_24h_sent_at is null
                and mi.followup_24h_email_id is null
                and lc.welcome_email_sent_at <= now() - interval '24 hours'
                and not exists (
                  select 1 from smarter_private.lead_contacts lc2
                   where lc2.email = lc.email and lc2.followup_24h_sent_at is not null
                )
              )
              or (
                lc.followup_24h_sent_at is not null
                and lc.followup_72h_sent_at is null
                and mi.followup_72h_email_id is null
                and lc.welcome_email_sent_at <= now() - interval '72 hours'
                and not exists (
                  select 1 from smarter_private.lead_contacts lc2
                   where lc2.email = lc.email and lc2.followup_72h_sent_at is not null
                )
              )
            )
            and not exists (
              select 1 from smarter_private.lead_contacts lc3
               where lc3.email = lc.email
                 and (lc3.bounced_at is not null or lc3.replied_at is not null or lc3.matched_user_id is not null or lc3.admin_status in ('joined', 'archived'))
            )
            and not exists (
              select 1 from public.meta_lead_ads_intake mi2
               where mi2.email_sha256 = encode(sha256(convert_to(lc.email, 'UTF8')), 'hex')
                 and (
                   mi2.matched_user_id is not null
                   or mi2.followups_cancelled_at is not null
                   or (lc.followup_24h_sent_at is null and mi2.followup_24h_email_id is not null)
                   or (lc.followup_24h_sent_at is not null and mi2.followup_72h_email_id is not null)
                 )
            )
            and not exists (
              select 1 from auth.users u join public.profiles p on p.id = u.id
               where u.deleted_at is null and lower(u.email) = lc.email
            )
          order by lc.email, lc.submitted_at desc
        ) deduped
      order by deduped.submitted_at asc
      limit 25
    ) q;

  return v;
end $$;
revoke all on function smarter_private.fn_lead_capture_followup_due(text) from public, anon, authenticated;

create or replace function smarter_private.fn_lead_capture_followup_mark(
  p_key text,
  p_lead_id text,
  p_stage text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_bounced timestamptz;
  v_replied timestamptz;
  v_matched uuid;
  v_admin_status text;
  v_fu24 timestamptz;
  v_fu72 timestamptz;
  v_active boolean;
begin
  if not smarter_private.fn_lead_capture_key_ok(p_key) then
    raise exception 'lead capture key rejected' using errcode = '28000';
  end if;
  if p_lead_id is null or p_lead_id !~ '^[0-9]{5,30}$' then
    raise exception 'invalid lead id' using errcode = '22023';
  end if;
  if p_stage not in ('24h', '72h') then
    raise exception 'invalid followup stage' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('lead_followup:' || p_lead_id));

  select email, bounced_at, replied_at, matched_user_id, admin_status, followup_24h_sent_at, followup_72h_sent_at
    into v_email, v_bounced, v_replied, v_matched, v_admin_status, v_fu24, v_fu72
    from smarter_private.lead_contacts
   where meta_lead_id = p_lead_id
   for update;

  if not found then
    return 'not_found';
  end if;
  if v_bounced is not null or v_replied is not null or v_matched is not null or v_admin_status in ('joined', 'archived') then
    return 'ineligible';
  end if;
  if v_email is not null then
    select is_active into v_active from public.newsletter_subscribers where email = v_email;
    if v_active is false then
      return 'suppressed';
    end if;
    if exists (
      select 1 from auth.users u join public.profiles p on p.id = u.id
       where u.deleted_at is null and lower(u.email) = v_email
    ) then
      return 'has_account';
    end if;
  end if;

  if p_stage = '24h' then
    if v_fu24 is not null then
      return 'already_sent';
    end if;
    update smarter_private.lead_contacts
       set followup_24h_sent_at = now(), updated_at = now()
     where meta_lead_id = p_lead_id and followup_24h_sent_at is null;
    return case when found then 'marked' else 'already_sent' end;
  else
    if v_fu24 is null then
      return 'requires_24h_first';
    end if;
    if v_fu72 is not null then
      return 'already_sent';
    end if;
    update smarter_private.lead_contacts
       set followup_72h_sent_at = now(), updated_at = now()
     where meta_lead_id = p_lead_id and followup_24h_sent_at is not null and followup_72h_sent_at is null;
    return case when found then 'marked' else 'already_sent' end;
  end if;
end $$;
revoke all on function smarter_private.fn_lead_capture_followup_mark(text, text, text) from public, anon, authenticated;

-- 9. Service-role bridge RPCs for World Hub: atomic welcome claim, unclaim, eligibility check, & admin CRM.
create or replace function public.fn_service_lead_welcome_claim(
  p_lead_id text,
  p_email text,
  p_source text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_email_sha text;
  v_active boolean;
begin
  if p_lead_id is null or p_lead_id !~ '^[0-9]{5,30}$' then
    return 'invalid';
  end if;
  if p_source is null or p_source not in ('mac_watcher', 'meta_webhook') then
    return 'invalid';
  end if;

  perform pg_advisory_xact_lock(hashtext('lead_welcome_id:' || p_lead_id));
  v_email := smarter_private.fn_lead_capture_norm_email(p_email);
  if v_email is not null then
    perform pg_advisory_xact_lock(hashtext('lead_welcome_email:' || v_email));
    v_email_sha := encode(sha256(convert_to(v_email, 'UTF8')), 'hex');
  end if;

  if exists (
    select 1 from smarter_private.lead_contacts
     where meta_lead_id = p_lead_id and welcome_email_sent_at is not null
  ) or exists (
    select 1 from public.meta_lead_ads_intake
     where leadgen_id = p_lead_id and welcome_email_sent_at is not null
  ) then
    return 'already_sent';
  end if;

  if exists (
    select 1 from smarter_private.lead_contacts
     where meta_lead_id = p_lead_id and bounced_at is not null
  ) then
    return 'suppressed';
  end if;

  if exists (
    select 1 from smarter_private.lead_contacts
     where meta_lead_id = p_lead_id and matched_user_id is not null
  ) or exists (
    select 1 from public.meta_lead_ads_intake
     where leadgen_id = p_lead_id and matched_user_id is not null
  ) then
    return 'has_account';
  end if;

  if v_email is not null then
    if exists (
      select 1 from smarter_private.lead_contacts
       where email = v_email and bounced_at is not null
    ) then
      return 'suppressed';
    end if;
    select is_active into v_active from public.newsletter_subscribers where email = v_email;
    if v_active is false then
      return 'suppressed';
    end if;
    if exists (
      select 1 from smarter_private.lead_contacts
       where email = v_email and welcome_email_sent_at is not null
    ) or exists (
      select 1 from public.meta_lead_ads_intake
       where email_sha256 = v_email_sha and welcome_email_sent_at is not null
    ) then
      return 'already_sent';
    end if;
    if exists (
      select 1 from auth.users u join public.profiles p on p.id = u.id
       where u.deleted_at is null and lower(u.email) = v_email
    ) then
      return 'has_account';
    end if;
  end if;

  update smarter_private.lead_contacts
     set welcome_email_sent_at = now(),
         welcome_email_source  = p_source,
         updated_at = now()
   where meta_lead_id = p_lead_id
     and welcome_email_sent_at is null;

  update public.meta_lead_ads_intake
     set welcome_email_sent_at = now(),
         welcome_email_id      = coalesce(welcome_email_id, p_source)
   where leadgen_id = p_lead_id
     and welcome_email_sent_at is null;

  return 'claimed';
end $$;
revoke all on function public.fn_service_lead_welcome_claim(text, text, text) from public, anon, authenticated;
grant execute on function public.fn_service_lead_welcome_claim(text, text, text) to service_role;

create or replace function public.fn_service_lead_welcome_unclaim(
  p_lead_id text,
  p_source text
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_released boolean := false;
begin
  if p_lead_id is null or p_lead_id !~ '^[0-9]{5,30}$' then
    return false;
  end if;
  if p_source is null or p_source not in ('mac_watcher', 'meta_webhook') then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtext('lead_welcome_id:' || p_lead_id));

  update smarter_private.lead_contacts
     set welcome_email_sent_at = null,
         welcome_email_source  = null,
         updated_at            = now()
   where meta_lead_id = p_lead_id
     and welcome_email_source = p_source
     and followup_24h_sent_at is null;
  v_released := found;

  update public.meta_lead_ads_intake
     set welcome_email_sent_at = null,
         welcome_email_id      = null
   where leadgen_id = p_lead_id
     and welcome_email_id = p_source;
  v_released := v_released or found;

  return v_released;
end $$;
revoke all on function public.fn_service_lead_welcome_unclaim(text, text) from public, anon, authenticated;
grant execute on function public.fn_service_lead_welcome_unclaim(text, text) to service_role;

-- Single-RPC eligibility check for World Hub Resend follow-up scheduling: blocks scheduling
-- for opted-out/bounced contacts, existing accounts (email or phone-matched), replied/joined leads,
-- and leads already handled by Mac Watcher follow-ups.
create or replace function public.fn_service_lead_followup_eligible(
  p_lead_id text,
  p_email text
)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
  v_email_sha text;
  v_suppressed boolean := false;
  v_has_account boolean := false;
  v_mac_followups boolean := false;
  v_replied boolean := false;
  v_cancelled boolean := false;
begin
  v_email := smarter_private.fn_lead_capture_norm_email(p_email);
  if v_email is not null then
    v_email_sha := encode(sha256(convert_to(v_email, 'UTF8')), 'hex');
  end if;

  if p_lead_id is not null and p_lead_id ~ '^[0-9]{5,30}$' then
    select
      coalesce(bool_or(bounced_at is not null), false),
      coalesce(bool_or(matched_user_id is not null or admin_status in ('joined', 'archived')), false),
      coalesce(bool_or(followup_24h_sent_at is not null or followup_72h_sent_at is not null), false),
      coalesce(bool_or(replied_at is not null), false)
      into v_suppressed, v_has_account, v_mac_followups, v_replied
      from smarter_private.lead_contacts
     where meta_lead_id = p_lead_id;

    select
      v_has_account or coalesce(bool_or(matched_user_id is not null), false),
      coalesce(bool_or(followups_cancelled_at is not null), false)
      into v_has_account, v_cancelled
      from public.meta_lead_ads_intake
     where leadgen_id = p_lead_id;
  end if;

  if v_email is not null then
    if exists (select 1 from public.newsletter_subscribers where email = v_email and is_active is false)
       or exists (select 1 from smarter_private.lead_contacts where email = v_email and bounced_at is not null) then
      v_suppressed := true;
    end if;

    if exists (
      select 1 from auth.users u join public.profiles p on p.id = u.id
       where u.deleted_at is null and lower(u.email) = v_email
    ) or exists (
      select 1 from smarter_private.lead_contacts where email = v_email and (matched_user_id is not null or admin_status in ('joined', 'archived'))
    ) or exists (
      select 1 from public.meta_lead_ads_intake where email_sha256 = v_email_sha and matched_user_id is not null
    ) then
      v_has_account := true;
    end if;

    if exists (
      select 1 from smarter_private.lead_contacts where email = v_email and (followup_24h_sent_at is not null or followup_72h_sent_at is not null)
    ) then
      v_mac_followups := true;
    end if;

    if exists (select 1 from smarter_private.lead_contacts where email = v_email and replied_at is not null) then
      v_replied := true;
    end if;

    if exists (select 1 from public.meta_lead_ads_intake where email_sha256 = v_email_sha and followups_cancelled_at is not null) then
      v_cancelled := true;
    end if;
  end if;

  return json_build_object(
    'eligible',      not (v_suppressed or v_has_account or v_mac_followups or v_replied or v_cancelled),
    'suppressed',    v_suppressed,
    'has_account',   v_has_account,
    'mac_followups', v_mac_followups,
    'replied',       v_replied,
    'cancelled',     v_cancelled
  );
end $$;
revoke all on function public.fn_service_lead_followup_eligible(text, text) from public, anon, authenticated;
grant execute on function public.fn_service_lead_followup_eligible(text, text) to service_role;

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
            coalesce(lc.ad_name, mi.ad_name) as ad_name,
            coalesce(lc.ad_id, mi.ad_id) as ad_id,
            coalesce(lc.form_id, mi.form_id) as form_id,
            mi.offer_type,
            lc.submitted_at,
            lc.list_status,
            coalesce(lc.welcome_email_sent_at, mi.welcome_email_sent_at) as welcome_email_sent_at,
            coalesce(lc.welcome_email_source, case when mi.welcome_email_sent_at is not null then 'meta_webhook' else null end) as welcome_email_source,
            lc.followup_24h_sent_at,
            lc.followup_72h_sent_at,
            mi.followup_24h_email_id,
            mi.followup_72h_email_id,
            mi.followups_cancelled_at,
            coalesce(lc.bounced_at, case when ns.source = 'resend_bounce' then ns.unsubscribed_at else null end) as bounced_at,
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
                   (
                     p.vip_tier = 'lifetime'
                     or (coalesce(p.is_vip, false) and (p.vip_expires_at is null or p.vip_expires_at > now()))
                   ) as is_vip,
                   p.vip_tier
              from auth.users u
              join public.profiles p on p.id = u.id
             where u.deleted_at is null
               and (
                 u.id = coalesce(lc.matched_user_id, mi.matched_user_id)
                 or (lc.email is not null and lower(u.email) = lc.email)
               )
             order by (u.id = coalesce(lc.matched_user_id, mi.matched_user_id)) desc, p.created_at asc
             limit 1
          ) acc on true
          order by lc.submitted_at desc
          limit v_limit
        ) r
    ), '[]'::json),
    'total_count', (select count(*) from smarter_private.lead_contacts),
    'watcher', (
      select json_build_object(
        'last_used_at', max(last_used_at) filter (where revoked_at is null),
        'active_keys',  count(*) filter (where revoked_at is null)
      )
      from smarter_private.lead_capture_keys
    )
  ) into v;
  return v;
end $$;
revoke all on function public.fn_admin_leads_list(integer) from public, anon, authenticated;
grant execute on function public.fn_admin_leads_list(integer) to service_role;

-- ── Rollback-only subtransaction probes for every new/updated function ────────

-- @probe-for: smarter_private.fn_lead_capture_upsert_v2
DO $probe$
DECLARE v text; v_ad text; v_ph text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('h', 40), 'UTF8')), 'hex'), 'hardening probe');
  v := smarter_private.fn_lead_capture_upsert_v2(
    repeat('h', 40), '300000000000001', null, 'Phone Only Lead', '+13125550199',
    'Phone Ad', now(), '12020001', '99000001', repeat('a', 64)
  );
  IF v <> 'no_email' THEN RAISE EXCEPTION 'probe: phone-only upsert returned %', v; END IF;
  SELECT ad_id, phone_sha256 INTO v_ad, v_ph FROM public.meta_lead_ads_intake WHERE leadgen_id = '300000000000001';
  IF v_ad <> '12020001' OR v_ph <> repeat('a', 64) THEN
    RAISE EXCEPTION 'probe: phone-only intake mirror mismatch (% / %)', v_ad, v_ph;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_upsert
DO $probe$
DECLARE v text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('h', 40), 'UTF8')), 'hex'), 'hardening probe');
  v := smarter_private.fn_lead_capture_upsert(
    repeat('h', 40), '300000000000002', 'Upsert7.Probe@Example.invalid', 'Upsert7', '+13125550102', 'Ad7', now()
  );
  IF v <> 'added' THEN RAISE EXCEPTION 'probe: 7-arg delegate returned %', v; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_unsubscribe
DO $probe$
DECLARE v text; v_active boolean;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('h', 40), 'UTF8')), 'hex'), 'hardening probe');
  v := smarter_private.fn_lead_capture_unsubscribe(repeat('h', 40), 'Stop.Probe@Example.invalid');
  SELECT is_active INTO v_active FROM public.newsletter_subscribers WHERE email = 'stop.probe@example.invalid';
  IF v <> 'unsubscribed' OR v_active IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe: unsubscribe failed (% / %)', v, v_active;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_bounce
DO $probe$
DECLARE v text; v_active boolean;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('h', 40), 'UTF8')), 'hex'), 'hardening probe');
  v := smarter_private.fn_lead_capture_bounce(repeat('h', 40), 'Bounce.Atomic@Example.invalid');
  SELECT is_active INTO v_active FROM public.newsletter_subscribers WHERE email = 'bounce.atomic@example.invalid';
  IF v <> 'suppressed' OR v_active IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe: bounce failed (% / %)', v, v_active;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_record_lead_bounce
DO $probe$
DECLARE n integer; v_st text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('h', 40), 'UTF8')), 'hex'), 'hardening probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('h', 40), '300000000000003', 'RecBounce@Example.invalid', 'RB', null, null, now());
  n := public.fn_record_lead_bounce('RecBounce@Example.invalid');
  SELECT list_status INTO v_st FROM smarter_private.lead_contacts WHERE meta_lead_id = '300000000000003';
  IF n <> 1 OR v_st <> 'unsubscribed' THEN
    RAISE EXCEPTION 'probe: fn_record_lead_bounce mismatch (% / %)', n, v_st;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_welcome_claim
-- @probe-for: smarter_private.fn_lead_capture_welcome_unclaim
DO $probe$
DECLARE v1 text; v2 text; rel boolean; v3 text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('h', 40), 'UTF8')), 'hex'), 'hardening probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('h', 40), '300000000000004', 'Unclaim.Probe@Example.invalid', 'UC', null, null, now());
  v1 := smarter_private.fn_lead_capture_welcome_claim(repeat('h', 40), '300000000000004', 'mac_watcher');
  v2 := smarter_private.fn_lead_capture_welcome_claim(repeat('h', 40), '300000000000004', 'meta_webhook');
  rel := smarter_private.fn_lead_capture_welcome_unclaim(repeat('h', 40), '300000000000004', 'mac_watcher');
  v3 := smarter_private.fn_lead_capture_welcome_claim(repeat('h', 40), '300000000000004', 'mac_watcher');
  IF v1 <> 'claimed' OR v2 <> 'already_sent' OR NOT rel OR v3 <> 'claimed' THEN
    RAISE EXCEPTION 'probe: welcome claim/unclaim mismatch (% / % / % / %)', v1, v2, rel, v3;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_day_status
-- @probe-for: smarter_private.fn_lead_capture_stats
DO $probe$
DECLARE ds json; st json;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('h', 40), 'UTF8')), 'hex'), 'hardening probe');
  ds := smarter_private.fn_lead_capture_day_status(repeat('h', 40), array['300000000000099']);
  st := smarter_private.fn_lead_capture_stats(repeat('h', 40));
  IF ds IS NULL OR st IS NULL THEN RAISE EXCEPTION 'probe: day_status/stats returned null'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_lead_capture_followup_due
-- @probe-for: smarter_private.fn_lead_capture_followup_mark
DO $probe$
DECLARE due json; m72 text; m24 text;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('h', 40), 'UTF8')), 'hex'), 'hardening probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('h', 40), '300000000000005', 'Followup.Probe@Example.invalid', 'FU', null, null, now() - interval '30 hours');
  due := smarter_private.fn_lead_capture_followup_due(repeat('h', 40));
  m72 := smarter_private.fn_lead_capture_followup_mark(repeat('h', 40), '300000000000005', '72h');
  m24 := smarter_private.fn_lead_capture_followup_mark(repeat('h', 40), '300000000000005', '24h');
  IF due IS NULL OR m72 <> 'requires_24h_first' OR m24 <> 'marked' THEN
    RAISE EXCEPTION 'probe: followup mark mismatch (% / %)', m72, m24;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_service_lead_welcome_claim
-- @probe-for: public.fn_service_lead_welcome_unclaim
-- @probe-for: public.fn_service_lead_followup_eligible
-- @probe-for: public.fn_admin_leads_list
DO $probe$
DECLARE c1 text; rel boolean; el json; lst json;
BEGIN
  INSERT INTO smarter_private.lead_capture_keys (key_hash, label)
  VALUES (encode(sha256(convert_to(repeat('h', 40), 'UTF8')), 'hex'), 'hardening probe');
  PERFORM smarter_private.fn_lead_capture_upsert(repeat('h', 40), '300000000000006', 'Svc.Probe@Example.invalid', 'SP', null, null, now());
  c1 := public.fn_service_lead_welcome_claim('300000000000006', 'Svc.Probe@Example.invalid', 'meta_webhook');
  rel := public.fn_service_lead_welcome_unclaim('300000000000006', 'meta_webhook');
  el := public.fn_service_lead_followup_eligible('300000000000006', 'Svc.Probe@Example.invalid');
  lst := public.fn_admin_leads_list(5);
  IF c1 <> 'claimed' OR NOT rel OR (el->>'eligible')::boolean IS DISTINCT FROM true OR lst IS NULL THEN
    RAISE EXCEPTION 'probe: service RPC mismatch (% / % / %)', c1, rel, el;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
