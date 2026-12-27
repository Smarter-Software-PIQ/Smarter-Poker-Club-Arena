-- 20261227002853_promo_chips_never_expire_and_terms_dec29.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Owner direction, December 26, 2026: "And make the promo chips never expire,
-- I don't want an expiration date on promo chips anymore."
--
-- 1. Sets public.ca_promo_play_through_settings.expiry_days to NULL (drops
--    NOT NULL, sets DEFAULT NULL, adds validated CHECK (expiry_days IS NULL))
--    so every grant recorder (which computes granted_at + make_interval(days =>
--    v_settings.expiry_days)) writes expires_at = NULL automatically.
-- 2. Clears expires_at = NULL on every open grant in
--    public.ca_promo_play_through_grants and adds the CHECK constraint
--    (closed_at IS NOT NULL OR expires_at IS NULL) NOT VALID before that
--    UPDATE, so no open promo grant can carry an expiration date;
--    20261227044853 validates it. (Edited in place 2026-12-27 before its first
--    install: as merged it ran two transactions and was refused with
--    migration_applier_claim_unrecorded.)
-- 3. Updates public.fn_ca_promo_campaign_presets and
--    public.fn_set_promo_campaign_preset so presets always report and store
--    expiry_days = NULL (never expires) and refuse positive expiry windows.
-- 4. Registers the updated Terms revision (2026-12-29-ca4c1f3f27a805e6) in
--    public.fn_ca_accept_terms_revision, preserving 2026-12-28-c47fc49f60793053
--    and all older revisions.
--
-- @replaces-md5: public.fn_ca_promo_campaign_presets(text,uuid)=5d122b0f38865eddf7e891d77c022cc9
-- @replaces-md5: public.fn_set_promo_campaign_preset(text,uuid,text,numeric,numeric,integer)=00694f136f45f921185ae380451ebd39
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=73437a4d303749cd9532e8bafb436c2f
-- @live-proof: EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND expiry_days IS NULL) AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ca_promo_play_through_settings'::regclass AND conname = 'ca_promo_play_through_settings_no_expiry' AND convalidated) AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ca_promo_play_through_grants'::regclass AND conname = 'ca_promo_open_grants_never_expire') AND NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants WHERE closed_at IS NULL AND expires_at IS NOT NULL) AND position('PROMO_NEVER_EXPIRE_20261226' IN pg_get_functiondef('public.fn_set_promo_campaign_preset(text,uuid,text,numeric,numeric,integer)'::regprocedure)) > 0 AND position('2026-12-29-ca4c1f3f27a805e6' IN pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_campaign_presets(text,uuid)'::regprocedure)) IS DISTINCT FROM '5d122b0f38865eddf7e891d77c022cc9' THEN
    RAISE EXCEPTION 'promo-never-expire-20261226: pre-image drift on fn_ca_promo_campaign_presets';
  END IF;
  IF md5(pg_get_functiondef('public.fn_set_promo_campaign_preset(text,uuid,text,numeric,numeric,integer)'::regprocedure)) IS DISTINCT FROM '00694f136f45f921185ae380451ebd39' THEN
    RAISE EXCEPTION 'promo-never-expire-20261226: pre-image drift on fn_set_promo_campaign_preset';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) IS DISTINCT FROM '73437a4d303749cd9532e8bafb436c2f' THEN
    RAISE EXCEPTION 'promo-never-expire-20261226: pre-image drift on fn_ca_accept_terms_revision';
  END IF;
END $preimage$;

-- 1. Remove expiration date from global promo play-through settings.
ALTER TABLE public.ca_promo_play_through_settings
  ALTER COLUMN expiry_days DROP NOT NULL,
  ALTER COLUMN expiry_days SET DEFAULT NULL;

UPDATE public.ca_promo_play_through_settings
   SET expiry_days = NULL,
       updated_at = clock_timestamp()
 WHERE id
   AND expiry_days IS NOT NULL;

DO $constraint_settings$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.ca_promo_play_through_settings'::regclass
       AND conname = 'ca_promo_play_through_settings_no_expiry'
  ) THEN
    ALTER TABLE public.ca_promo_play_through_settings
      ADD CONSTRAINT ca_promo_play_through_settings_no_expiry
      CHECK (expiry_days IS NULL) NOT VALID;
  END IF;
