-- 20261223065216_the_first_week_is_free_and_one_function_answers_who_is_vip.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Nothing could answer "is this player VIP, on a free week, or on a pass".
-- Seven functions each carried their own copy of the profiles.is_vip test (one
-- of them, fn_reveal_rabbit_hunt, a different one), so a free week or a pass
-- could only have reached the table by writing is_vip, which is what the old
-- free month did, with promo chips and monthly diamonds behind it.
--
-- public.fn_vip_entitlement(player) is now the one answer: lifetime, vip, trial,
-- pass or none, when it ends, what it includes and which count its use goes
-- against. The nine functions that decide a VIP table feature read it. An
-- expired VIP is not a VIP. Nothing here writes profiles, vip_subscriptions,
-- a chip, a Diamond or a cosmetic, so the free week and a pass cannot give
-- what only a paid card gives.
--
-- THE FREE FIRST WEEK IS OFF WHEN THIS INSTALLS. vip_trial_program.opened_at is
-- NULL, and while it is nobody can start a week. A later migration of its own,
-- SELECT public.fn_vip_trial_open();
-- turns it on once the engine and the client read this answer.
--
-- THE FREE FIRST WEEK (owner ruling, December 22, 2026). Seven days to the
-- second from the player's first seat, of any kind, after the switch. A
-- quarter of a VIP month: 125 rabbit hunts, 125 throwables, 1,000 time bank
-- seconds, on a count of its own. One a person (verified phone or device), and
-- never for anyone who has held VIP.
--
-- THE SEAT DOES NOT KNOW. There is no trigger on table_seats and no call in any
-- buy-in. The seat already records when it was taken, so the week is READ from
-- it. The row in vip_trials is written afterwards by whichever reader comes
-- first, by a function that never raises and never waits. A seat therefore
-- cannot fail, slow down or queue because of this file.
--
-- HORSES: the same code path. Every Horse holds Lifetime VIP (0 of 1,086 do not,
-- 2026-12-23), so none can start a week.
--
-- PASSES are read from premium_feature_access (feature_key daily_unlock_all),
-- which fn_purchase_premium_pass writes (20261223063806). Neither file needs
-- the other installed first.
--
-- INDEX: premium_feature_access had none but its primary key and is now read by
--   player on every answer. Built CONCURRENTLY before the transaction (one row,
--   2026-12-23).
-- LOCKS: none on any existing table. Three tables and eleven functions are created,
--   nine function bodies are replaced.
-- MONEY: no balance, ledger row or price is read or written.
-- ROLLBACK: a new migration that restores the nine bodies. Keep vip_trials and
--   vip_trial_identities: they are who has had their week.
--
-- @replaces-md5: public.fn_consume_rabbit_hunt_v2(uuid,uuid)=95711a46b1881cd4ec11d70f403d4671
-- @replaces-md5: public.fn_rabbit_hunt_charge_preview()=7dedc6744749dbb4b3d85ec3c8a6cd5b
-- @replaces-md5: public.fn_reveal_rabbit_hunt(uuid,bigint)=dd9b57d0987fbe794e5f66ff1d4fc991
-- @replaces-md5: public.fn_use_throwable_v2(text,uuid)=2dbcbba5b79cee66a629bbc4659f446e
-- @replaces-md5: public.fn_consume_time_bank(uuid,integer,uuid)=384878b11a056f94ff069480165ee658
-- @replaces-md5: public.fn_time_bank_allowance_v2(uuid[])=21cbe72e5ef445e68970ed6fc48d2d13
-- @replaces-md5: public.fn_time_bank_allowance(uuid[])=8f4610e4b8356ec7f618235b7cfdf5f7
-- @replaces-md5: public.fn_purchase_feature_v2(uuid,text,uuid)=856eb7194d29bae660d0f05becf14ffd
-- @replaces-md5: public.sp_theme_asset_is_owned(uuid,text,text)=fb18a3768eb47adff5327ec9279abb89
-- @live-proof: md5(pg_get_functiondef('public.fn_consume_rabbit_hunt_v2(uuid,uuid)'::regprocedure)) = '304487d5c9f4b315bdf7b99a5d7f5fb3' AND md5(pg_get_functiondef('public.fn_rabbit_hunt_charge_preview()'::regprocedure)) = 'a788dc561345bcc4e243978cbebd3b3b' AND md5(pg_get_functiondef('public.fn_reveal_rabbit_hunt(uuid,bigint)'::regprocedure)) = '09a6f373e43447b2618c5289e4ea9cb4' AND md5(pg_get_functiondef('public.fn_use_throwable_v2(text,uuid)'::regprocedure)) = 'afd71f8e113f88c4b4f6f3c274c3c321' AND md5(pg_get_functiondef('public.fn_consume_time_bank(uuid,integer,uuid)'::regprocedure)) = 'f8744b71db3d37927c075602351ead57' AND md5(pg_get_functiondef('public.fn_time_bank_allowance_v2(uuid[])'::regprocedure)) = '43fc7dbbd1ded9fbe6f5ea953e3e686b' AND md5(pg_get_functiondef('public.fn_time_bank_allowance(uuid[])'::regprocedure)) = 'ae5856ad2aa9652815a68447707a8f14' AND md5(pg_get_functiondef('public.fn_purchase_feature_v2(uuid,text,uuid)'::regprocedure)) = '5252cf01d90355527fdb1d9c1d1d8808' AND md5(pg_get_functiondef('public.sp_theme_asset_is_owned(uuid,text,text)'::regprocedure)) = '758f488132cb0992050d5b26b68124a0'
-- @live-proof: (SELECT count(*) = 1 FROM public.vip_trial_program) AND NOT has_function_privilege('authenticated', 'public.fn_vip_entitlement(uuid,timestamptz)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_my_vip_entitlement()', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_my_vip_entitlement()', 'EXECUTE') AND NOT has_table_privilege('authenticated', 'public.vip_trials', 'SELECT') AND NOT has_function_privilege('service_role', 'public.fn_vip_trial_open()', 'EXECUTE')
-- @live-proof: EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = to_regclass('public.premium_feature_access_player_expiry_idx') AND i.indisvalid AND i.indisready)

