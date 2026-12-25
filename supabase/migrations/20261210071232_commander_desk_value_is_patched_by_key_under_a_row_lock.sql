-- @live-proof: EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'fn_commander_desk_patch' AND p.prosecdef AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
--
-- 20261210071232_commander_desk_value_is_patched_by_key_under_a_row_lock.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- THE COMMANDER DESK VALUE IS PATCHED BY KEY, UNDER A ROW LOCK (2026-12-10).
-- Continuation of the 2026-12-08 security review, Commander lane CMD-C.
-- commander_venue_settings read from production's catalog on 2026-12-10 (no
-- user rows): 7 rows, primary key venue_id (bigint), desk_customization jsonb
-- default '{}', updated_at timestamptz default now(), no trigger, readable by
-- room staff, written by the service role only.
--
-- WHAT WAS WRONG:
--   About eighteen Commander routes keep their state inside ONE jsonb value,
--   commander_venue_settings.desk_customization: the vault, chip fills, player
--   markers, drop reconciliations, jackpot pools, display takeovers, the
--   device credential version (tc_config.device_credential_version) and more.
--   Each route reads the whole value, changes its own key and writes the whole
--   value back. Two saves at the same moment both start from the same copy, so
--   the second write erases the first with no error: a marker that was issued
--   or a fill that was signed can vanish, and a device credential version that
--   was raised can be lowered again by an unrelated save.
--
-- WHAT THIS CHANGES:
--   fn_commander_desk_patch(venue, path, value, expected_updated_at,
--   updated_by) locks the room's row, sets (or, for a NULL value, removes) ONE
--   top-level or second-level key of the value and stamps a new updated_at,
--   in one transaction. Every other key is whatever was committed last, so two
--   routes that change different keys can no longer erase each other. When
--   expected_updated_at is given, the patch is applied only to the version the
--   caller read; that is for a route whose new value was computed from the old
--   one (a counter, a list it appended to). A room with no settings row gets
--   one. It returns a verdict carrying the new updated_at.
--   SECURITY DEFINER, executable by service_role only: Commander's routes call
--   it with the service role after their own staff and venue checks.
--
-- CALLERS TRACED (Commander main and wip/security-cmd-integration-2026-12-10):
-- 39 files name desk_customization; the writers are API routes using the
-- service role (cashier, dealer, devices, displays, memberships,
-- notifications, open-day, player, responsible-gaming, settings, tables, tax,
-- waitlist) and src/lib/commander/deskCustomizationWrite.js,
-- deviceCredential.js and webPushSender.js. No Club Arena, World Hub or worker
-- code writes the column. Nothing changes for any of them until a route calls
-- the function.
--
-- WHY NOT THE WINDOW: one new function. commander_venue_settings is not a
-- table play holds, and no table is altered.
-- Nothing here writes a row that outlives its probe. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.fn_commander_desk_patch(
  p_venue_id bigint,
  p_path text[],
  p_value jsonb,
  p_expected_updated_at timestamptz DEFAULT NULL,
  p_updated_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_depth integer := COALESCE(array_length(p_path, 1), 0);
  v_found boolean;
  v_desk jsonb;
  v_was timestamptz;
  v_parent jsonb;
  v_stamp timestamptz;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_commander_desk_patch is called by the server only' USING ERRCODE = '42501';
  END IF;
  IF p_venue_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'venue_required');
  END IF;
  IF v_depth NOT BETWEEN 1 AND 2 OR array_ndims(p_path) <> 1
     OR EXISTS (SELECT 1 FROM unnest(p_path) k WHERE k IS NULL OR k = '') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'path_must_name_one_or_two_keys');
  END IF;

  -- A room with no settings row gets one, so the lock below always has a row.
  INSERT INTO public.commander_venue_settings (venue_id, desk_customization, updated_at)
  VALUES (p_venue_id, '{}'::jsonb, NULL)
  ON CONFLICT (venue_id) DO NOTHING;
  v_found := NOT FOUND;

  SELECT desk_customization, updated_at INTO v_desk, v_was
    FROM public.commander_venue_settings WHERE venue_id = p_venue_id FOR UPDATE;

  IF p_expected_updated_at IS NOT NULL
     AND (NOT v_found OR v_was IS DISTINCT FROM p_expected_updated_at) THEN
    IF NOT v_found THEN
      -- The row this call created is not the version the caller read.
      DELETE FROM public.commander_venue_settings WHERE venue_id = p_venue_id AND updated_at IS NULL;
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason', 'desk_changed', 'updated_at', v_was);
  END IF;

  IF v_desk IS NULL OR jsonb_typeof(v_desk) <> 'object' THEN
    v_desk := '{}'::jsonb;
  END IF;

  IF v_depth = 1 THEN
    v_desk := CASE WHEN p_value IS NULL THEN v_desk - p_path[1]
                   ELSE v_desk || jsonb_build_object(p_path[1], p_value) END;
  ELSE
    v_parent := v_desk -> p_path[1];
    IF v_parent IS NULL OR jsonb_typeof(v_parent) <> 'object' THEN
      v_parent := '{}'::jsonb;
    END IF;
    v_parent := CASE WHEN p_value IS NULL THEN v_parent - p_path[2]
                     ELSE v_parent || jsonb_build_object(p_path[2], p_value) END;
    v_desk := v_desk || jsonb_build_object(p_path[1], v_parent);
  END IF;

  -- updated_at is the version every writer of this value stamps, so it moves
  -- on every patch. Millisecond precision: Commander reads and compares it as
  -- a JavaScript date.
  v_stamp := date_trunc('milliseconds', clock_timestamp());
  IF v_was IS NOT NULL AND v_stamp <= v_was THEN
    v_stamp := date_trunc('milliseconds', v_was) + interval '1 millisecond';
  END IF;

  UPDATE public.commander_venue_settings
     SET desk_customization = v_desk,
         updated_at = v_stamp,
         updated_by = COALESCE(p_updated_by, updated_by)
   WHERE venue_id = p_venue_id;

  RETURN jsonb_build_object('ok', true, 'updated_at', v_stamp, 'created', NOT v_found);
END;
$function$;

COMMENT ON FUNCTION public.fn_commander_desk_patch(bigint, text[], jsonb, timestamptz, uuid) IS
  'Sets (NULL value: removes) one top-level or second-level key of commander_venue_settings.desk_customization under the row lock and stamps a new updated_at, in one transaction. With expected_updated_at it applies only to the version the caller read and otherwise answers {ok:false, reason:desk_changed}. Returns {ok, updated_at}. Server only.';

REVOKE ALL ON FUNCTION public.fn_commander_desk_patch(bigint, text[], jsonb, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_desk_patch(bigint, text[], jsonb, timestamptz, uuid) TO service_role;

-- Probes (scripts/ci/templates/function-probe.sql): each body runs once before
-- COMMIT inside a subtransaction that is always undone, with arguments that
-- reach the changed code; anything but the expected answer rolls the whole
-- migration back.

-- @probe-for: public.fn_commander_desk_patch
DO $probe$
DECLARE v jsonb;
BEGIN
  -- A room id no room uses: the patch creates its row, locks it, sets one key
  -- and stamps it. Undone with the block.
  v := public.fn_commander_desk_patch(-20261210071232, ARRAY['probe', 'key'], '1'::jsonb);
  IF (v->>'ok') IS DISTINCT FROM 'true' OR NOT EXISTS (
       SELECT 1 FROM public.commander_venue_settings
        WHERE venue_id = -20261210071232 AND desk_customization #>> '{probe,key}' = '1') THEN
    RAISE EXCEPTION 'fn_commander_desk_patch probe answered %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
