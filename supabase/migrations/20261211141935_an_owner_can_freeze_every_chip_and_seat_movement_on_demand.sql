-- @live-proof: smarter_private.original_inventory_proof_sources_match() IS TRUE AND smarter_private.original_inventory_basis_generation() LIKE 'original-inventory-245-v1:%' AND to_regclass('public.ca_emergency_money_freeze') IS NOT NULL AND position('fn_ca_emergency_money_freeze_active' in pg_get_functiondef('public.fn_platform_frozen()'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_emergency_money_freeze_open(text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_emergency_money_freeze_clear(text)', 'EXECUTE') AND NOT has_table_privilege('authenticated', 'public.ca_emergency_money_freeze', 'SELECT')
--
-- 20261211141935_an_owner_can_freeze_every_chip_and_seat_movement_on_demand.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- AN OWNER CAN FREEZE EVERY CHIP AND SEAT MOVEMENT ON DEMAND (2026-12-11).
-- Security programme lane X2 (incident plan), docs/security/INCIDENT-RUNBOOK.md
-- step A.
--
-- WHAT WAS MISSING. The platform already has the strongest freeze it could
-- want: fn_platform_frozen() is read by the zz_freeze_guard BEFORE triggers
-- on every money and seat table (fn_refuse_while_frozen), by the entry doors
-- (fn_refuse_new_entries_while_frozen) and by hand submission
-- (HAND_SUBMISSION_PLATFORM_FROZEN, which the engine treats as a wait: the
-- retained hand resumes at the thaw, server/src/services/supabase/handHistory.ts).
-- But it is true ONLY inside a scheduled maintenance break
-- (engine_maintenance_break, at most fifteen minutes) or a certified release
-- boundary. During a security incident (a leaked service key, a money
-- exploit in progress) nobody could turn it on: the only on-demand freezes
-- were per-scope payout freezes (fn_ca_open_payout_freeze) that leave chips,
-- seats and transfers moving.
--
-- WHAT THIS CHANGES.
--   1. public.ca_emergency_money_freeze: one row per freeze, at most one open
--      (partial unique index). RLS on, no policy, no browser grant.
--   2. public.fn_ca_emergency_money_freeze_active(): true while a row is open.
--      SECURITY DEFINER so every caller of fn_platform_frozen (anon,
--      authenticated, service_role, inside triggers) can ask without being
--      able to read the table. STABLE, one index probe.
--   3. public.fn_platform_frozen(): production's body (read from the catalog
--      2026-12-11, unchanged) plus OR fn_ca_emergency_money_freeze_active(),
--      and the original-inventory proof list's pin on it moves to the new md5
--      in the same block (see there).
--      So the open freeze reaches every guard that already reads it, with no
--      second list of tables to keep in step.
--   4. public.fn_ca_emergency_money_freeze_open(p_reason) and
--      public.fn_ca_emergency_money_freeze_clear(p_reason): OWNER ONLY. A
--      signed-in caller must be a profiles.role = 'god' account; a caller with
--      no JWT must be a trusted database actor (service_role request, or a
--      postgres-family session: the SQL editor, psql, the MCP). Reason of at
--      least ten characters. Idempotent: opening an open freeze returns it,
--      clearing when none is open says so. Each raises a critical
--      financial_alerts row through fn_raise_server_financial_alert.
--      EXECUTE: authenticated and service_role only (the god check is inside).
--
-- WHAT IT DOES NOT DO. It does not touch engine_maintenance_break, the thaw
-- or any deadline: an emergency freeze burns no clock it does not have to,
-- and fn_thaw_platform has nothing of it to undo. It never blocks horses
-- differently from humans: the guard is per table, not per player (10.5).
-- The app.freeze_bypass that maintenance code sets still passes, as it does
-- for the scheduled freeze; INCIDENT-RUNBOOK.md says so.
--
-- WHY NOT THE WINDOW: no hot table is locked. CREATE TABLE of a new table,
-- CREATE OR REPLACE FUNCTION and GRANT take no lock on clubs, tables or
-- hand_history. fn_platform_frozen keeps its signature, language,
-- volatility and search_path, so every trigger that calls it keeps working
-- across the replace. One transaction, one schema-cache reload.
-- Nothing here writes a row that outlives its probe. periodic-work: none added.

-- @replaces-md5: public.fn_platform_frozen()=ec683805e052fceeae74789e82dce4cc

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.ca_emergency_money_freeze (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  opened_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  opened_by   uuid,
  opened_by_label text    NOT NULL,
  reason      text        NOT NULL CHECK (length(btrim(reason)) >= 10),
  cleared_at  timestamptz,
  cleared_by  uuid,
  cleared_by_label text,
  clear_reason text,
  CHECK ((cleared_at IS NULL) = (cleared_by_label IS NULL)),
  CHECK (cleared_at IS NULL OR cleared_at >= opened_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS ca_emergency_money_freeze_one_open
  ON public.ca_emergency_money_freeze ((true)) WHERE cleared_at IS NULL;
ALTER TABLE public.ca_emergency_money_freeze ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_emergency_money_freeze FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_emergency_money_freeze TO service_role;
COMMENT ON TABLE public.ca_emergency_money_freeze IS
  'Owner emergency freeze of every chip and seat movement (docs/security/INCIDENT-RUNBOOK.md step A). An open row makes fn_platform_frozen() true. Written only by fn_ca_emergency_money_freeze_open / _clear.';

CREATE OR REPLACE FUNCTION public.fn_ca_emergency_money_freeze_active()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.ca_emergency_money_freeze f WHERE f.cleared_at IS NULL);
$function$;
-- Every default grant is removed first (PUBLIC and anon by name), then the
-- three callers of fn_platform_frozen() are granted on purpose: anon reaches
-- the freeze guards too, and the answer is one boolean
-- (scripts/ci/definer-exposure-baseline.json, docs/security/anon-executable-definers.json).
REVOKE ALL ON FUNCTION public.fn_ca_emergency_money_freeze_active() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_emergency_money_freeze_active() TO anon, authenticated, service_role;

-- fn_platform_frozen() is replaced AND ITS PIN MOVES WITH IT, in one block.
-- smarter_private.original_inventory_proof_sources_match() pins this
-- function's definition md5 (one signature/md5 pair in its source list); a
-- changed body with the old pin left behind would turn it false and the
-- original-inventory generation NULL (refused by the applier's stale-pin
-- guard). Same pattern as 20261124191500: the old md5 must appear exactly once
-- in that list, it is replaced by the new md5, owner, ACL, security and config
-- of the list function stay the same, the list answers TRUE again, the
-- generation keeps its original-inventory-245-v1 shape (its value rotates
-- because it hashes the list function's own body), and no installed function
-- still names either old md5. Nothing pins the list function itself, and the
-- list is the only function that pins fn_platform_frozen (read 2026-12-11).
DO $pin$
DECLARE
  c_pf  constant regprocedure := 'public.fn_platform_frozen()'::regprocedure;
  c_psm constant regprocedure := to_regprocedure('smarter_private.original_inventory_proof_sources_match()');
  v_new_def constant text := $def$
CREATE OR REPLACE FUNCTION public.fn_platform_frozen()
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
           SELECT 1
             FROM public.engine_maintenance_break b
            WHERE b.enforce_freeze
              AND b.announced_at < clock_timestamp() + INTERVAL '30 seconds'
              AND (
                (
                  b.phase = 'last_hand'
                  AND b.break_started_at IS NULL
                  AND b.break_ends_at IS NULL
                  AND b.announced_at + INTERVAL '2 minutes' <= clock_timestamp()
                )
                OR (
                  b.phase = 'counting_down'
                  AND b.break_started_at IS NOT NULL
                  AND b.break_ends_at IS NOT NULL
                  AND b.break_started_at >= b.announced_at
                  AND b.break_ends_at > b.break_started_at
                  AND b.break_ends_at < b.announced_at + INTERVAL '15 minutes'
                )
              )
         )
         OR COALESCE(
           public.fn_active_maintenance_release_boundary() > clock_timestamp(),
           false
         )
         OR public.fn_ca_emergency_money_freeze_active();
$function$;
$def$;
  v_old_pf text := md5(pg_get_functiondef(c_pf));
  v_new_pf text;
  v_psm text;
  v_old_psm text;
  v_psm_new text;
  m jsonb;
  m2 jsonb;
  v_stale text;
BEGIN
  IF position('fn_ca_emergency_money_freeze_active' IN pg_get_functiondef(c_pf)) > 0 THEN
    RAISE NOTICE 'fn_platform_frozen already reads the emergency freeze';
    RETURN;
  END IF;
  IF c_psm IS NOT NULL THEN
    IF smarter_private.original_inventory_proof_sources_match() IS NOT TRUE THEN
      RAISE EXCEPTION 'EMERGENCY_FREEZE_SOURCES_MISMATCH_BEFORE' USING ERRCODE = '55000';
    END IF;
    v_psm := pg_get_functiondef(c_psm);
    v_old_psm := md5(v_psm);
    IF (length(v_psm) - length(replace(v_psm, v_old_pf, ''))) / 32 <> 1 THEN
      RAISE EXCEPTION 'EMERGENCY_FREEZE_PIN_NOT_UNIQUE: % is not pinned exactly once', v_old_pf USING ERRCODE = '55000';
    END IF;
  END IF;

  EXECUTE v_new_def;
  v_new_pf := md5(pg_get_functiondef(c_pf));
  IF position('OR public.fn_ca_emergency_money_freeze_active()' IN pg_get_functiondef(c_pf)) = 0 THEN
    RAISE EXCEPTION 'EMERGENCY_FREEZE_DID_NOT_LAND' USING ERRCODE = '55000';
  END IF;

  IF c_psm IS NOT NULL THEN
    SELECT jsonb_build_object('o', proowner, 'a', proacl, 's', prosecdef, 'c', proconfig, 'v', provolatile)
      INTO m FROM pg_catalog.pg_proc WHERE oid = c_psm;
    v_psm_new := replace(v_psm, v_old_pf, v_new_pf);
    EXECUTE v_psm_new;
    SELECT jsonb_build_object('o', proowner, 'a', proacl, 's', prosecdef, 'c', proconfig, 'v', provolatile)
      INTO m2 FROM pg_catalog.pg_proc WHERE oid = c_psm;
    IF m2 IS DISTINCT FROM m OR pg_get_functiondef(c_psm) <> v_psm_new THEN
      RAISE EXCEPTION 'EMERGENCY_FREEZE_PIN_POSTIMAGE %', md5(pg_get_functiondef(c_psm)) USING ERRCODE = '55000';
    END IF;
    IF smarter_private.original_inventory_proof_sources_match() IS NOT TRUE THEN
      RAISE EXCEPTION 'EMERGENCY_FREEZE_SOURCES_STILL_DIFFER' USING ERRCODE = '55000';
    END IF;
    IF to_regprocedure('smarter_private.original_inventory_basis_generation()') IS NOT NULL
       AND smarter_private.original_inventory_basis_generation() NOT LIKE 'original-inventory-245-v1:%' THEN
      RAISE EXCEPTION 'EMERGENCY_FREEZE_GENERATION_SHAPE %', smarter_private.original_inventory_basis_generation() USING ERRCODE = '55000';
    END IF;
  END IF;
  SELECT string_agg(DISTINCT x.md5 || ' is still pinned by ' || q.oid::regprocedure::text, '; ')
    INTO v_stale
    FROM (VALUES (v_old_pf), (COALESCE(v_old_psm, v_old_pf))) x(md5)
    JOIN pg_catalog.pg_proc q ON strpos(q.prosrc, x.md5) > 0;
  IF v_stale IS NOT NULL THEN
    RAISE EXCEPTION 'EMERGENCY_FREEZE_STALE_PIN: %', v_stale USING ERRCODE = '55000';
  END IF;
END
$pin$;

-- Who may open or clear: an owner account, or a trusted database actor.
CREATE OR REPLACE FUNCTION public.fn_ca_emergency_money_freeze_caller()
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid  uuid := auth.uid();
  v_role text := NULLIF(btrim(COALESCE(auth.role(), '')), '');
BEGIN
  IF v_uid IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_uid AND p.role = 'god') THEN
      RETURN 'owner:' || v_uid::text;
    END IF;
    RETURN NULL;
  END IF;
  IF v_role = 'service_role' THEN
    RETURN 'service_role';
  END IF;
  IF v_role IS NULL AND (session_user IN ('postgres', 'supabase_admin')
       OR pg_catalog.pg_has_role(session_user, 'postgres', 'MEMBER')) THEN
    RETURN 'database:' || session_user::text;
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_emergency_money_freeze_caller() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_emergency_money_freeze_caller() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_emergency_money_freeze_open(p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor text := public.fn_ca_emergency_money_freeze_caller();
  v_row   public.ca_emergency_money_freeze%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_owner');
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'reason_too_short');
  END IF;
  -- Serialise opens: two owners pressing at once get one freeze.
  PERFORM pg_catalog.pg_advisory_xact_lock(hashtext('ca_emergency_money_freeze'));
  SELECT * INTO v_row FROM public.ca_emergency_money_freeze WHERE cleared_at IS NULL;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'already_open', true, 'freeze_id', v_row.id,
      'opened_at', v_row.opened_at, 'opened_by_label', v_row.opened_by_label, 'reason', v_row.reason);
  END IF;
  INSERT INTO public.ca_emergency_money_freeze (opened_by, opened_by_label, reason)
  VALUES (auth.uid(), v_actor, btrim(p_reason))
  RETURNING * INTO v_row;
  PERFORM public.fn_raise_server_financial_alert(
    'critical', 'ca_emergency_money_freeze',
    format('EMERGENCY FREEZE OPENED by %s: every chip and seat movement is refused until it is cleared. Reason: %s',
           v_actor, btrim(p_reason)),
    jsonb_build_object('freeze_id', v_row.id, 'opened_by', v_row.opened_by, 'opened_by_label', v_actor,
                       'opened_at', v_row.opened_at),
    'emergency-freeze:' || v_row.id::text);
  RETURN jsonb_build_object('ok', true, 'already_open', false, 'freeze_id', v_row.id,
    'opened_at', v_row.opened_at, 'opened_by_label', v_actor, 'reason', v_row.reason);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_emergency_money_freeze_clear(p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor text := public.fn_ca_emergency_money_freeze_caller();
  v_row   public.ca_emergency_money_freeze%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_owner');
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'reason_too_short');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(hashtext('ca_emergency_money_freeze'));
  UPDATE public.ca_emergency_money_freeze
     SET cleared_at = clock_timestamp(), cleared_by = auth.uid(), cleared_by_label = v_actor,
         clear_reason = btrim(p_reason)
   WHERE cleared_at IS NULL
   RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_open');
  END IF;
  PERFORM public.fn_raise_server_financial_alert(
    'critical', 'ca_emergency_money_freeze',
    format('EMERGENCY FREEZE CLEARED by %s after %s (opened by %s: %s). Reason: %s',
           v_actor, (v_row.cleared_at - v_row.opened_at)::text, v_row.opened_by_label, v_row.reason,
           btrim(p_reason)),
    jsonb_build_object('freeze_id', v_row.id, 'cleared_by', v_row.cleared_by, 'cleared_by_label', v_actor,
                       'opened_at', v_row.opened_at, 'cleared_at', v_row.cleared_at),
    'emergency-freeze-cleared:' || v_row.id::text);
  RETURN jsonb_build_object('ok', true, 'freeze_id', v_row.id, 'opened_at', v_row.opened_at,
    'cleared_at', v_row.cleared_at, 'cleared_by_label', v_actor);
END;
$function$;

-- Function probes (scripts/ci/templates/function-probe.sql): each body runs
-- once inside a subtransaction that is always undone. As the installing
-- database session the caller is trusted, so open really opens (and raises its
-- alert) and clear really clears, then the sentinel unwinds both. Any other
-- error rolls the whole migration back.
-- @probe-for: public.fn_ca_emergency_money_freeze_caller
DO $probe$
BEGIN
  PERFORM public.fn_ca_emergency_money_freeze_caller();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_emergency_money_freeze_open
-- @probe-for: public.fn_ca_emergency_money_freeze_clear
DO $probe$
DECLARE v jsonb;
BEGIN
  IF public.fn_ca_emergency_money_freeze_caller() IS NOT NULL THEN
    v := public.fn_ca_emergency_money_freeze_open('install probe, undone at once');
    IF (v ->> 'ok')::boolean IS NOT TRUE OR NOT public.fn_platform_frozen() THEN
      RAISE EXCEPTION 'emergency freeze probe: open did not freeze (%)', v USING ERRCODE = 'P0001';
    END IF;
    v := public.fn_ca_emergency_money_freeze_clear('install probe, undone at once');
    IF (v ->> 'ok')::boolean IS NOT TRUE OR public.fn_ca_emergency_money_freeze_active() THEN
      RAISE EXCEPTION 'emergency freeze probe: clear did not thaw (%)', v USING ERRCODE = 'P0001';
    END IF;
  ELSE
    -- An installer without a trusted identity still executes both bodies.
    PERFORM public.fn_ca_emergency_money_freeze_open('install probe, undone at once');
    PERFORM public.fn_ca_emergency_money_freeze_clear('install probe, undone at once');
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_ca_emergency_money_freeze_open(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_ca_emergency_money_freeze_clear(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_emergency_money_freeze_open(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_emergency_money_freeze_clear(text) TO authenticated, service_role;

COMMIT;