END $constraint_settings$;

ALTER TABLE public.ca_promo_play_through_settings
  VALIDATE CONSTRAINT ca_promo_play_through_settings_no_expiry;

-- 2. Clear expiration dates on all open grants. The rule is added NOT VALID first,
--    while ca_promo_play_through_grants has no pending trigger events: the UPDATE
--    below queues one deferred ca_promo_grant_custody_conserved event per row, and
--    ALTER TABLE refuses a table with pending events. Every row the UPDATE writes
--    is checked by the rule at once. Validation of the rows it does not write is
--    its own file, 20261227044853, installed after this one is recorded. One
--    file, one transaction: a COMMIT inside the file fires the applier's claim
--    check before its history row exists (migration_applier_claim_unrecorded,
--    2026-12-27 04:14Z).
DO $constraint_grants$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.ca_promo_play_through_grants'::regclass
       AND conname = 'ca_promo_open_grants_never_expire'
  ) THEN
    ALTER TABLE public.ca_promo_play_through_grants
      ADD CONSTRAINT ca_promo_open_grants_never_expire
      CHECK (closed_at IS NOT NULL OR expires_at IS NULL) NOT VALID;
  END IF;
END $constraint_grants$;

UPDATE public.ca_promo_play_through_grants
   SET expires_at = NULL
 WHERE closed_at IS NULL
   AND expires_at IS NOT NULL;