CREATE INDEX CONCURRENTLY IF NOT EXISTS premium_feature_access_player_expiry_idx
  ON public.premium_feature_access (user_id, expires_at DESC);

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_consume_rabbit_hunt_v2(uuid,uuid)', '95711a46b1881cd4ec11d70f403d4671'),
    ('public.fn_rabbit_hunt_charge_preview()', '7dedc6744749dbb4b3d85ec3c8a6cd5b'),
    ('public.fn_reveal_rabbit_hunt(uuid,bigint)', 'dd9b57d0987fbe794e5f66ff1d4fc991'),
    ('public.fn_use_throwable_v2(text,uuid)', '2dbcbba5b79cee66a629bbc4659f446e'),
    ('public.fn_consume_time_bank(uuid,integer,uuid)', '384878b11a056f94ff069480165ee658'),
    ('public.fn_time_bank_allowance_v2(uuid[])', '21cbe72e5ef445e68970ed6fc48d2d13'),
    ('public.fn_time_bank_allowance(uuid[])', '8f4610e4b8356ec7f618235b7cfdf5f7'),
    ('public.fn_purchase_feature_v2(uuid,text,uuid)', '856eb7194d29bae660d0f05becf14ffd'),
    ('public.sp_theme_asset_is_owned(uuid,text,text)', 'fb18a3768eb47adff5327ec9279abb89')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'vip-entitlement-20261223: pre-image drift on %', r.sig;
    END IF;
  END LOOP;
  IF to_regclass('public.vip_trials') IS NOT NULL
     OR to_regprocedure('public.fn_vip_entitlement(uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'vip-entitlement-20261223: the entitlement answer is already installed';
  END IF;
END $preimage$;

-- ---------------------------------------------------------------------------
-- 1. What is kept: when the programme opened, who had a week, on which phone
--    or device. Browser roles hold nothing on them.
-- ---------------------------------------------------------------------------
CREATE TABLE public.vip_trial_program (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  opened_at timestamptz
);
COMMENT ON TABLE public.vip_trial_program IS
  'One row, the switch of the free first week. opened_at NULL: off, nobody can start a week. Turned on once, by a migration that calls fn_vip_trial_open(). A seat taken before opened_at never starts a week.';

CREATE TABLE public.vip_trials (
  user_id uuid PRIMARY KEY,
  started_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vip_trials_is_exactly_seven_days CHECK (ends_at = started_at + interval '168 hours')
);
COMMENT ON TABLE public.vip_trials IS
  'The free first week each player was given: one row for ever, never updated. started_at is the first seat they took after the programme opened, not when this row was written. No foreign key: the row outlives a closed account, so the person cannot start again.';

CREATE TABLE public.vip_trial_identities (
  identity_kind text NOT NULL CHECK (identity_kind IN ('phone', 'device')),
  identity_hash text NOT NULL CHECK (identity_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (identity_kind, identity_hash)
);
COMMENT ON TABLE public.vip_trial_identities IS
  'The verified phones and devices (hashed) of a player at the moment their free week was recorded. One phone or device belongs to one free week, for ever.';

ALTER TABLE public.vip_trial_program ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vip_trials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vip_trial_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.vip_trial_program, public.vip_trials, public.vip_trial_identities
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.vip_trial_program, public.vip_trials, public.vip_trial_identities
  TO service_role;

-- Off. Installing this file starts nobody's week.
INSERT INTO public.vip_trial_program (id, opened_at) VALUES (true, NULL);

-- The switch. It takes no date, so it cannot be set back over seats already
-- taken, and once on it does not move. No role but the owner may run it: a
-- reviewed migration is the only way to turn the week on.
CREATE FUNCTION public.fn_vip_trial_open()
 RETURNS timestamptz
 LANGUAGE sql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  UPDATE public.vip_trial_program SET opened_at = COALESCE(opened_at, now()) WHERE id
  RETURNING opened_at
$function$;
COMMENT ON FUNCTION public.fn_vip_trial_open() IS
  'Turns the free first week on, once. A week can start only from a seat taken after this moment. Run it from a migration of its own, when the engine and the client read fn_vip_entitlement.';
REVOKE ALL ON FUNCTION public.fn_vip_trial_open() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The free first week, worked out from what the database already holds.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_vip_ever_held(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = p_user_id
         AND (p.is_vip IS TRUE OR p.vip_tier IS NOT NULL OR p.vip_expires_at IS NOT NULL
              OR p.lifetime_vip_since IS NOT NULL OR p.vip_gift_id IS NOT NULL))
    OR EXISTS (SELECT 1 FROM public.vip_subscriptions s
                WHERE s.user_id = p_user_id
                  AND s.status NOT IN ('incomplete', 'incomplete_expired'))
    OR EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id)
    OR EXISTS (SELECT 1 FROM public.vip_paid_invoice_terms t WHERE t.user_id = p_user_id)
    OR EXISTS (SELECT 1 FROM public.vip_lifetime_purchases l
                WHERE l.user_id = p_user_id AND l.entitlement_acquired_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.vip_gifts g
                WHERE g.recipient_id = p_user_id AND g.redeemed_at IS NOT NULL)
$function$;

CREATE FUNCTION public.fn_vip_trial_identity_keys(p_user_id uuid)
 RETURNS TABLE(identity_kind text, identity_hash text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- The same two hashes the signup bonus uses for one person (20261116).
  SELECT 'phone'::text, v.phone_hash
    FROM public.ca_signup_promo_verified_phones v WHERE v.user_id = p_user_id
  UNION
  SELECT 'phone', encode(sha256(convert_to(
           'signup-phone:' || regexp_replace(p.phone, '[^0-9]', '', 'g'), 'UTF8')), 'hex')
    FROM public.profiles p
   WHERE p.id = p_user_id AND p.phone_verified IS TRUE
     AND length(regexp_replace(COALESCE(p.phone, ''), '[^0-9]', '', 'g')) BETWEEN 10 AND 15
  UNION
  SELECT 'device', encode(sha256(convert_to(
           'signup-device:' || lower(d.device_id), 'UTF8')), 'hex')
    FROM public.anti_cheat_device_sightings d
   WHERE d.user_id = p_user_id AND btrim(d.device_id) <> ''
$function$;

CREATE FUNCTION public.fn_vip_trial_first_seat(p_user_id uuid)
 RETURNS timestamptz
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- Every kind of table keeps its chair in table_seats. A chair row is reused
  -- by the next player, so the cash session, which is not, is read as well.
  SELECT LEAST(
    (SELECT min(s.joined_at) FROM public.table_seats s
      WHERE s.user_id = p_user_id AND s.joined_at > g.opened_at),
    (SELECT min(c.opened_at) FROM public.cash_player_session c
      WHERE c.player_id = p_user_id AND c.opened_at > g.opened_at))
    FROM public.vip_trial_program g
$function$;

CREATE FUNCTION public.fn_vip_trial_window(p_user_id uuid)
 RETURNS TABLE(status text, started_at timestamptz, ends_at timestamptz)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_row    record;
  v_phones text[];
  v_keys   integer;
  v_same   uuid[];
  v_first  timestamptz;
BEGIN
  -- A recorded week is the answer, whatever happens to the account later.
  SELECT t.started_at, t.ends_at INTO v_row FROM public.vip_trials t WHERE t.user_id = p_user_id;
  IF FOUND THEN
    RETURN QUERY SELECT 'recorded'::text, v_row.started_at, v_row.ends_at;
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.vip_trial_program g WHERE g.opened_at <= now()) THEN
    RETURN QUERY SELECT 'not_open'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  IF public.fn_vip_ever_held(p_user_id) THEN
    RETURN QUERY SELECT 'had_vip'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  -- With no verified phone and no device seen, nobody can say whose week this
  -- is. The client reports its device when it opens, and the week still counts
  -- from the first seat once it has.
  SELECT count(*), array_agg(k.identity_hash) FILTER (WHERE k.identity_kind = 'phone')
    INTO v_keys, v_phones
    FROM public.fn_vip_trial_identity_keys(p_user_id) k;
  IF v_keys = 0 THEN
    RETURN QUERY SELECT 'identity_unknown'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  IF EXISTS (SELECT 1
               FROM public.fn_vip_trial_identity_keys(p_user_id) k
               JOIN public.vip_trial_identities i
                 ON i.identity_kind = k.identity_kind AND i.identity_hash = k.identity_hash
              WHERE i.user_id <> p_user_id) THEN
    RETURN QUERY SELECT 'person_had_trial'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  -- Every other account on one of this player's phones or devices.
  SELECT array_agg(DISTINCT o.user_id) INTO v_same FROM (
    SELECT other.user_id
      FROM public.anti_cheat_device_sightings mine
      JOIN public.anti_cheat_device_sightings other ON other.device_id = mine.device_id
     WHERE mine.user_id = p_user_id AND btrim(mine.device_id) <> ''
    UNION ALL
    SELECT v.user_id FROM public.ca_signup_promo_verified_phones v WHERE v.phone_hash = ANY(v_phones)
    UNION ALL
    SELECT b.user_id FROM public.arena_phone_bindings b WHERE b.phone_hash = ANY(v_phones)
  ) o WHERE o.user_id <> p_user_id;

  IF EXISTS (SELECT 1 FROM public.vip_trials t WHERE t.user_id = ANY(v_same)) THEN
    RETURN QUERY SELECT 'person_had_trial'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_same) s(id) WHERE public.fn_vip_ever_held(s.id)) THEN
    RETURN QUERY SELECT 'person_had_vip'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  v_first := public.fn_vip_trial_first_seat(p_user_id);
  IF v_first IS NULL THEN
    RETURN QUERY SELECT 'not_started'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  -- The person's first seat owns the week; the account id settles a tie.
  IF EXISTS (SELECT 1 FROM unnest(v_same) s(id)
              WHERE (public.fn_vip_trial_first_seat(s.id), s.id) < (v_first, p_user_id)) THEN
    RETURN QUERY SELECT 'person_had_trial'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  RETURN QUERY SELECT 'started'::text, v_first, v_first + interval '168 hours';
END
$function$;

CREATE FUNCTION public.fn_vip_trial_record(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET lock_timeout TO '250ms'
AS $function$
DECLARE
  v_window record;
BEGIN
  IF p_user_id IS NULL OR current_setting('transaction_read_only') = 'on' THEN
    RETURN false;
  END IF;
  SELECT w.status, w.started_at, w.ends_at INTO v_window
    FROM public.fn_vip_trial_window(p_user_id) w;
  IF v_window.status IS DISTINCT FROM 'started' THEN
    RETURN v_window.status IS NOT DISTINCT FROM 'recorded';
  END IF;
  -- One writer at a time, and nobody waits to be it: the answer is the same
  -- with or without the row, so a caller who misses this turn writes it on the
  -- next read.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('vip_trial_record', 0)) THEN
    RETURN false;
  END IF;
  SELECT w.status, w.started_at, w.ends_at INTO v_window
    FROM public.fn_vip_trial_window(p_user_id) w;
  IF v_window.status IS DISTINCT FROM 'started' THEN
    RETURN v_window.status IS NOT DISTINCT FROM 'recorded';
  END IF;
  -- Both or neither: a phone or device that already holds a week undoes this one.
  INSERT INTO public.vip_trial_identities (identity_kind, identity_hash, user_id)
  SELECT k.identity_kind, k.identity_hash, p_user_id
    FROM public.fn_vip_trial_identity_keys(p_user_id) k;
  INSERT INTO public.vip_trials (user_id, started_at, ends_at)
  VALUES (p_user_id, v_window.started_at, v_window.ends_at);
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  -- Writing the week down never fails what the player was doing. The week
  -- itself is unaffected: it is read from the seat.
  RAISE WARNING 'vip trial not recorded for %: % %', p_user_id, SQLSTATE, SQLERRM;
  RETURN false;
END
$function$;

-- ---------------------------------------------------------------------------
-- 3. The one answer.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_vip_entitlement_features(p_state text)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT jsonb_build_object(
    -- Behind the wall: every entitled state.
    'rabbit_hunt', w, 'time_bank_seconds', w, 'throwable', w,
    'auto_time_bank', w, 'all_in_squeeze', w, 'offline_protection', w, 'show_stack_bb', w,
    'player_hud', w, 'session_recap', w, 'full_hand_history', w, 'player_notes', w,
    'advanced_stats', w, 'premium_table_assets', w,
    -- Status: a pass does not carry it.
    'vip_crest', s, 'double_daily_diamonds', s,
    -- Anything with cash value or kept for good (promo chips, monthly diamonds,
    -- the freeroll seat, the pack bonus, kept cosmetics, loyalty months).
    'membership_value', m)
  FROM (SELECT COALESCE(p_state IN ('lifetime', 'vip', 'trial', 'pass'), false) AS w,
               COALESCE(p_state IN ('lifetime', 'vip', 'trial'), false) AS s,
               COALESCE(p_state IN ('lifetime', 'vip'), false) AS m) x
$function$;

