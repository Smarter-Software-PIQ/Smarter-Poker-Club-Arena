-- 20261212170359_operator_security_audit_log_and_anon_definer_hardening.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch (2026-12-12, security wave 3 database hardening).
--
-- WHAT THIS CHANGES, AND WHY:
--   1. Audit of all 34 live anon-executable SECURITY DEFINER functions in public:
--      - Revokes EXECUTE from PUBLIC, anon and authenticated on trigger function
--        public.fn_tournament_fee_names_its_player(), which cannot be called as
--        an RPC (trigger execution on public.rake_records is unaffected).
--      - Idempotently restates top-level REVOKE FROM PUBLIC, anon on the five
--        previously revoked functions (fn_home_is_group_staff,
--        fn_club_leaderboard_period_v2, fn_club_tournament_leaderboard_folded,
--        get_home_group_public_detail, get_venue_public_detail) so static replay
--        and live grants agree with docs/security/anon-executable-definers.json.
--      - Replaces wildcard PUBLIC EXECUTE on fn_global_leaderboard_period,
--        fn_user_rank_global_period and get_daily_challenge with explicit grants
--        to anon, authenticated and service_role.
--      - Pins pg_temp on every audited anon-executable SECURITY DEFINER whose
--        search_path omitted pg_temp, eliminating temp-schema shadowing.
--   2. Strictly append-only operator / god-mode security audit log:
--      - Creates smarter_private.operator_security_audit_log (RLS enabled,
--        service_role SELECT/INSERT only, zero foreign keys so cascades cannot
--        erase rows) with zero-bypass BEFORE UPDATE/DELETE and BEFORE TRUNCATE
--        triggers raising SQLSTATE P0403.
--      - Creates service_role-only public.fn_record_operator_security_audit(...)
--        with explicit REVOKE FROM PUBLIC, anon, authenticated and runtime role
--        enforcement.
--      - Wires AFTER triggers (in smarter_private) onto
--        public.ca_emergency_money_freeze (open/clear), public.role_changes
--        (insert), and public.profiles (role/is_admin updates) so freeze/thaw
--        and admin role mutations are recorded automatically and immutably.
--
-- LOCKS & COST:
--   - Single transaction under lock_timeout = 2s, statement_timeout = 8s.
--   - Catalog ACL / search_path updates take no table locks.
--   - New table creation + indexes only touch the newly created private table.
--   - AFTER triggers on ca_emergency_money_freeze, role_changes and profiles
--     take a brief ShareRowExclusiveLock (< 1ms) under lock_timeout = 2s.
--
-- Native PostgreSQL proof: tests/sql/wave3-security-concurrency-and-pii-2026-12-12/run.sh
-- Law test: tests/operator-security-audit-and-anon-definer-hardening.law.test.ts
-- periodic-work: none added.
--
-- @live-proof: (SELECT to_regclass('smarter_private.operator_security_audit_log') IS NOT NULL AND NOT has_function_privilege('anon', 'public.fn_tournament_fee_names_its_player()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_record_operator_security_audit(text,text,text,uuid,text,jsonb)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_record_operator_security_audit(text,text,text,uuid,text,jsonb)', 'EXECUTE') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_operator_security_audit_log_append_only' AND NOT tgisinternal) AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_operator_security_audit_log_no_truncate' AND NOT tgisinternal))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ============================================================================
-- 1. Anon-executable SECURITY DEFINER grant hardening and pg_temp pinning
-- ============================================================================

-- Trigger function: never callable as an RPC; trigger execution is unaffected.
REVOKE ALL ON FUNCTION public.fn_tournament_fee_names_its_player() FROM PUBLIC, anon, authenticated;