-- 3. Remove expiration dates from campaign presets (always NULL = never expires).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_campaign_presets(
  p_scope_type text,
  p_scope_id uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club_settings jsonb;
  v_union_settings jsonb;
  v_union_id uuid;
  v_club_presets jsonb := '{}'::jsonb;
  v_union_presets jsonb := '{}'::jsonb;
  v_effective jsonb := '{}'::jsonb;
  v_default_preset jsonb := jsonb_build_object(
    'profit_multiplier', 2,
    'principal_multiplier', 4,
    'expiry_days', NULL,
    'source', 'standard_default'
  );
  v_key text;
  v_item jsonb;
BEGIN
  -- PROMO_NEVER_EXPIRE_20261226 / PROMO_P2_OPERATOR_RISK_20261221
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_scope_id IS NULL OR p_scope_type IS NULL OR p_scope_type NOT IN ('club', 'union') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_scope');
  END IF;
  IF p_scope_type = 'club' AND NOT public.fn_ca_is_club_staff(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  IF p_scope_type = 'union' AND NOT public.fn_is_union_operator(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  IF p_scope_type = 'union' THEN
    SELECT u.settings INTO v_union_settings FROM public.unions u WHERE u.id = p_scope_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'union_not_found');
    END IF;
    IF v_union_settings IS NOT NULL AND jsonb_typeof(v_union_settings -> 'promo_campaign_presets') = 'object' THEN
      v_union_presets := v_union_settings -> 'promo_campaign_presets';
    END IF;
  ELSE
    SELECT c.settings, c.union_id INTO v_club_settings, v_union_id FROM public.clubs c WHERE c.id = p_scope_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
    END IF;
    IF v_club_settings IS NOT NULL AND jsonb_typeof(v_club_settings -> 'promo_campaign_presets') = 'object' THEN
      v_club_presets := v_club_settings -> 'promo_campaign_presets';
    END IF;
    IF v_union_id IS NULL THEN
      SELECT uc.union_id INTO v_union_id
        FROM public.union_clubs uc
       WHERE uc.club_id = p_scope_id
       ORDER BY uc.joined_at ASC
       LIMIT 1;
    END IF;
    IF v_union_id IS NOT NULL THEN
      SELECT u.settings INTO v_union_settings FROM public.unions u WHERE u.id = v_union_id;
      IF v_union_settings IS NOT NULL AND jsonb_typeof(v_union_settings -> 'promo_campaign_presets') = 'object' THEN
        v_union_presets := v_union_settings -> 'promo_campaign_presets';
      END IF;
    END IF;
  END IF;

  FOR v_key IN
    SELECT DISTINCT k
      FROM (
        SELECT unnest(ARRAY['freeroll', 'leaderboard', 'wheel_arcade', 'promo_ticket', 'club_union_promo', 'agent_promo']) AS k
        UNION
        SELECT jsonb_object_keys(v_union_presets) AS k
        UNION
        SELECT jsonb_object_keys(v_club_presets) AS k
      ) keys
     ORDER BY k
  LOOP
    IF p_scope_type = 'club' AND v_club_presets ? v_key AND jsonb_typeof(v_club_presets -> v_key) = 'object' THEN
      v_item := (v_club_presets -> v_key) || jsonb_build_object(
        'expiry_days', NULL,
        'source', 'club'
      );
    ELSIF v_union_presets ? v_key AND jsonb_typeof(v_union_presets -> v_key) = 'object' THEN
      v_item := (v_union_presets -> v_key) || jsonb_build_object(
        'expiry_days', NULL,
        'source', CASE WHEN p_scope_type = 'union' THEN 'union' ELSE 'union_default' END
      );
    ELSE
      v_item := v_default_preset;
    END IF;
    v_effective := jsonb_set(v_effective, ARRAY[v_key], v_item, true);
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'promo_campaign_presets.v1',
    'scope_type', p_scope_type,
    'scope_id', p_scope_id,
    'presets', v_effective,
    'can_edit', true
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_campaign_presets(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_campaign_presets(text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_set_promo_campaign_preset(
  p_scope_type text,
  p_scope_id uuid,
  p_preset_key text,
  p_profit_multiplier numeric,
  p_principal_multiplier numeric,
  p_expiry_days integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_key text := lower(btrim(COALESCE(p_preset_key, '')));
  v_old_settings jsonb;
  v_old_presets jsonb;
  v_old_preset jsonb;
  v_new_preset jsonb;
  v_norm_profit numeric;
  v_norm_principal numeric;
BEGIN
  -- PROMO_NEVER_EXPIRE_20261226 / PROMO_P2_OPERATOR_RISK_20261221
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_scope_id IS NULL OR p_scope_type IS NULL OR p_scope_type NOT IN ('club', 'union') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_scope');
  END IF;
  IF v_key !~ '^[a-z0-9_]{2,40}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_preset_key');
  END IF;
  IF p_profit_multiplier IS NULL
     OR p_profit_multiplier::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_profit_multiplier < 1
     OR p_profit_multiplier > 6
     OR p_profit_multiplier <> round(p_profit_multiplier, 2) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_profit_multiplier');
  END IF;
  IF p_principal_multiplier IS NULL
     OR p_principal_multiplier::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_principal_multiplier < 2
     OR p_principal_multiplier > 8
     OR p_principal_multiplier <> round(p_principal_multiplier, 2) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_principal_multiplier');
  END IF;
  IF p_principal_multiplier < p_profit_multiplier THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'principal_below_profit');
  END IF;
  IF p_expiry_days IS NOT NULL AND p_expiry_days <> 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_expiry_days');
  END IF;

  v_norm_profit := round(p_profit_multiplier, 2);
  v_norm_principal := round(p_principal_multiplier, 2);
  v_new_preset := jsonb_build_object(
    'profit_multiplier', v_norm_profit,
    'principal_multiplier', v_norm_principal,
    'expiry_days', NULL
  );

  IF p_scope_type = 'union' THEN
    SELECT u.settings INTO v_old_settings FROM public.unions u WHERE u.id = p_scope_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'union_not_found');
    END IF;
    IF NOT public.fn_is_union_operator(p_scope_id, v_uid) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_a_union_operator');
    END IF;
    v_old_presets := CASE WHEN v_old_settings IS NOT NULL AND jsonb_typeof(v_old_settings -> 'promo_campaign_presets') = 'object'
                          THEN v_old_settings -> 'promo_campaign_presets' ELSE '{}'::jsonb END;
    v_old_preset := CASE WHEN v_old_presets ? v_key THEN v_old_presets -> v_key ELSE NULL END;

    UPDATE public.unions
       SET settings = jsonb_set(
             coalesce(settings, '{}'::jsonb),
             '{promo_campaign_presets}',
             jsonb_set(v_old_presets, ARRAY[v_key], v_new_preset, true),
             true
           )
     WHERE id = p_scope_id;
  ELSE
    SELECT c.settings INTO v_old_settings FROM public.clubs c WHERE c.id = p_scope_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
    END IF;
    IF NOT public.fn_ca_is_club_staff(p_scope_id, v_uid) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_a_club_admin');
    END IF;
    v_old_presets := CASE WHEN v_old_settings IS NOT NULL AND jsonb_typeof(v_old_settings -> 'promo_campaign_presets') = 'object'
                          THEN v_old_settings -> 'promo_campaign_presets' ELSE '{}'::jsonb END;
    v_old_preset := CASE WHEN v_old_presets ? v_key THEN v_old_presets -> v_key ELSE NULL END;

    UPDATE public.clubs
       SET settings = jsonb_set(
             coalesce(settings, '{}'::jsonb),
             '{promo_campaign_presets}',
             jsonb_set(v_old_presets, ARRAY[v_key], v_new_preset, true),
             true
           )
     WHERE id = p_scope_id;
  END IF;

  IF v_old_preset IS DISTINCT FROM v_new_preset THEN
    INSERT INTO public.ca_cashout_settings_audit(
      scope_type, scope_id, actor_id, setting_key, old_value, new_value
    ) VALUES (
      p_scope_type,
      p_scope_id,
      v_uid,
      'promo_campaign_presets',
      CASE WHEN v_old_preset IS NULL THEN NULL ELSE jsonb_build_object('preset_key', v_key) || v_old_preset END,
      jsonb_build_object('preset_key', v_key) || v_new_preset
    );
  END IF;

  RETURN public.fn_ca_promo_campaign_presets(p_scope_type, p_scope_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_promo_campaign_preset(text, uuid, text, numeric, numeric, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_promo_campaign_preset(text, uuid, text, numeric, numeric, integer) TO authenticated, service_role;

-- 4. Register the updated Terms revision (2026-12-29-ca4c1f3f27a805e6).
-- A refusal here is what a player reads as "Terms have changed. Refresh Club
-- Arena", and what PlayersLockedOutByTerms counts. Every older revision stays.
CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY[
    '2026-12-23-18f2aacce0a36ac0',
    '2026-12-24-8dec828dc0465029',
    '2026-12-25-b78e4875a8dde5a0',
    '2026-12-26-c88157f0fe748ea6',
    '2026-12-27-933ec00bf051248d',
    '2026-12-28-c47fc49f60793053',
    '2026-12-29-ca4c1f3f27a805e6'
  ];
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR array_position(c_accepted, p_terms_revision) IS NULL THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  SELECT p.club_arena_tos_accepted_at, p.club_arena_tos_revision
    INTO accepted_at, revision
    FROM public.profiles p
   WHERE p.id = p_user_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'terms_acceptance_profile_missing' USING ERRCODE = 'P0002';
  END IF;
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision) THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) TO service_role;

-- @probe-for: public.fn_ca_promo_campaign_presets
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_ca_promo_campaign_presets('club', gen_random_uuid());
  IF COALESCE(v_res ->> 'ok', '') <> 'false' THEN
    RAISE EXCEPTION 'fn_ca_promo_campaign_presets probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_promo_campaign_preset
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_set_promo_campaign_preset('club', gen_random_uuid(), 'freeroll', 2, 4, NULL);
    IF COALESCE(v_res ->> 'ok', '') <> 'false' THEN
      RAISE EXCEPTION 'fn_set_promo_campaign_preset probe unexpected: %', v_res;
    END IF;
  EXCEPTION WHEN sqlstate '28000' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_ca_accept_terms_revision it answers only to service_role and writes a player's acceptance; tests/legal-dates-move-with-the-words.law.test.tsx pins the revision

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_campaign_presets(text,uuid)'::regprocedure)) IS DISTINCT FROM '0f128d90afbebea7fc90642d5a37dede' THEN
    RAISE EXCEPTION 'promo-never-expire-20261226: post-image drift on fn_ca_promo_campaign_presets';
  END IF;
  IF md5(pg_get_functiondef('public.fn_set_promo_campaign_preset(text,uuid,text,numeric,numeric,integer)'::regprocedure)) IS DISTINCT FROM '3ac3a089b06333f4888542594bfd5f50' THEN
    RAISE EXCEPTION 'promo-never-expire-20261226: post-image drift on fn_set_promo_campaign_preset';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) IS DISTINCT FROM '6e107f02fbb5c97559f429ed9e0afe27' THEN
    RAISE EXCEPTION 'promo-never-expire-20261226: post-image drift on fn_ca_accept_terms_revision';
  END IF;
END $postimage$;

COMMIT;