CREATE FUNCTION public.fn_vip_entitlement(p_user_id uuid, p_at timestamptz DEFAULT now())
 RETURNS TABLE(state text, is_vip boolean, starts_at timestamptz, ends_at timestamptz,
               features jsonb, allowances jsonb, meter_source text, meter_key text,
               metered_from timestamptz, pass_ends_at timestamptz)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_profile record;
  v_trial   record;
  v_pass    record;
  v_monthly jsonb := public.fn_vip_monthly_allowances();
  v_month   timestamptz := date_trunc('month', p_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_key     text := to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM');
BEGIN
  SELECT p.is_vip, p.vip_tier, p.vip_expires_at INTO v_profile
    FROM public.profiles p WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_profile.is_vip IS TRUE AND v_profile.vip_tier IS NOT DISTINCT FROM 'lifetime' THEN
    RETURN QUERY SELECT 'lifetime'::text, true, NULL::timestamptz, NULL::timestamptz,
      public.fn_vip_entitlement_features('lifetime'), NULL::jsonb,
      'lifetime_vip'::text, v_key, v_month, NULL::timestamptz;
    RETURN;
  END IF;
  -- An expired VIP is not a VIP.
  IF v_profile.is_vip IS TRUE
     AND (v_profile.vip_expires_at IS NULL OR v_profile.vip_expires_at > p_at) THEN
    RETURN QUERY SELECT 'vip'::text, true, NULL::timestamptz, v_profile.vip_expires_at,
      public.fn_vip_entitlement_features('vip'), v_monthly,
      'vip_monthly'::text, v_key, v_month, NULL::timestamptz;
    RETURN;
  END IF;

  SELECT w.started_at, w.ends_at INTO v_trial
    FROM public.fn_vip_trial_window(p_user_id) w
   WHERE w.started_at <= p_at AND w.ends_at > p_at;

  -- The all-access pass is the only one that opens the table features; the
  -- single-feature World Hub passes do not. fn_purchase_premium_pass writes it.
  SELECT a.id, COALESCE(a.created_at, a.expires_at - interval '24 hours') AS bought_at, a.expires_at
    INTO v_pass
    FROM public.premium_feature_access a
   WHERE a.user_id = p_user_id AND a.feature_key = 'daily_unlock_all' AND a.expires_at > p_at
   ORDER BY a.expires_at DESC, a.id
   LIMIT 1;

  IF v_trial.started_at IS NULL AND v_pass.id IS NULL THEN
    RETURN QUERY SELECT 'none'::text, false, NULL::timestamptz, NULL::timestamptz,
      public.fn_vip_entitlement_features('none'), '{}'::jsonb,
      NULL::text, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  -- Each week and each pass has a count of its own, so neither starts used up
  -- and neither is refilled by the first of the month. A pass bought during the
  -- week is spent first: it was paid for and it ends sooner.
  RETURN QUERY SELECT
    CASE WHEN v_trial.started_at IS NOT NULL THEN 'trial' ELSE 'pass' END,
    false,
    COALESCE(v_trial.started_at, v_pass.bought_at),
    COALESCE(v_trial.ends_at, v_pass.expires_at),
    public.fn_vip_entitlement_features(
      CASE WHEN v_trial.started_at IS NOT NULL THEN 'trial' ELSE 'pass' END),
    CASE WHEN v_pass.id IS NOT NULL
         THEN v_monthly - 'emoji_pack' - 'tag_pack'
         -- A quarter of a VIP month: 125 rabbit hunts, 125 throwables, 1,000 seconds.
         ELSE jsonb_build_object(
           'rabbit_hunt', (v_monthly->>'rabbit_hunt')::integer / 4,
           'time_bank_seconds', (v_monthly->>'time_bank_seconds')::integer / 4,
           'throwable', (v_monthly->>'throwable')::integer / 4) END,
    CASE WHEN v_pass.id IS NOT NULL THEN 'vip_pass' ELSE 'vip_trial' END,
    CASE WHEN v_pass.id IS NOT NULL THEN 'pass:' || v_pass.id::text ELSE 'trial' END,
    CASE WHEN v_pass.id IS NOT NULL THEN v_pass.bought_at ELSE v_trial.started_at END,
    v_pass.expires_at;
END
$function$;

CREATE FUNCTION public.fn_vip_entitlement_meter(p_user_id uuid, p_feature text, p_at timestamptz DEFAULT now())
 RETURNS TABLE(state text, is_vip boolean, entitled boolean, unlimited boolean, source text,
               allowance integer, used integer, meter_key text, metered_from timestamptz)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  e      record;
  v_used integer := 0;
BEGIN
  -- A name the allowance source does not know is refused, never read as nothing.
  PERFORM public.fn_vip_monthly_allowance(p_feature);
  SELECT * INTO e FROM public.fn_vip_entitlement(p_user_id, p_at);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF e.meter_key IS NOT NULL THEN
    IF p_feature = 'throwable' THEN
      SELECT count(*)::integer INTO v_used FROM public.throw_usage t
       WHERE t.user_id = p_user_id AND t.created_at >= e.metered_from;
    ELSE
      SELECT COALESCE(sum(u.usage_count), 0)::integer INTO v_used
        FROM public.vip_feature_usage_monthly u
       WHERE u.user_id = p_user_id AND u.feature = p_feature AND u.month = e.meter_key;
    END IF;
  END IF;
  RETURN QUERY SELECT e.state, e.is_vip,
    e.state = 'lifetime' OR e.allowances ? p_feature, e.state = 'lifetime', e.meter_source,
    CASE WHEN e.state <> 'lifetime' THEN COALESCE((e.allowances->>p_feature)::integer, 0) END,
    v_used, e.meter_key, e.metered_from;
END
$function$;

CREATE FUNCTION public.fn_vip_entitlement_report(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  e         record;
  v_trial   record;
  v_metered jsonb;
BEGIN
  PERFORM public.fn_vip_trial_record(p_user_id);
  SELECT * INTO e FROM public.fn_vip_entitlement(p_user_id);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_trial FROM public.fn_vip_trial_window(p_user_id);
  SELECT jsonb_object_agg(f.feature, jsonb_build_object(
           'unlimited', m.unlimited, 'allowance', m.allowance, 'used', m.used,
           'remaining', CASE WHEN NOT m.unlimited THEN GREATEST(m.allowance - m.used, 0) END))
    INTO v_metered
    FROM unnest(ARRAY['rabbit_hunt', 'time_bank_seconds', 'throwable']) AS f(feature)
    CROSS JOIN LATERAL public.fn_vip_entitlement_meter(p_user_id, f.feature) m;
  RETURN jsonb_build_object(
    'user_id', p_user_id, 'state', e.state, 'is_vip', e.is_vip, 'starts_at', e.starts_at, 'ends_at', e.ends_at,
    'pass_ends_at', e.pass_ends_at, 'features', e.features, 'allowances', v_metered,
    'trial', jsonb_build_object(
      'status', CASE
        WHEN v_trial.ends_at <= now() THEN 'ended'
        WHEN v_trial.started_at IS NOT NULL THEN 'started'
        WHEN v_trial.status IN ('not_started', 'identity_unknown') THEN 'not_started'
        ELSE 'not_available' END,
      'started_at', v_trial.started_at, 'ends_at', v_trial.ends_at));
END
$function$;

CREATE FUNCTION public.fn_my_vip_entitlement()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- Takes no argument: a player can ask only about themselves.
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('state', 'signed_out');
  END IF;
  RETURN COALESCE(public.fn_vip_entitlement_report(auth.uid()), jsonb_build_object('state', 'signed_out'));
END
$function$;

COMMENT ON FUNCTION public.fn_vip_entitlement(uuid, timestamptz) IS
  'The one server answer to "is this player VIP, Lifetime, on the free week, on a pass, or none of these", when it ends and what it includes. Every VIP-gated table feature reads it, directly or through fn_vip_entitlement_meter. A player the database does not know gets no row. Never read profiles.is_vip to decide a feature.';
COMMENT ON FUNCTION public.fn_vip_entitlement_meter(uuid, text, timestamptz) IS
  'One metered feature for one player: entitled or not, unlimited or not, the allowance, what is used and the count it is used against (the UTC month for VIP, a count of its own for the free week and for each pass).';
COMMENT ON FUNCTION public.fn_vip_trial_window(uuid) IS
  'The free first week of a player: the recorded row, or the same answer worked out from their first seat since the programme opened. One week a person (verified phone or device), never for anyone who has held VIP.';
COMMENT ON FUNCTION public.fn_vip_trial_record(uuid) IS
  'Writes a started free week down. Never raises, never waits: the seat does not call it, and every reader gets the same answer without the row.';
COMMENT ON FUNCTION public.fn_vip_entitlement_report(uuid) IS
  'fn_vip_entitlement as one JSON document with the use of each allowance and the state of the free week. service_role (World Hub server); a player reads their own through fn_my_vip_entitlement().';

REVOKE ALL ON FUNCTION public.fn_vip_ever_held(uuid), public.fn_vip_trial_identity_keys(uuid),
  public.fn_vip_trial_first_seat(uuid), public.fn_vip_trial_window(uuid), public.fn_vip_trial_record(uuid),
  public.fn_vip_entitlement_features(text), public.fn_vip_entitlement(uuid, timestamptz),
  public.fn_vip_entitlement_meter(uuid, text, timestamptz), public.fn_vip_entitlement_report(uuid),
  public.fn_my_vip_entitlement()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_vip_ever_held(uuid), public.fn_vip_trial_identity_keys(uuid),
  public.fn_vip_trial_first_seat(uuid), public.fn_vip_trial_window(uuid), public.fn_vip_trial_record(uuid),
  public.fn_vip_entitlement_features(text), public.fn_vip_entitlement(uuid, timestamptz),
  public.fn_vip_entitlement_meter(uuid, text, timestamptz), public.fn_vip_entitlement_report(uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_my_vip_entitlement() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The nine readers. Each body is the one installed before this file with
--    only its own VIP test and allowance read replaced by the one answer.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_consume_rabbit_hunt_v2(p_user_id uuid, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_meter           record;
  v_default_cost    CONSTANT int := 5;
  v_is_vip          boolean;
  v_is_lifetime     boolean;
  v_month           text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_used            int;
  v_cost            int;
  v_row             record;
  v_deduct          jsonb;
  v_balance         integer;
  v_request_payload jsonb := jsonb_build_object(
    'feature', 'rabbit_hunt',
    'user_id', p_user_id
  );
  v_cached_kind     text;
  v_cached_payload  jsonb;
  v_cached_result   jsonb;
  v_result          jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'fn_consume_rabbit_hunt_v2 is engine-only';
  END IF;
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'User Id Required');
  END IF;
  IF p_request_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Secure Request Id Required');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'digital_purchase_request:' || p_user_id::text || ':' || p_request_id::text,
      0
    )
  );

  SELECT r.purchase_kind, r.request_payload, r.result
    INTO v_cached_kind, v_cached_payload, v_cached_result
    FROM public.digital_purchase_receipts r
   WHERE r.user_id = p_user_id
     AND r.request_id = p_request_id;

  IF FOUND THEN
    IF v_cached_kind IS DISTINCT FROM 'rabbit_hunt'
       OR v_cached_payload IS DISTINCT FROM v_request_payload
    THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Request Id Already Used For Another Purchase',
        'code', 'REQUEST_ID_REUSED'
      );
    END IF;

    RETURN v_cached_result || jsonb_build_object(
      'diamonds_spent', 0,
      'original_diamonds_spent',
        COALESCE(
          (v_cached_result->>'original_diamonds_spent')::integer,
          (v_cached_result->>'diamonds_spent')::integer,
          0
        ),
      'idempotent', true,
      'consumed', false
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('rabbit_hunt:' || p_user_id::text, 0));

  PERFORM public.fn_vip_trial_record(p_user_id);
  SELECT * INTO v_meter FROM public.fn_vip_entitlement_meter(p_user_id, 'rabbit_hunt');
  v_is_vip := v_meter.entitled;
  v_is_lifetime := v_meter.unlimited;
  v_month := COALESCE(v_meter.meter_key, v_month);

  IF v_is_vip IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'unknown user');
  END IF;

  IF v_is_lifetime THEN
    INSERT INTO public.vip_feature_usage_monthly
      (user_id, feature, month, usage_count, updated_at)
    VALUES
      (p_user_id, 'rabbit_hunt', v_month, 1, now())
    ON CONFLICT (user_id, feature, month) DO UPDATE
       SET usage_count = public.vip_feature_usage_monthly.usage_count + 1,
           updated_at = now();

    v_result := jsonb_build_object(
      'success', true,
      'source', 'lifetime_vip',
      'unlimited', true,
      'vip_remaining', null,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.digital_purchase_receipts
      (user_id, request_id, purchase_kind, request_payload, result)
    VALUES
      (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
    RETURN v_result;
  END IF;

  -- AN EXPIRING CREDIT IS SPENT BEFORE AN ALLOWANCE THAT RENEWS. A daily
  -- bonus credit lives seven days; the VIP allowance comes back on the
  -- first. Soonest to expire first.
  SELECT id, uses_remaining, source INTO v_row
    FROM public.feature_purchases
   WHERE user_id = p_user_id
     AND feature = 'rabbit_hunt'
     AND COALESCE(uses_remaining, 0) > 0
     AND expires_at IS NOT NULL
     AND expires_at > now()
   ORDER BY expires_at ASC, created_at ASC
   FOR UPDATE
   LIMIT 1;

  IF FOUND THEN
    UPDATE public.feature_purchases
       SET uses_remaining = uses_remaining - 1
     WHERE id = v_row.id;

    v_result := jsonb_build_object(
      'success', true,
      'source', 'purchased',
      'expiring', true,
      'credit_source', v_row.source,
      'uses_remaining', v_row.uses_remaining - 1,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.digital_purchase_receipts
      (user_id, request_id, purchase_kind, request_payload, result)
    VALUES
      (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
    RETURN v_result;
  END IF;

  IF v_is_vip THEN
    v_used := v_meter.used;

    IF v_used < v_meter.allowance THEN
      INSERT INTO public.vip_feature_usage_monthly
        (user_id, feature, month, usage_count, updated_at)
      VALUES
        (p_user_id, 'rabbit_hunt', v_month, 1, now())
      ON CONFLICT (user_id, feature, month) DO UPDATE
         SET usage_count = public.vip_feature_usage_monthly.usage_count + 1,
             updated_at = now();

      v_result := jsonb_build_object(
        'success', true,
        'source', v_meter.source,
        'vip_used', v_used + 1,
        'vip_remaining', v_meter.allowance - (v_used + 1),
        'diamonds_spent', 0,
        'idempotent', false,
        'consumed', true
      );
      INSERT INTO public.digital_purchase_receipts
        (user_id, request_id, purchase_kind, request_payload, result)
      VALUES
        (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
      RETURN v_result;
    END IF;
  END IF;

  SELECT id, uses_remaining, source INTO v_row
    FROM public.feature_purchases
   WHERE user_id = p_user_id
     AND feature = 'rabbit_hunt'
     AND COALESCE(uses_remaining, 0) > 0
     AND (expires_at IS NULL OR expires_at > now())
   ORDER BY created_at
   FOR UPDATE
   LIMIT 1;

  IF FOUND THEN
    UPDATE public.feature_purchases
       SET uses_remaining = uses_remaining - 1
     WHERE id = v_row.id;

    v_result := jsonb_build_object(
      'success', true,
      'source', 'purchased',
      'credit_source', v_row.source,
      'uses_remaining', v_row.uses_remaining - 1,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.digital_purchase_receipts
      (user_id, request_id, purchase_kind, request_payload, result)
    VALUES
      (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
    RETURN v_result;
  END IF;

  SELECT COALESCE(diamond_cost, v_default_cost) INTO v_cost
    FROM public.feature_pricing
   WHERE feature = 'rabbit_hunt'
   LIMIT 1;
  v_cost := COALESCE(v_cost, v_default_cost);

  IF v_cost < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Rabbit Hunt Pricing Is Invalid');
  END IF;

  IF v_cost > 0 THEN
    v_deduct := public.deduct_diamonds(
      p_user_id          => p_user_id,
      p_amount           => v_cost,
      p_description      => 'Rabbit Hunt',
      p_transaction_type => 'feature_purchase',
      p_source           => 'rabbit_hunt',
      p_reference_id     => 'rabbit_use_' || p_user_id::text || '_' || p_request_id::text
    );

    IF COALESCE((v_deduct->>'success')::boolean, false) IS NOT TRUE THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'insufficient_diamonds',
        'cost', v_cost,
        'diamonds_remaining', (v_deduct->>'balance')::numeric
      );
    END IF;

    IF COALESCE((v_deduct->>'idempotent')::boolean, false) THEN
      v_result := jsonb_build_object(
        'success', true,
        'source', 'diamonds',
        'diamonds_spent', 0,
        'original_diamonds_spent', v_cost,
        'diamonds_remaining', (v_deduct->>'balance')::numeric,
        'idempotent', true,
        'consumed', false
      );
      INSERT INTO public.digital_purchase_receipts
        (user_id, request_id, purchase_kind, request_payload, result)
      VALUES
        (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
      RETURN v_result;
    END IF;
    v_balance := (v_deduct->>'balance')::integer;
  ELSE
    SELECT p.diamonds INTO v_balance
      FROM public.profiles p
     WHERE p.id = p_user_id;
  END IF;

  v_result := jsonb_build_object(
    'success', true,
    'source', 'diamonds',
    'diamonds_spent', v_cost,
    'diamonds_remaining', v_balance,
    'idempotent', false,
    'consumed', true
  );
  INSERT INTO public.digital_purchase_receipts
    (user_id, request_id, purchase_kind, request_payload, result)
  VALUES
    (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_consume_rabbit_hunt_v2(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_consume_rabbit_hunt_v2(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_rabbit_hunt_charge_preview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid       uuid := auth.uid();
  v_meter     record;
  v_vip       boolean;
  v_lifetime  boolean;
  v_diamonds  integer;
  v_used      integer;
  v_credits   integer;
  v_row       record;
  v_cost      integer;
  v_remaining integer;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('source', 'signed_out');
  END IF;
  SELECT * INTO v_meter FROM public.fn_vip_entitlement_meter(v_uid, 'rabbit_hunt');
  v_vip := v_meter.entitled;
  v_lifetime := v_meter.unlimited;
  SELECT COALESCE(p.diamonds, 0) INTO v_diamonds
    FROM public.profiles p WHERE p.id = v_uid;
  IF v_vip IS NULL THEN
    RETURN jsonb_build_object('source', 'signed_out');
  END IF;
  v_used := v_meter.used;
  SELECT COALESCE(SUM(f.uses_remaining), 0)::int INTO v_credits
    FROM public.feature_purchases f
   WHERE f.user_id = v_uid AND f.feature = 'rabbit_hunt'
     AND COALESCE(f.uses_remaining, 0) > 0
     AND (f.expires_at IS NULL OR f.expires_at > now());
  v_remaining := CASE WHEN v_vip AND NOT v_lifetime THEN GREATEST(v_meter.allowance - v_used, 0) END;

  IF v_lifetime THEN
    RETURN jsonb_build_object('source', 'lifetime_vip', 'cost_diamonds', 0, 'unlimited', true,
      'is_vip', v_meter.is_vip, 'entitlement', v_meter.state, 'lifetime', true, 'vip_remaining', NULL, 'credits_left', v_credits);
  END IF;

  SELECT f.source, f.expires_at INTO v_row
    FROM public.feature_purchases f
   WHERE f.user_id = v_uid AND f.feature = 'rabbit_hunt'
     AND COALESCE(f.uses_remaining, 0) > 0
     AND f.expires_at IS NOT NULL AND f.expires_at > now()
   ORDER BY f.expires_at ASC, f.created_at ASC
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('source', 'credit', 'cost_diamonds', 0, 'credit_source', v_row.source,
      'credit_expires_at', v_row.expires_at, 'is_vip', v_meter.is_vip, 'entitlement', v_meter.state, 'lifetime', false,
      'vip_remaining', v_remaining, 'credits_left', v_credits);
  END IF;

  IF v_vip AND v_used < v_meter.allowance THEN
    RETURN jsonb_build_object('source', 'vip_allowance', 'cost_diamonds', 0, 'is_vip', v_meter.is_vip, 'entitlement', v_meter.state,
      'lifetime', false, 'vip_remaining', v_remaining, 'credits_left', v_credits);
  END IF;

  SELECT f.source INTO v_row
    FROM public.feature_purchases f
   WHERE f.user_id = v_uid AND f.feature = 'rabbit_hunt'
     AND COALESCE(f.uses_remaining, 0) > 0
     AND (f.expires_at IS NULL OR f.expires_at > now())
   ORDER BY f.created_at
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('source', 'credit', 'cost_diamonds', 0, 'credit_source', v_row.source,
      'credit_expires_at', NULL, 'is_vip', v_meter.is_vip, 'entitlement', v_meter.state, 'lifetime', false,
      'vip_remaining', v_remaining, 'credits_left', v_credits);
  END IF;

  SELECT COALESCE(fp.diamond_cost, 5) INTO v_cost FROM public.feature_pricing fp
   WHERE fp.feature = 'rabbit_hunt' LIMIT 1;
  v_cost := COALESCE(v_cost, 5);
  RETURN jsonb_build_object('source', 'diamonds', 'cost_diamonds', v_cost,
    'diamonds_balance', v_diamonds, 'affordable', v_diamonds >= v_cost, 'is_vip', v_meter.is_vip, 'entitlement', v_meter.state,
    'lifetime', false, 'vip_remaining', v_remaining, 'credits_left', v_credits);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_rabbit_hunt_charge_preview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_rabbit_hunt_charge_preview() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_reveal_rabbit_hunt(p_table_id uuid, p_hand_number bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller   uuid := (SELECT auth.uid());
  v_offer    record;
  v_played   boolean := false;
  v_is_vip   boolean := false;
  v_used     integer := 0;
  v_meter    record;
  v_price    integer;
  v_deduct   jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication required');
  END IF;

  SELECT * INTO v_offer FROM public.rabbit_hunt_offers
   WHERE table_id = p_table_id AND hand_number = p_hand_number;
  IF v_offer.table_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'no rabbit hunt available for that hand');
  END IF;

  -- Already revealed this exact hand: free, and no second charge.
  IF EXISTS (SELECT 1 FROM public.rabbit_hunt_reveals r
              WHERE r.user_id = v_caller AND r.table_id = p_table_id
                AND r.hand_number = p_hand_number) THEN
    RETURN jsonb_build_object('success', true, 'charged', 0, 'already_revealed', true,
                              'cards', v_offer.cards, 'board_len', v_offer.board_len);
  END IF;

  -- You may only rabbit hunt a hand you were dealt into.
  SELECT EXISTS (
    SELECT 1 FROM public.hand_history h
     WHERE h.table_id = p_table_id AND h.hand_number = p_hand_number
       AND jsonb_typeof(h.players) = 'array'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(h.players) pl
                    WHERE pl->>'userId' = v_caller::text)
  ) INTO v_played;

  IF NOT v_played THEN
    -- Settlement may not have written hand_history yet; a live seat counts.
    SELECT EXISTS (
      SELECT 1 FROM public.table_seats s
       WHERE s.table_id = p_table_id AND s.user_id = v_caller
         AND (s.left_at IS NULL OR s.left_at > now() - interval '5 minutes')
    ) INTO v_played;
  END IF;

  IF NOT v_played THEN
    RETURN jsonb_build_object('success', false, 'error', 'you did not play that hand');
  END IF;

  -- An expired VIP is not a VIP.
  PERFORM public.fn_vip_trial_record(v_caller);
  SELECT * INTO v_meter FROM public.fn_vip_entitlement_meter(v_caller, 'rabbit_hunt');
  v_is_vip := COALESCE(v_meter.entitled, false);
  v_used := COALESCE(v_meter.used, 0);

  IF v_is_vip AND (v_meter.unlimited OR v_used < v_meter.allowance) THEN
    IF v_meter.is_vip THEN
      PERFORM public.fn_increment_vip_usage(v_caller, 'rabbit_hunt');
    ELSE
      -- The free week and a pass are counted on their own, not on the month.
      INSERT INTO public.vip_feature_usage_monthly
        (user_id, feature, month, usage_count, updated_at)
      VALUES (v_caller, 'rabbit_hunt', v_meter.meter_key, 1, now())
      ON CONFLICT (user_id, feature, month) DO UPDATE
         SET usage_count = public.vip_feature_usage_monthly.usage_count + 1,
             updated_at = now();
    END IF;
    INSERT INTO public.rabbit_hunt_reveals (user_id, table_id, hand_number, charged)
    VALUES (v_caller, p_table_id, p_hand_number, 0);
    RETURN jsonb_build_object('success', true, 'charged', 0,
                              'free_remaining', v_meter.allowance - v_used - 1,
                              'cards', v_offer.cards, 'board_len', v_offer.board_len);
  END IF;

  SELECT diamond_cost INTO v_price FROM public.feature_pricing WHERE feature = 'rabbit_hunt';
  v_price := COALESCE(v_price, 1);

  -- Deterministic reference_id makes the charge idempotent per (hand, user).
  -- Cooldown explicitly 0: consecutive hands are legitimate, rapid hunts.
  v_deduct := public.deduct_diamonds(
    p_user_id          := v_caller,
    p_amount           := v_price,
    p_description      := 'Rabbit hunt',
    p_transaction_type := 'feature_purchase',
    p_source           := 'rabbit_hunt',
    p_metadata         := jsonb_build_object('table_id', p_table_id, 'hand_number', p_hand_number),
    p_reference_id     := 'rabbit_' || p_table_id::text || '_' || p_hand_number::text || '_' || v_caller::text,
    p_cooldown_seconds := 0
  );

  IF COALESCE((v_deduct->>'success')::boolean, false) = false THEN
    RETURN jsonb_build_object('success', false,
      'error', COALESCE(v_deduct->>'error', 'not enough diamonds'),
      'diamond_cost', v_price);
  END IF;

  PERFORM public.fn_increment_vip_usage(v_caller, 'rabbit_hunt');
  INSERT INTO public.rabbit_hunt_reveals (user_id, table_id, hand_number, charged)
  VALUES (v_caller, p_table_id, p_hand_number, v_price);

  RETURN jsonb_build_object('success', true, 'charged', v_price,
                            'cards', v_offer.cards, 'board_len', v_offer.board_len);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_reveal_rabbit_hunt(uuid,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_reveal_rabbit_hunt(uuid,bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_use_throwable_v2(p_throwable_id text, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid         uuid := auth.uid();
  v_vip         boolean;
  v_lifetime    boolean;
  v_used        integer;
  v_meter       record;
  v_member_free constant integer := 30;
  v_limit       integer;
  v_credit      uuid;
  v_credit_src  text;
  v_left        integer;
  v_res         jsonb;
  v_result      jsonb;
  v_cached_id   text;
  v_cached      jsonb;
  v_month_start timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;
  IF p_throwable_id IS NULL OR length(p_throwable_id) = 0 OR length(p_throwable_id) > 64 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid Throwable');
  END IF;
  IF p_request_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Secure Request Id Required');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('throwable:request:' || v_uid::text || ':' || p_request_id::text, 0)
  );

  SELECT r.throwable_id, r.result
    INTO v_cached_id, v_cached
    FROM public.throwable_use_receipts r
   WHERE r.user_id = v_uid
     AND r.request_id = p_request_id;

  IF v_cached IS NOT NULL THEN
    IF v_cached_id IS DISTINCT FROM p_throwable_id THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Request Id Already Used For Another Throwable'
      );
    END IF;
    RETURN v_cached || jsonb_build_object(
      'diamonds_spent', 0,
      'original_diamonds_spent',
        COALESCE(
          (v_cached->>'original_diamonds_spent')::integer,
          (v_cached->>'diamonds_spent')::integer,
          0
        ),
      'idempotent', true,
      'consumed', false
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('throwable:' || v_uid::text, 0));

  v_month_start := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

  PERFORM public.fn_vip_trial_record(v_uid);
  SELECT * INTO v_meter
    FROM public.fn_vip_entitlement_meter(v_uid, 'throwable', clock_timestamp());
  v_vip := v_meter.entitled;
  v_lifetime := v_meter.unlimited;
  v_month_start := COALESCE(v_meter.metered_from, v_month_start);

  IF v_vip IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unknown User');
  END IF;

  -- Unlimited means no inventory meter, not unlimited write throughput. The
  -- visible selector already has the same 1.5-second animation cooldown; pin it
  -- here under the per-account advisory lock so a crafted browser client cannot
  -- turn the Lifetime audit trail into an unbounded database-write endpoint.
  IF EXISTS (
    SELECT 1
      FROM public.throw_usage tu
     WHERE tu.user_id = v_uid
       AND tu.created_at > clock_timestamp() - interval '1500 milliseconds'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Please Wait Before Sending Another Throwable',
      'code', 'RATE_LIMITED',
      'retry_after_ms', 1500
    );
  END IF;

  IF v_lifetime THEN
    INSERT INTO public.throw_usage (user_id, throwable_id, paid_diamonds, created_at)
    VALUES (v_uid, p_throwable_id, false, clock_timestamp());

    v_result := jsonb_build_object(
      'success', true,
      'paid', false,
      'source', 'lifetime_vip',
      'unlimited', true,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.throwable_use_receipts (user_id, request_id, throwable_id, result)
    VALUES (v_uid, p_request_id, p_throwable_id, v_result);
    RETURN v_result;
  END IF;

  -- AN EXPIRING CREDIT IS SPENT BEFORE AN ALLOWANCE THAT RENEWS. A daily
  -- bonus credit lives seven days; the monthly allowance comes back on the
  -- first. Soonest to expire first.
  LOOP
    SELECT id, source INTO v_credit, v_credit_src
      FROM public.feature_purchases
     WHERE user_id = v_uid
       AND feature = 'throwable'
       AND COALESCE(uses_remaining, 0) > 0
       AND expires_at IS NOT NULL
       AND expires_at > clock_timestamp()
     ORDER BY expires_at ASC, created_at ASC
     LIMIT 1
     FOR UPDATE;

    EXIT WHEN v_credit IS NULL;
    UPDATE public.feature_purchases
       SET uses_remaining = uses_remaining - 1
     WHERE id = v_credit
       AND user_id = v_uid
       AND COALESCE(uses_remaining, 0) > 0
       AND (expires_at IS NULL OR expires_at > clock_timestamp())
     RETURNING uses_remaining INTO v_left;
    EXIT WHEN FOUND;
  END LOOP;

  IF v_credit IS NOT NULL THEN
    INSERT INTO public.throw_usage (user_id, throwable_id, paid_diamonds, created_at)
    VALUES (v_uid, p_throwable_id, false, clock_timestamp());

    v_result := jsonb_build_object(
      'success', true,
      'paid', false,
      'source', 'purchased',
      'from_pack', true,
      'expiring', true,
      'credit_source', v_credit_src,
      'pack_remaining', v_left,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.throwable_use_receipts (user_id, request_id, throwable_id, result)
    VALUES (v_uid, p_request_id, p_throwable_id, v_result);
    RETURN v_result;
  END IF;

  v_limit := CASE WHEN v_vip THEN v_meter.allowance ELSE v_member_free END;
  IF v_limit > 0 THEN
    SELECT count(*) INTO v_used
      FROM public.throw_usage
     WHERE user_id = v_uid
       AND created_at >= v_month_start;

    IF v_used < v_limit THEN
      INSERT INTO public.throw_usage (user_id, throwable_id, paid_diamonds, created_at)
      VALUES (v_uid, p_throwable_id, false, clock_timestamp());

      v_result := jsonb_build_object(
        'success', true,
        'paid', false,
        'source', CASE WHEN v_vip THEN v_meter.source ELSE 'member_monthly' END,
        'free_remaining', v_limit - v_used - 1,
        'diamonds_spent', 0,
        'idempotent', false,
        'consumed', true
      );
      INSERT INTO public.throwable_use_receipts (user_id, request_id, throwable_id, result)
      VALUES (v_uid, p_request_id, p_throwable_id, v_result);
      RETURN v_result;
    END IF;
  END IF;

  LOOP
    SELECT id, source INTO v_credit, v_credit_src
      FROM public.feature_purchases
     WHERE user_id = v_uid
       AND feature = 'throwable'
       AND COALESCE(uses_remaining, 0) > 0
       AND (expires_at IS NULL OR expires_at > clock_timestamp())
     ORDER BY created_at ASC
     LIMIT 1
     FOR UPDATE;

    EXIT WHEN v_credit IS NULL;
    -- A selected credit may expire while its row lock is awaited. Recheck
    -- at consumption, then select the next valid pack before charging diamonds.
    UPDATE public.feature_purchases
       SET uses_remaining = uses_remaining - 1
     WHERE id = v_credit
       AND user_id = v_uid
       AND COALESCE(uses_remaining, 0) > 0
       AND (expires_at IS NULL OR expires_at > clock_timestamp())
     RETURNING uses_remaining INTO v_left;
    EXIT WHEN FOUND;
  END LOOP;

  IF v_credit IS NOT NULL THEN

    INSERT INTO public.throw_usage (user_id, throwable_id, paid_diamonds, created_at)
    VALUES (v_uid, p_throwable_id, false, clock_timestamp());

    v_result := jsonb_build_object(
      'success', true,
      'paid', false,
      'source', 'purchased',
      'from_pack', true,
      'credit_source', v_credit_src,
      'pack_remaining', v_left,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.throwable_use_receipts (user_id, request_id, throwable_id, result)
    VALUES (v_uid, p_request_id, p_throwable_id, v_result);
    RETURN v_result;
  END IF;

  v_res := public.deduct_diamonds(
    v_uid,
    1,
    'Throwable: ' || p_throwable_id,
    'throwable'
  );

  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', COALESCE(v_res->>'error', 'Diamond Charge Failed')
    );
  END IF;

  INSERT INTO public.throw_usage (user_id, throwable_id, paid_diamonds, created_at)
  VALUES (v_uid, p_throwable_id, true, clock_timestamp());

  v_result := jsonb_build_object(
    'success', true,
    'paid', true,
    'source', 'diamonds',
    'diamonds_spent', 1,
    'balance', (v_res->>'balance')::numeric,
    'idempotent', false,
    'consumed', true
  );
  INSERT INTO public.throwable_use_receipts (user_id, request_id, throwable_id, result)
  VALUES (v_uid, p_request_id, p_throwable_id, v_result);
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_use_throwable_v2(text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_use_throwable_v2(text,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_consume_time_bank(p_user_id uuid, p_seconds integer, p_request_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_vip      boolean;
  v_is_lifetime boolean;
  v_month       text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_used        int;
  v_from_vip    int := 0;
  v_remaining   int;
  v_uses_needed int;
  v_uses_taken  int := 0;
  v_expiring_taken int := 0;
  v_row         record;
  v_take        int;
  v_receipt     jsonb;
  v_result      jsonb;
  v_meter       record;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'fn_consume_time_bank is engine-only';
  END IF;
  IF p_seconds IS NULL OR p_seconds <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'p_seconds must be positive');
  END IF;

  -- A REPLAY NEVER TOUCHES A BALANCE (2026-09-28). Checked before the
  -- advisory lock, before anything is read: an already-receipted request_id
  -- is answered from its own receipt, full stop.
  IF p_request_id IS NOT NULL THEN
    SELECT result INTO v_receipt
      FROM public.time_bank_consume_receipts
     WHERE request_id = p_request_id;
    IF FOUND THEN
      RETURN v_receipt || jsonb_build_object('idempotent_replay', true);
    END IF;
  END IF;

  -- A FENCED GENERATION ONLY READS ITS RECEIPT (2026-10-03). The request hook
  -- admits a fenced manager's re-ask of a lost debit under its own marker so
  -- the answer above can reach it; it never debits. No receipt: fenced.
  IF current_setting('app.smarter_data_actor', true) = 'fenced-manager-time-bank-receipt' THEN
    RAISE EXCEPTION 'TOURNAMENT_MANAGER_FENCED: lease generation is no longer current'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('time_bank:' || p_user_id::text, 0));

  -- Re-check under the lock: a concurrent call with the same request_id for
  -- the same user (the retry this migration exists to make safe) serializes
  -- on the lock above and, once the first commits, is answered here instead
  -- of deducting a second time.
  IF p_request_id IS NOT NULL THEN
    SELECT result INTO v_receipt
      FROM public.time_bank_consume_receipts
     WHERE request_id = p_request_id;
    IF FOUND THEN
      RETURN v_receipt || jsonb_build_object('idempotent_replay', true);
    END IF;
  END IF;

  PERFORM public.fn_vip_trial_record(p_user_id);
  SELECT * INTO v_meter FROM public.fn_vip_entitlement_meter(p_user_id, 'time_bank_seconds');
  v_is_vip := v_meter.entitled;
  v_is_lifetime := v_meter.unlimited;
  v_month := COALESCE(v_meter.meter_key, v_month);

  IF v_is_vip IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'unknown user');
  END IF;

  IF v_is_lifetime THEN
    INSERT INTO public.vip_feature_usage_monthly
      (user_id, feature, month, usage_count, updated_at)
    VALUES
      (p_user_id, 'time_bank_seconds', v_month, p_seconds, now())
    ON CONFLICT (user_id, feature, month) DO UPDATE
       SET usage_count = public.vip_feature_usage_monthly.usage_count + EXCLUDED.usage_count,
           updated_at = now();

    v_result := jsonb_build_object(
      'success', true,
      'source', 'lifetime_vip',
      'unlimited', true,
      'consumed_vip_seconds', p_seconds,
      'consumed_purchased_uses', 0,
      'shortfall_seconds', 0
    );
    IF p_request_id IS NOT NULL THEN
      INSERT INTO public.time_bank_consume_receipts (request_id, user_id, seconds, result)
      VALUES (p_request_id, p_user_id, p_seconds, v_result)
      ON CONFLICT (request_id) DO NOTHING;
    END IF;
    RETURN v_result;
  END IF;

  v_remaining := p_seconds;

  -- AN EXPIRING CREDIT IS SPENT BEFORE AN ALLOWANCE THAT RENEWS. A daily
  -- bonus credit lives seven days; the VIP allowance comes back on the
  -- first. One use is twenty seconds; soonest to expire first.
  v_uses_needed := CEIL(v_remaining / 20.0)::int;
  FOR v_row IN
    SELECT id, uses_remaining
      FROM public.feature_purchases
     WHERE user_id = p_user_id
       AND feature = 'time_bank_seconds'
       AND COALESCE(uses_remaining, 0) > 0
       AND expires_at IS NOT NULL
       AND expires_at > now()
     ORDER BY expires_at ASC, created_at ASC
     FOR UPDATE
  LOOP
    EXIT WHEN v_uses_needed <= 0;
    v_take := LEAST(v_row.uses_remaining, v_uses_needed);
    UPDATE public.feature_purchases
       SET uses_remaining = uses_remaining - v_take
     WHERE id = v_row.id;
    v_uses_taken := v_uses_taken + v_take;
    v_expiring_taken := v_expiring_taken + v_take;
    v_uses_needed := v_uses_needed - v_take;
  END LOOP;
  v_remaining := GREATEST(0, v_remaining - v_expiring_taken * 20);

  IF v_remaining > 0 AND v_is_vip THEN
    v_used := v_meter.used;

    v_from_vip := LEAST(v_remaining, GREATEST(0, v_meter.allowance - v_used));
    IF v_from_vip > 0 THEN
      INSERT INTO public.vip_feature_usage_monthly
        (user_id, feature, month, usage_count, updated_at)
      VALUES
        (p_user_id, 'time_bank_seconds', v_month, v_from_vip, now())
      ON CONFLICT (user_id, feature, month) DO UPDATE
         SET usage_count = public.vip_feature_usage_monthly.usage_count + EXCLUDED.usage_count,
             updated_at = now();
      v_remaining := v_remaining - v_from_vip;
    END IF;
  END IF;

  IF v_remaining > 0 THEN
    v_uses_needed := CEIL(v_remaining / 20.0)::int;
    FOR v_row IN
      SELECT id, uses_remaining
        FROM public.feature_purchases
       WHERE user_id = p_user_id
         AND feature = 'time_bank_seconds'
         AND COALESCE(uses_remaining, 0) > 0
         AND (expires_at IS NULL OR expires_at > now())
       ORDER BY created_at
       FOR UPDATE
    LOOP
      EXIT WHEN v_uses_needed <= 0;
      v_take := LEAST(v_row.uses_remaining, v_uses_needed);
      UPDATE public.feature_purchases
         SET uses_remaining = uses_remaining - v_take
       WHERE id = v_row.id;
      v_uses_taken := v_uses_taken + v_take;
      v_uses_needed := v_uses_needed - v_take;
    END LOOP;
    v_remaining := GREATEST(0, v_remaining - (v_uses_taken - v_expiring_taken) * 20);
  END IF;

  v_result := jsonb_build_object(
    'success', true,
    'consumed_vip_seconds', v_from_vip,
    'consumed_purchased_uses', v_uses_taken,
    'consumed_expiring_uses', v_expiring_taken,
    'shortfall_seconds', v_remaining
  );
  IF p_request_id IS NOT NULL THEN
    INSERT INTO public.time_bank_consume_receipts (request_id, user_id, seconds, result)
    VALUES (p_request_id, p_user_id, p_seconds, v_result)
    ON CONFLICT (request_id) DO NOTHING;
  END IF;
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_consume_time_bank(uuid,integer,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_consume_time_bank(uuid,integer,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_time_bank_allowance_v2(p_user_ids uuid[])
 RETURNS TABLE(user_id uuid, is_vip boolean, is_lifetime boolean, unlimited_activations boolean, vip_seconds_remaining integer, purchased_seconds integer, extra_seconds integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The engine asks this for a player's first hand at a table, after the seat
  -- has committed, so a free week that has started is written down here.
  SELECT public.fn_vip_trial_record(p.id)
    FROM public.profiles p
   WHERE p.id = ANY(p_user_ids)
     AND (auth.role() = 'service_role' OR p.id = auth.uid());
  WITH vip AS (
    SELECT p.id, m.is_vip, m.unlimited AS is_lifetime, m.entitled,
           GREATEST(0, m.allowance - m.used) AS seconds_left
      FROM public.profiles p
      CROSS JOIN LATERAL public.fn_vip_entitlement_meter(p.id, 'time_bank_seconds') m
     WHERE p.id = ANY(p_user_ids)
       AND (auth.role() = 'service_role' OR p.id = auth.uid())
  ), bought AS (
    SELECT fp.user_id AS uid, COALESCE(SUM(fp.uses_remaining), 0)::int * 20 AS secs
      FROM public.feature_purchases fp
     WHERE fp.user_id IN (SELECT vip.id FROM vip)
       AND fp.feature = 'time_bank_seconds'
       AND COALESCE(fp.uses_remaining, 0) > 0
       AND (fp.expires_at IS NULL OR fp.expires_at > now())
     GROUP BY 1
  )
  SELECT
    v.id,
    v.is_vip,
    v.is_lifetime,
    v.is_lifetime,
    CASE
      WHEN v.is_lifetime THEN NULL
      WHEN v.entitled THEN v.seconds_left
      ELSE 0
    END,
    COALESCE(b.secs, 0),
    CASE
      WHEN v.is_lifetime THEN 0
      WHEN v.entitled THEN v.seconds_left + COALESCE(b.secs, 0)
      ELSE COALESCE(b.secs, 0)
    END
  FROM vip v
  LEFT JOIN bought b ON b.uid = v.id;
$function$;

REVOKE ALL ON FUNCTION public.fn_time_bank_allowance_v2(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_time_bank_allowance_v2(uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_time_bank_allowance(p_user_ids uuid[])
 RETURNS TABLE(user_id uuid, is_vip boolean, vip_seconds_remaining integer, purchased_seconds integer, extra_seconds integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH vip AS (
    SELECT p.id, m.is_vip, m.entitled, GREATEST(0, m.allowance - m.used) AS seconds_left
      FROM public.profiles p
      CROSS JOIN LATERAL public.fn_vip_entitlement_meter(p.id, 'time_bank_seconds') m
     WHERE p.id = ANY(p_user_ids)
       AND (auth.role() = 'service_role' OR p.id = auth.uid())
  ), bought AS (
    SELECT
      fp.user_id AS uid,
      COALESCE(SUM(fp.uses_remaining), 0)::int * 20 AS secs
    FROM public.feature_purchases fp
    WHERE fp.user_id IN (SELECT vip.id FROM vip)
      AND fp.feature = 'time_bank_seconds'
      AND COALESCE(fp.uses_remaining, 0) > 0
      AND (fp.expires_at IS NULL OR fp.expires_at > now())
    GROUP BY 1
  )
  SELECT
    v.id,
    v.is_vip,
    CASE
      WHEN v.entitled THEN v.seconds_left
      ELSE 0
    END,
    COALESCE(b.secs, 0),
    CASE
      WHEN v.entitled THEN v.seconds_left
      ELSE 0
    END + COALESCE(b.secs, 0)
  FROM vip v
  LEFT JOIN bought b ON b.uid = v.id;
$function$;

REVOKE ALL ON FUNCTION public.fn_time_bank_allowance(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_time_bank_allowance(uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_purchase_feature_v2(p_user_id uuid, p_feature text, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller            uuid := auth.uid();
  v_price             record;
  v_deduct            jsonb;
  v_expires           timestamptz;
  v_uses              integer;
  v_category          text;
  v_asset_id          text;
  v_is_customization  boolean := false;
  v_lifetime_included boolean := false;
  v_entitlement       record;
  v_balance           integer;
  v_request_payload   jsonb := jsonb_build_object('feature', p_feature);
  v_cached_kind       text;
  v_cached_payload    jsonb;
  v_cached_result     jsonb;
  v_result            jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;
  IF p_user_id IS DISTINCT FROM v_caller THEN
    RETURN jsonb_build_object('success', false, 'error', 'Purchases Are Limited To Your Own Account');
  END IF;
  IF p_request_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Secure Request Id Required');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'digital_purchase_request:' || v_caller::text || ':' || p_request_id::text,
      0
    )
  );

  SELECT r.purchase_kind, r.request_payload, r.result
    INTO v_cached_kind, v_cached_payload, v_cached_result
    FROM public.digital_purchase_receipts r
   WHERE r.user_id = v_caller
     AND r.request_id = p_request_id;

  IF FOUND THEN
    IF v_cached_kind IS DISTINCT FROM 'feature'
       OR v_cached_payload IS DISTINCT FROM v_request_payload
    THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Request Id Already Used For Another Purchase',
        'code', 'REQUEST_ID_REUSED'
      );
    END IF;

    -- DIAMOND PHASE 11: A RETRY GETS ITS FIRST RECEIPT. The stored result is
    -- the first answer, and it answers every retry word for word - the cost it
    -- charged, the grant it made, the balance it left - so a client that lost
    -- the first response reads what its purchase did. Nothing moves.
    RETURN v_cached_result;
  END IF;

  SELECT feature, diamond_cost, usage_type INTO v_price
    FROM public.feature_pricing
   WHERE feature = p_feature;
  IF v_price.feature IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unknown Feature: ' || p_feature);
  END IF;
  IF v_price.diamond_cost < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Feature Pricing Is Invalid');
  END IF;

  SELECT * INTO v_entitlement FROM public.fn_vip_entitlement(v_caller);
  v_lifetime_included := COALESCE(v_entitlement.state = 'lifetime', false)
    AND p_feature = ANY(ARRAY[
      'rabbit_hunt',
      'time_bank_seconds',
      'throwable',
      'emoji_pack',
      'tag_pack',
      'show_stack_bb',
      'offline_protection',
      'auto_time_bank'
    ]::text[]);

  IF v_lifetime_included THEN
    SELECT p.diamonds INTO v_balance
      FROM public.profiles p
     WHERE p.id = v_caller;

    v_result := jsonb_build_object(
      'success', true,
      'included', true,
      'unlimited', v_price.usage_type = 'per_use',
      'source', 'lifetime_vip',
      'cost', 0,
      'usage_type', v_price.usage_type,
      'idempotent', false,
      'granted', false,
      'diamonds_remaining', v_balance
    );
    INSERT INTO public.digital_purchase_receipts
      (user_id, request_id, purchase_kind, request_payload, result)
    VALUES
      (v_caller, p_request_id, 'feature', v_request_payload, v_result);
    RETURN v_result;
  END IF;

  -- A session feature behind the wall is never sold to a player who is already
  -- behind it: VIP, the free week and a pass include it. Consumables stay on
  -- sale, because an allowance can run out.
  IF p_feature = ANY(ARRAY['show_stack_bb', 'offline_protection', 'auto_time_bank']::text[])
     AND COALESCE((v_entitlement.features->>p_feature)::boolean, false) THEN
    SELECT p.diamonds INTO v_balance
      FROM public.profiles p
     WHERE p.id = v_caller;

    v_result := jsonb_build_object(
      'success', true,
      'included', true,
      'unlimited', false,
      'source', v_entitlement.meter_source,
      'cost', 0,
      'usage_type', v_price.usage_type,
      'idempotent', false,
      'granted', false,
      'diamonds_remaining', v_balance
    );
    INSERT INTO public.digital_purchase_receipts
      (user_id, request_id, purchase_kind, request_payload, result)
    VALUES
      (v_caller, p_request_id, 'feature', v_request_payload, v_result);
    RETURN v_result;
  END IF;

  IF p_feature LIKE 'studio:%' THEN
    v_category := split_part(p_feature, ':', 2);
    v_asset_id := substring(p_feature from length('studio:' || v_category || ':') + 1);
    v_is_customization := v_category IN (
      'theme_id', 'table_id', 'button_id', 'background_id', 'face_deck_id'
    ) AND COALESCE(v_asset_id, '') <> '';
  ELSIF p_feature LIKE 'card_back_%' THEN
    v_category := 'cards_id';
    v_asset_id := substring(p_feature from length('card_back_') + 1);
    v_is_customization := COALESCE(v_asset_id, '') <> '';
  END IF;

  IF v_is_customization AND v_price.usage_type = 'permanent' THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('fn_purchase_feature:customization:' || v_caller::text, 0)
    );
  ELSE
    PERFORM pg_advisory_xact_lock(
      hashtextextended('fn_purchase_feature:' || v_caller::text || ':' || p_feature, 0)
    );
  END IF;

  IF v_price.usage_type IN ('permanent', 'per_session') THEN
    IF EXISTS (
      SELECT 1
        FROM public.feature_purchases
       WHERE user_id = v_caller
         AND feature = p_feature
         AND (expires_at IS NULL OR expires_at > now())
    ) THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'already_owned',
        'already_owned', true,
        'usage_type', v_price.usage_type,
        'ownership_source', 'purchase_receipt'
      );
    END IF;

    -- The free week and a pass lend a VIP design; they do not stop a player
    -- buying it to keep.
    IF v_is_customization
       AND (COALESCE(v_entitlement.state, 'none') NOT IN ('trial', 'pass')
            OR EXISTS (SELECT 1 FROM public.cosmetic_catalog c
                        WHERE c.category = v_category AND c.asset_id = v_asset_id AND c.tier = 'free')
            OR EXISTS (SELECT 1 FROM public.theme_asset_unlocks u
                        WHERE u.user_id = v_caller AND u.category = v_category
                          AND u.asset_id = v_asset_id))
       AND public.sp_theme_asset_is_owned(v_caller, v_category, v_asset_id)
    THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'already_owned',
        'already_owned', true,
        'usage_type', v_price.usage_type,
        'ownership_source', 'entitlement'
      );
    END IF;
  END IF;

  IF v_price.diamond_cost > 0 THEN
    v_deduct := public.deduct_diamonds(
      p_user_id          := v_caller,
      p_amount           := v_price.diamond_cost,
      p_description      := 'Feature purchase: ' || p_feature,
      p_transaction_type := 'feature_purchase',
      p_source           := 'feature_purchase',
      p_metadata         := jsonb_build_object('feature', p_feature),
      p_reference_id     := 'feat_' || v_caller::text || '_' || p_request_id::text
    );
    IF COALESCE((v_deduct->>'success')::boolean, false) = false THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', COALESCE(v_deduct->>'error', 'Diamond Charge Failed')
      );
    END IF;

    -- deduct_diamonds deliberately deduplicates a repeated request receipt.
    -- Never turn that one debit into two grants after a response-lost retry.
    IF COALESCE((v_deduct->>'idempotent')::boolean, false) THEN
      v_result := jsonb_build_object(
        'success', true,
        'cost', 0,
        'original_cost', v_price.diamond_cost,
        'usage_type', v_price.usage_type,
        'idempotent', true,
        'granted', false,
        'diamonds_remaining', (v_deduct->>'balance')::integer
      );
      INSERT INTO public.digital_purchase_receipts
        (user_id, request_id, purchase_kind, request_payload, result)
      VALUES
        (v_caller, p_request_id, 'feature', v_request_payload, v_result);
      RETURN v_result;
    END IF;
    v_balance := (v_deduct->>'balance')::integer;
  ELSE
    SELECT p.diamonds INTO v_balance
      FROM public.profiles p
     WHERE p.id = v_caller;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'User Not Found');
    END IF;
  END IF;

  v_uses := CASE v_price.usage_type WHEN 'per_use' THEN 1 ELSE NULL END;
  v_expires := CASE v_price.usage_type
    WHEN 'per_session' THEN now() + interval '8 hours'
    ELSE NULL
  END;

  INSERT INTO public.feature_purchases
    (user_id, feature, cost, usage_type, uses_remaining, expires_at)
  VALUES
    (v_caller, p_feature, v_price.diamond_cost, v_price.usage_type, v_uses, v_expires);

  v_result := jsonb_build_object(
    'success', true,
    'cost', v_price.diamond_cost,
    'usage_type', v_price.usage_type,
    'idempotent', false,
    'granted', true,
    'diamonds_remaining', v_balance
  );
  INSERT INTO public.digital_purchase_receipts
    (user_id, request_id, purchase_kind, request_payload, result)
  VALUES
    (v_caller, p_request_id, 'feature', v_request_payload, v_result);
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_purchase_feature_v2(uuid,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_purchase_feature_v2(uuid,text,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.sp_theme_asset_is_owned(p_user_id uuid, p_category text, p_asset_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tier text;
  v_is_vip boolean;
BEGIN
  SELECT tier INTO v_tier
    FROM public.cosmetic_catalog
   WHERE category = p_category AND asset_id = p_asset_id;

  IF v_tier IS NULL THEN RETURN false; END IF;
  IF v_tier = 'free' THEN RETURN true; END IF;

  -- Lent while entitled, never kept: nothing is written here.
  SELECT (e.features->>'premium_table_assets')::boolean
    INTO v_is_vip
    FROM public.fn_vip_entitlement(p_user_id) e;

  IF COALESCE(v_is_vip, false) THEN RETURN true; END IF;

  IF p_category = 'cards_id' AND EXISTS (
    SELECT 1
      FROM public.feature_purchases fp
     WHERE fp.user_id = p_user_id
       AND fp.feature = 'card_back_' || p_asset_id
  ) THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.theme_asset_unlocks u
     WHERE u.user_id = p_user_id
       AND u.category = p_category
       AND u.asset_id = p_asset_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.sp_theme_asset_is_owned(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sp_theme_asset_is_owned(uuid,text,text) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Every PL/pgSQL body is run before COMMIT and undone. The caller is
--    nobody, so each answers its own refusal; where a player who has never held
--    VIP exists (a schema-only copy has none) the one answer is read for them.
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_vip_trial_window
-- @probe-for: public.fn_vip_trial_record
-- @probe-for: public.fn_vip_entitlement
-- @probe-for: public.fn_vip_entitlement_meter
-- @probe-for: public.fn_vip_entitlement_report
DO $probe$
DECLARE
  v_user uuid;
  v_e    record;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF EXISTS (SELECT 1 FROM public.fn_vip_entitlement(gen_random_uuid()))
     OR EXISTS (SELECT 1 FROM public.fn_vip_entitlement_meter(gen_random_uuid(), 'rabbit_hunt'))
     OR public.fn_vip_entitlement_report(gen_random_uuid()) IS NOT NULL
     OR public.fn_vip_trial_record(gen_random_uuid()) THEN
    RAISE EXCEPTION 'nobody was given an entitlement';
  END IF;
  IF (SELECT w.status FROM public.fn_vip_trial_window(gen_random_uuid()) w) IS DISTINCT FROM 'not_open' THEN
    RAISE EXCEPTION 'the free week is on at install';
  END IF;
  -- The rest of the body runs with the switch on; the unwind turns it off.
  PERFORM public.fn_vip_trial_open();
  IF (SELECT w.status FROM public.fn_vip_trial_window(gen_random_uuid()) w) IS DISTINCT FROM 'identity_unknown' THEN
    RAISE EXCEPTION 'nobody was given a free week';
  END IF;
  SELECT p.id INTO v_user FROM public.profiles p
   WHERE p.is_vip IS NOT TRUE AND p.vip_expires_at IS NULL AND p.phone_verified IS TRUE
   LIMIT 1;
  IF v_user IS NOT NULL THEN
    SELECT * INTO v_e FROM public.fn_vip_entitlement(v_user);
    IF v_e.is_vip IS DISTINCT FROM false OR v_e.state IS NULL OR v_e.state IN ('vip', 'lifetime')
       OR public.fn_vip_entitlement_report(v_user)->>'is_vip' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'a player who never held VIP was answered %', v_e;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_consume_rabbit_hunt_v2
-- @probe-for: public.fn_consume_time_bank
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF public.fn_consume_rabbit_hunt_v2(gen_random_uuid(), gen_random_uuid())->>'error'
     IS DISTINCT FROM 'unknown user' THEN
    RAISE EXCEPTION 'a rabbit hunt was consumed for nobody';
  END IF;
  IF public.fn_consume_time_bank(gen_random_uuid(), 20, gen_random_uuid())->>'error'
     IS DISTINCT FROM 'unknown user' THEN
    RAISE EXCEPTION 'a time bank was consumed for nobody';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_my_vip_entitlement
-- @probe-for: public.fn_rabbit_hunt_charge_preview
-- @probe-for: public.fn_reveal_rabbit_hunt
-- @probe-for: public.fn_use_throwable_v2
-- @probe-for: public.sp_theme_asset_is_owned
DO $probe$
DECLARE v_sub text := gen_random_uuid()::text;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', v_sub)::text, true);
  IF public.fn_my_vip_entitlement()->>'state' IS DISTINCT FROM 'signed_out' THEN
    RAISE EXCEPTION 'nobody was given an entitlement';
  END IF;
  IF public.fn_rabbit_hunt_charge_preview()->>'source' IS DISTINCT FROM 'signed_out' THEN
    RAISE EXCEPTION 'a preview was priced for nobody';
  END IF;
  IF public.fn_reveal_rabbit_hunt(gen_random_uuid(), -1)->>'success' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'a hand that was never dealt was revealed';
  END IF;
  IF public.fn_use_throwable_v2('probe', gen_random_uuid())->>'error'
     IS DISTINCT FROM 'Unknown User' THEN
    RAISE EXCEPTION 'a throwable was used by nobody';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cosmetic_catalog c
              WHERE c.tier <> 'free'
                AND public.sp_theme_asset_is_owned(v_sub::uuid, c.category, c.asset_id)
              LIMIT 1) THEN
    RAISE EXCEPTION 'a premium design belongs to nobody';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The purchase door asks for a live session first, so nobody is turned away
-- there. Reaching that refusal proves the declarations; the rest of the body is
-- run by tests/unit/vipEntitlement.pg.test.ts.
-- @probe-for: public.fn_purchase_feature_v2
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF public.fn_purchase_feature_v2(gen_random_uuid(), 'show_stack_bb', gen_random_uuid())->>'success'
     IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'a feature was sold to nobody';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN invalid_authorization_specification THEN NULL;
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The two SQL bodies are planned when they are created; run them once too.
DO $planned$
BEGIN
  PERFORM * FROM public.fn_time_bank_allowance_v2(ARRAY[gen_random_uuid()]);
  PERFORM * FROM public.fn_time_bank_allowance(ARRAY[gen_random_uuid()]);
END $planned$;

DO $grants$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['public.vip_trials', 'public.vip_trial_identities', 'public.vip_trial_program'] LOOP
    IF has_table_privilege('anon', v_table, 'SELECT') OR has_table_privilege('authenticated', v_table, 'SELECT')
       OR has_table_privilege('authenticated', v_table, 'INSERT') OR has_table_privilege('service_role', v_table, 'INSERT') THEN
      RAISE EXCEPTION 'vip-entitlement-20261223: a client role can reach %', v_table;
    END IF;
  END LOOP;
  IF (SELECT g.opened_at FROM public.vip_trial_program g) IS NOT NULL
     OR has_function_privilege('service_role', 'public.fn_vip_trial_open()', 'EXECUTE') THEN
    RAISE EXCEPTION 'vip-entitlement-20261223: the free week is on, or a client role can turn it on';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_index i
                  WHERE i.indexrelid = to_regclass('public.premium_feature_access_player_expiry_idx') AND i.indisvalid) THEN
    RAISE EXCEPTION 'vip-entitlement-20261223: premium_feature_access_player_expiry_idx is missing or invalid';
  END IF;
  IF public.fn_vip_entitlement_features('trial')->>'membership_value' <> 'false'
     OR public.fn_vip_entitlement_features('pass')->>'vip_crest' <> 'false'
     OR public.fn_vip_entitlement_features(NULL)->>'rabbit_hunt' <> 'false' THEN
    RAISE EXCEPTION 'vip-entitlement-20261223: a state includes something it was not given';
  END IF;
END $grants$;


DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_consume_rabbit_hunt_v2(uuid,uuid)', '304487d5c9f4b315bdf7b99a5d7f5fb3'),
    ('public.fn_rabbit_hunt_charge_preview()', 'a788dc561345bcc4e243978cbebd3b3b'),
    ('public.fn_reveal_rabbit_hunt(uuid,bigint)', '09a6f373e43447b2618c5289e4ea9cb4'),
    ('public.fn_use_throwable_v2(text,uuid)', 'afd71f8e113f88c4b4f6f3c274c3c321'),
    ('public.fn_consume_time_bank(uuid,integer,uuid)', 'f8744b71db3d37927c075602351ead57'),
    ('public.fn_time_bank_allowance_v2(uuid[])', '43fc7dbbd1ded9fbe6f5ea953e3e686b'),
    ('public.fn_time_bank_allowance(uuid[])', 'ae5856ad2aa9652815a68447707a8f14'),
    ('public.fn_purchase_feature_v2(uuid,text,uuid)', '5252cf01d90355527fdb1d9c1d1d8808'),
    ('public.sp_theme_asset_is_owned(uuid,text,text)', '758f488132cb0992050d5b26b68124a0')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'vip-entitlement-20261223: post-image drift on %', r.sig;
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
