-- 20261224221038_the_thaw_credits_promo_expiries_in_batches_that_finish_on_ti.sql
-- @live-proof: (SELECT position('WHEN v_step = ''promo_expires_at'' THEN 2000' IN prosrc) > 0 AND position('ANY (ARRAY(SELECT d.target_id FROM due d))' IN prosrc) > 0 FROM pg_proc WHERE oid = 'public.fn_credit_maintenance_thaw_targets(timestamptz,numeric)'::regprocedure)
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A FIVE-MINUTE BREAK STOPS TURNING INTO TEN (2026-12-24).
--
-- The break of 2026-12-24 22:00Z held every table for 632 seconds, and four
-- breaks since 2026-12-15 ran 487 to 632 seconds instead of 300. Nothing was
-- broken: the thaw ran out of time by a few seconds and was then charged five
-- extra minutes.
--
-- Before it may release, the thaw moves every running deadline forward by the
-- length of the freeze. Since 20261116163448 that includes the expiry of each
-- open promo grant, credited 200 at a time, one batch per call, with a round
-- trip and a pause between calls: about one second a batch. Credit may start 90
-- seconds before the advertised end. 8,700 open grants (December 19) finished
-- at 04:16 of the break; 16,252 (December 24 19:00Z) at 04:55. The release
-- needs 8 seconds in hand, so a thaw that is not finished by 04:52 cannot
-- release on time. It then reserves 4 seconds for each of the 83 batches it
-- would need to credit the later endpoint: 336 seconds. On December 24 at
-- 22:00Z it planned that at about 04:56, finished the credit at 06:05, and held
-- the platform to 10:32.
--
-- The number of open grants grows every day, so without this every break ends
-- up on the slow path.
--
-- THE CHANGE, in the promo step only:
--   1. it credits up to 2,000 grants a call instead of 200 (16,519 grants: 9
--      calls instead of 83);
--   2. it marks its receipts by their exact keys. The receipts of a new break
--      are too fresh for table statistics, and joining them to the batch let
--      the planner compare every receipt with every grant of the batch: with
--      50,000 grants and no statistics one call took about 10 seconds on a
--      test database, past the 8 seconds a call is allowed.
-- Every other family is unchanged, and so are the 4-second budget, the
-- per-grant receipts, the exact amount credited, the refusal when a target
-- changed, and fn_thaw_platform, whose body the engine release proof pins.
--
-- ALSO: one data row files the new Prometheus alert PlatformFreezeRanLong with
-- the other release alerts, so a long break is recorded and not unclassified.
--
-- NOT CHANGED: fn_thaw_platform still estimates 200 a batch, so a thaw that
-- starts too late to finish still waits longer than it needs. That errs on the
-- closed side.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

-- Never swap the worker under a break that is using it.
DO $quiescent$
BEGIN
  PERFORM pg_advisory_xact_lock(530090, 1);
  IF EXISTS (SELECT 1 FROM public.engine_maintenance_break)
     OR EXISTS (SELECT 1 FROM public.engine_maintenance_thaws
                 WHERE contract_version = 3
                   AND (NOT COALESCE((shifted->>'complete')::boolean, false)
                        OR release_target_at > clock_timestamp())) THEN
    RAISE EXCEPTION 'PROMO_BATCH_REQUIRES_QUIESCENT_CUTOVER' USING ERRCODE = '55000';
  END IF;
END
$quiescent$;

DO $patch$
DECLARE
  c_sig CONSTANT regprocedure :=
    'public.fn_credit_maintenance_thaw_targets(timestamptz,numeric)'::regprocedure;
  c_old CONSTANT text :=
    $old$v_batch := CASE WHEN v_step = 'level_started_at' THEN 40 ELSE 200 END;$old$;
  c_new CONSTANT text :=
    $new$v_batch := CASE WHEN v_step = 'level_started_at' THEN 40
                    WHEN v_step = 'promo_expires_at' THEN 2000 ELSE 200 END;$new$;
  c_mark_old CONSTANT text := $old$        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id$old$;
  c_mark_new CONSTANT text := $new$        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id = ANY (ARRAY(SELECT d.target_id FROM due d)) RETURNING x.target_id$new$;
  v_def text;
  v_step text;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = c_sig)
       IS DISTINCT FROM 'e585f630610549980b41a89ef33ae765' THEN
    RAISE EXCEPTION 'PROMO_BATCH_PREIMAGE_DRIFT' USING ERRCODE = '55000';
  END IF;
  v_def := pg_get_functiondef(c_sig);
  IF length(v_def) - length(replace(v_def, c_old, '')) <> length(c_old) THEN
    RAISE EXCEPTION 'PROMO_BATCH_ANCHOR_DRIFT' USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, c_old, c_new);
  -- The promo step's own text, from its branch to the next one.
  v_step := substring(v_def FROM $re$ELSIF v_step = 'promo_expires_at' THEN.*?ELSIF v_step = 'lightning_drain_deadline_at' THEN$re$);
  IF v_step IS NULL
     OR length(v_def) - length(replace(v_def, v_step, '')) <> length(v_step)
     OR length(v_step) - length(replace(v_step, c_mark_old, '')) <> length(c_mark_old) THEN
    RAISE EXCEPTION 'PROMO_BATCH_MARK_ANCHOR_DRIFT' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, v_step, replace(v_step, c_mark_old, c_mark_new));
  IF (SELECT position(c_new IN prosrc) = 0 OR position(c_mark_new IN prosrc) = 0 OR NOT prosecdef
        FROM pg_proc WHERE oid = c_sig)
     OR has_function_privilege('anon', c_sig, 'EXECUTE')
     OR has_function_privilege('authenticated', c_sig, 'EXECUTE') THEN
    RAISE EXCEPTION 'PROMO_BATCH_POSTIMAGE_DRIFT' USING ERRCODE = '55000';
  END IF;
END
$patch$;

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'PlatformFreezeRanLong', '%', 'release', 'warning', false, true,
       'rule file: one maintenance break held past its end (20261224221038)'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE alertname_pattern = 'PlatformFreezeRanLong');

COMMIT;
