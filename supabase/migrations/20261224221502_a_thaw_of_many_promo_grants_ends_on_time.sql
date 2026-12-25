-- 20261224221502_a_thaw_of_many_promo_grants_ends_on_time.sql
--
-- At 16:05 CST on December 24 the engine break ended 5 minutes 32 seconds late, with every table still.
--
-- A break moves every running deadline forward by its own length. This worker credits 200 rows of each kind per call,
-- and the engine leaves about a second per call. Open promo grants reached 16,519, so they alone needed 83 calls: about
-- 80 of the 90 seconds the thaw is given. It finished with 5 s to spare at 13:05 and missed at 16:05. A thaw that misses
-- books 4 s for each of those calls before it opens the tables. The count grows every day, so each later break would miss.
--
-- Promo grants now move 3,000 at a time (6 calls). Their receipts are marked as one range: `due` is the first uncredited
-- targets in id order, held by lock, so "uncredited and not after the last of them" is exactly that set. Matching them row
-- by row compared every due target with every receipt whenever the planner had no figures yet for the new break. Nothing else changes: the same exact targets, the same receipts, the
-- same credit, and every other kind keeps its batch. Crediting a grant changes only its expiry and its receipt.
-- @replaces-md5: public.fn_credit_maintenance_thaw_targets(timestamptz,numeric)=ecad972582dae04ae15076a177b87647
-- @live-proof: position('AND x.target_id<=(SELECT d.target_id FROM due d ORDER BY d.target_id DESC LIMIT 1)' in pg_get_functiondef('public.fn_credit_maintenance_thaw_targets(timestamptz,numeric)'::regprocedure)) > 0 AND position('WHEN ''promo_expires_at'' THEN 3000' in pg_get_functiondef('public.fn_credit_maintenance_thaw_targets(timestamptz,numeric)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_credit_maintenance_thaw_targets(timestamptz,numeric)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_credit_maintenance_thaw_targets(timestamptz,numeric)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_credit_maintenance_thaw_targets(timestamptz,numeric)'::regprocedure);
  v_old text := $old$v_batch := CASE WHEN v_step = 'level_started_at' THEN 40 ELSE 200 END;$old$;
  v_new text := $new$v_batch := CASE v_step WHEN 'level_started_at' THEN 40 WHEN 'promo_expires_at' THEN 3000 ELSE 200 END;$new$;
  v_join text := $j$FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id$j$;
  v_range text := $r$WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.credited_seconds<p_target_seconds
            AND x.target_id<=(SELECT d.target_id FROM due d ORDER BY d.target_id DESC LIMIT 1) RETURNING x.target_id$r$;
  v_at integer;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'THAW_CREDIT_BATCH_ANCHOR_MISSING' USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  IF position(v_join in split_part(v_def, 'UPDATE public.ca_promo_play_through_grants r', 2)) = 0 THEN
    RAISE EXCEPTION 'THAW_PROMO_RECEIPT_ANCHOR_MISSING' USING ERRCODE = '55000';
  END IF;
  -- Only the first receipt update after the grants' own update: the promo step's.
  v_at := position('UPDATE public.ca_promo_play_through_grants r' in v_def);
  EXECUTE left(v_def, v_at - 1) || overlay(substr(v_def, v_at) placing v_range
    from position(v_join in substr(v_def, v_at)) for length(v_join));
END $edit$;

REVOKE ALL ON FUNCTION public.fn_credit_maintenance_thaw_targets(timestamptz, numeric) FROM PUBLIC, anon, authenticated;

-- @probe-for: public.fn_credit_maintenance_thaw_targets
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_credit_maintenance_thaw_targets('2000-01-01 00:00:00+00'::timestamptz, 300);
  IF v_res->>'reason' IS DISTINCT FROM 'thaw_targets_not_snapshotted' THEN
    RAISE EXCEPTION 'fn_credit_maintenance_thaw_targets probe mismatch: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