-- Idempotently assert top-level revokes for five functions already closed in prod
-- so static replay and docs/security/anon-executable-definers.json stay exact.
REVOKE EXECUTE ON FUNCTION public.fn_home_is_group_staff(uuid, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_club_leaderboard_period_v2(uuid, text, text, integer, integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_club_tournament_leaderboard_folded(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_home_group_public_detail(text, uuid, integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_venue_public_detail(text, integer, uuid) FROM PUBLIC, anon;

-- Revoke wildcard PUBLIC grant on three public readers whose explicit
-- anon/authenticated/service_role grants are already present in production.
REVOKE EXECUTE ON FUNCTION public.fn_global_leaderboard_period(text, text, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.fn_user_rank_global_period(uuid, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_daily_challenge() FROM PUBLIC;

-- Pin pg_temp on every audited SECURITY DEFINER whose search_path omitted it.
DO $pin_search_path$
DECLARE
  v_sig text;
  v_public_only constant text[] := ARRAY[
    'public.check_username_available(text)',
    'public.check_username_with_suggestions(text)',
    'public.find_live_games_nearby(double precision, double precision, numeric, text, text)',
    'public.find_similar_questions(text, numeric, integer)',
    'public.fn_ca_lightning_share_preview(uuid)',
    'public.fn_ca_table_share_preview(uuid)',
    'public.fn_ca_tournament_share_preview(uuid)',
    'public.fn_can_view_post(uuid, text, text[])',
    'public.fn_club_name_available(text)',
    'public.fn_shared_bonus_replay(uuid)',
    'public.fn_tournament_fee_names_its_player()',
    'public.fn_user_rank_global_period(uuid, text, text)',
    'public.get_daily_challenge()',
    'public.get_home_group_public_detail(text, uuid, integer)',
    'public.get_venue_public_detail(text, integer, uuid)'
  ];
  v_public_ext constant text[] := ARRAY[
    'public.fn_ca_shared_hand_open(text, boolean)',
    'public.fn_is_public_video_playback_eligible(text, text, text, uuid, text, text)',
    'public.fn_is_video_library_asset_eligible(uuid)',
    'public.fn_is_video_library_lineage_eligible(uuid, text, text, text, text)',
    'public.get_public_profile_by_username(text)',
    'public.legacy_transition_eligible(public.social_posts)',
    'public.legacy_transition_eligible(public.social_reels)'
  ];
BEGIN
  FOREACH v_sig IN ARRAY v_public_only LOOP
    IF to_regprocedure(v_sig) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', v_sig);
    END IF;
  END LOOP;

  FOREACH v_sig IN ARRAY v_public_ext LOOP
    IF to_regprocedure(v_sig) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions, pg_temp', v_sig);
    END IF;
  END LOOP;
END
$pin_search_path$;

-- ============================================================================
-- 2. Strictly append-only operator / god-mode security audit log
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS smarter_private;
REVOKE ALL ON SCHEMA smarter_private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA smarter_private TO service_role;

CREATE TABLE IF NOT EXISTS smarter_private.operator_security_audit_log (
  id          bigserial PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  action      text NOT NULL CHECK (btrim(action) <> ''),
  target_type text NOT NULL CHECK (btrim(target_type) <> ''),
  target_id   text,
  actor_id    uuid,
  actor_label text NOT NULL DEFAULT current_user,
  db_role     text NOT NULL DEFAULT current_user,
  txid        bigint NOT NULL DEFAULT pg_current_xact_id()::text::bigint,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_operator_security_audit_log_created_at
  ON smarter_private.operator_security_audit_log (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_operator_security_audit_log_action_created_at
  ON smarter_private.operator_security_audit_log (action, created_at DESC);

ALTER TABLE smarter_private.operator_security_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.operator_security_audit_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE smarter_private.operator_security_audit_log TO service_role;

REVOKE ALL ON SEQUENCE smarter_private.operator_security_audit_log_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE, SELECT ON SEQUENCE smarter_private.operator_security_audit_log_id_seq TO service_role;

-- Strictly zero-bypass immutability trigger (no erasure flag or cascade bypass).
CREATE OR REPLACE FUNCTION smarter_private.fn_operator_security_audit_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $fn$
BEGIN
  RAISE EXCEPTION '% on smarter_private.operator_security_audit_log is forbidden: operator security audit log is strictly append-only', TG_OP
    USING ERRCODE = 'P0403';
END;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_operator_security_audit_immutable() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_operator_security_audit_log_append_only ON smarter_private.operator_security_audit_log;
CREATE TRIGGER zz_operator_security_audit_log_append_only
  BEFORE UPDATE OR DELETE ON smarter_private.operator_security_audit_log
  FOR EACH ROW
  EXECUTE FUNCTION smarter_private.fn_operator_security_audit_immutable();

DROP TRIGGER IF EXISTS zz_operator_security_audit_log_no_truncate ON smarter_private.operator_security_audit_log;
CREATE TRIGGER zz_operator_security_audit_log_no_truncate
  BEFORE TRUNCATE ON smarter_private.operator_security_audit_log
  FOR EACH STATEMENT
  EXECUTE FUNCTION smarter_private.fn_operator_security_audit_immutable();

-- Service-role-only RPC helper for recording operator security events.
CREATE OR REPLACE FUNCTION public.fn_record_operator_security_audit(
  p_action      text,
  p_target_type text,
  p_target_id   text DEFAULT NULL,
  p_actor_id    uuid DEFAULT NULL,
  p_actor_label text DEFAULT NULL,
  p_detail      jsonb DEFAULT '{}'::jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $fn$
DECLARE
  v_jwt_role text;
  v_id       bigint;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '')
  );

  IF v_jwt_role IS NOT NULL THEN
    IF v_jwt_role <> 'service_role' THEN
      RAISE EXCEPTION 'fn_record_operator_security_audit requires service_role'
        USING ERRCODE = '42501';
    END IF;
  ELSIF current_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'fn_record_operator_security_audit requires service_role or database owner'
      USING ERRCODE = '42501';
  END IF;

  IF NULLIF(btrim(COALESCE(p_action, '')), '') IS NULL THEN
    RAISE EXCEPTION 'p_action must be non-empty' USING ERRCODE = '22023';
  END IF;
  IF NULLIF(btrim(COALESCE(p_target_type, '')), '') IS NULL THEN
    RAISE EXCEPTION 'p_target_type must be non-empty' USING ERRCODE = '22023';
  END IF;

  INSERT INTO smarter_private.operator_security_audit_log (
    action, target_type, target_id, actor_id, actor_label, db_role, detail
  ) VALUES (
    btrim(p_action),
    btrim(p_target_type),
    NULLIF(btrim(COALESCE(p_target_id, '')), ''),
    p_actor_id,
    COALESCE(NULLIF(btrim(COALESCE(p_actor_label, '')), ''), COALESCE(p_actor_id::text, current_user)),
    current_user,
    COALESCE(p_detail, '{}'::jsonb)
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$fn$;
REVOKE ALL ON FUNCTION public.fn_record_operator_security_audit(text, text, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_record_operator_security_audit(text, text, text, uuid, text, jsonb) TO service_role;

-- ============================================================================
-- 3. Automatic AFTER triggers for emergency freeze/thaw and admin role changes
-- ============================================================================

CREATE OR REPLACE FUNCTION smarter_private.fn_trg_audit_emergency_money_freeze()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO smarter_private.operator_security_audit_log (
      action, target_type, target_id, actor_id, actor_label, db_role, detail
    ) VALUES (
      'emergency_money_freeze_open',
      'ca_emergency_money_freeze',
      NEW.id::text,
      NEW.opened_by,
      COALESCE(NULLIF(btrim(COALESCE(NEW.opened_by_label, '')), ''), current_user),
      current_user,
      jsonb_build_object(
        'reason', NEW.reason,
        'opened_at', NEW.opened_at
      )
    );
  ELSIF TG_OP = 'UPDATE' AND OLD.cleared_at IS NULL AND NEW.cleared_at IS NOT NULL THEN
    INSERT INTO smarter_private.operator_security_audit_log (
      action, target_type, target_id, actor_id, actor_label, db_role, detail
    ) VALUES (
      'emergency_money_freeze_clear',
      'ca_emergency_money_freeze',
      NEW.id::text,
      NEW.cleared_by,
      COALESCE(NULLIF(btrim(COALESCE(NEW.cleared_by_label, '')), ''), current_user),
      current_user,
      jsonb_build_object(
        'clear_reason', NEW.clear_reason,
        'cleared_at', NEW.cleared_at,
        'opened_at', NEW.opened_at
      )
    );
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_trg_audit_emergency_money_freeze() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.fn_trg_audit_role_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $fn$
BEGIN
  INSERT INTO smarter_private.operator_security_audit_log (
    action, target_type, target_id, actor_id, actor_label, db_role, detail
  ) VALUES (
    'club_member_role_change',
    'role_changes',
    NEW.member_id::text,
    NEW.changed_by,
    COALESCE(NEW.changed_by::text, current_user),
    current_user,
    jsonb_build_object(
      'role_change_id', NEW.id,
      'old_role', NEW.old_role,
      'new_role', NEW.new_role,
      'reason', NEW.reason
    )
  );
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_trg_audit_role_changes() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.fn_trg_audit_profile_admin_role_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $fn$
DECLARE
  v_actor uuid;
BEGIN
  IF OLD.role IS NOT DISTINCT FROM NEW.role
     AND OLD.is_admin IS NOT DISTINCT FROM NEW.is_admin THEN
    RETURN NEW;
  END IF;

  v_actor := NULLIF(
    COALESCE(
      NULLIF(current_setting('request.jwt.claim.sub', true), ''),
      NULLIF(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')
    ),
    ''
  )::uuid;

  INSERT INTO smarter_private.operator_security_audit_log (
    action, target_type, target_id, actor_id, actor_label, db_role, detail
  ) VALUES (
    'profile_admin_role_change',
    'profiles',
    NEW.id::text,
    v_actor,
    COALESCE(v_actor::text, current_user),
    current_user,
    jsonb_build_object(
      'old_role', OLD.role,
      'new_role', NEW.role,
      'old_is_admin', OLD.is_admin,
      'new_is_admin', NEW.is_admin
    )
  );
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_trg_audit_profile_admin_role_change() FROM PUBLIC, anon, authenticated;

DO $wire_triggers$
BEGIN
  IF to_regclass('public.ca_emergency_money_freeze') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS zz_operator_audit_emergency_money_freeze ON public.ca_emergency_money_freeze;
    CREATE TRIGGER zz_operator_audit_emergency_money_freeze
      AFTER INSERT OR UPDATE ON public.ca_emergency_money_freeze
      FOR EACH ROW
      EXECUTE FUNCTION smarter_private.fn_trg_audit_emergency_money_freeze();
  END IF;

  IF to_regclass('public.role_changes') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS zz_operator_audit_role_changes ON public.role_changes;
    CREATE TRIGGER zz_operator_audit_role_changes
      AFTER INSERT ON public.role_changes
      FOR EACH ROW
      EXECUTE FUNCTION smarter_private.fn_trg_audit_role_changes();
  END IF;

  IF to_regclass('public.profiles') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS zz_operator_audit_profile_admin_role ON public.profiles;
    CREATE TRIGGER zz_operator_audit_profile_admin_role
      AFTER UPDATE OF role, is_admin ON public.profiles
      FOR EACH ROW
      EXECUTE FUNCTION smarter_private.fn_trg_audit_profile_admin_role_change();
  END IF;
END
$wire_triggers$;

-- ============================================================================
-- 4. Pre-commit execution probe (always unwound)
-- ============================================================================

-- @probe-for: public.fn_record_operator_security_audit
DO $probe$
DECLARE
  v_probe_id bigint;
BEGIN
  v_probe_id := public.fn_record_operator_security_audit(
    'migration_probe',
    'operator_security_audit_log',
    'probe',
    NULL,
    'migration_probe',
    '{"probe":true}'::jsonb
  );
  IF v_probe_id IS NULL OR v_probe_id <= 0 THEN
    RAISE EXCEPTION 'fn_record_operator_security_audit probe returned invalid id' USING ERRCODE = 'P0002';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
