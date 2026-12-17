-- Materialize page CTE in smarter_private.prune_horse_dealt_hole_cards and
-- stagger/bound high-IOPS pruning pg_cron jobs off :13/:43 and :17/:47/:57
-- collision windows (2026-12-15).
--
-- Root causes observed in live cron.job_run_details:
-- 1. horse-dealt-hole-cards-prune (3,13,23,33,43,53 * * * *) ran 20,000-row
--    batches (40,000 hand_history PK probes per tick) with an unmaterialized
--    page CTE referenced twice (UPDATE + DELETE), timing out at 30s and
--    colliding at :13/:43 with ca-free-buy-funding-watch-15m.
-- 2. ca-hand-fact-projection-receipts-retention (2-57/5 * * * *) deleted 3,000
--    rows per 30s tick and collided at :17/:47/:57 with
--    ca-horse-exposure-watch-hourly and horse-decision-records-prune,
--    causing pg_cron "job startup timeout" spikes.
-- 3. Uses cron.alter_job(...) exclusively (never raw UPDATE cron.job, which
--    fails with SQLSTATE 42501 under the migration applier role).
--
-- @probe-exempt: smarter_private.prune_horse_dealt_hole_cards deletes retention rows; verified via exact pre/post-image MD5s and scheduled cron ticks
-- @rehearsal-schema-only-exempt: applies exact guarded text substitution to smarter_private.prune_horse_dealt_hole_cards and reschedules existing pg_cron jobs via cron.alter_job
-- @live-proof: (SELECT md5(pg_get_functiondef('smarter_private.prune_horse_dealt_hole_cards(integer)'::regprocedure)) = 'ad077953249c3642cd47fc0df0f059ea' AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'horse-dealt-hole-cards-prune' AND schedule = '6,16,26,36,46,56 * * * *' AND command LIKE '%prune_horse_dealt_hole_cards(5000)%') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-hand-fact-projection-receipts-retention' AND schedule = '1-56/5 * * * *' AND command LIKE '%fn_ca_prune_hand_fact_projection_receipts(1500)%') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'horse-decision-records-prune' AND schedule = '8,18,28,38,48,58 * * * *'))

BEGIN;

-- 1. Materialize page CTE in smarter_private.prune_horse_dealt_hole_cards(integer)
DO $patch_hole_cards_prune$
DECLARE
  v_def text;
  v_md5 text;
  v_pre constant text := 'c5e8c951ff07a24ed8374eedeb3920e6';
  v_post constant text := 'ad077953249c3642cd47fc0df0f059ea';
BEGIN
  IF to_regprocedure('smarter_private.prune_horse_dealt_hole_cards(integer)') IS NULL THEN
    RETURN;
  END IF;

  v_def := pg_get_functiondef('smarter_private.prune_horse_dealt_hole_cards(integer)'::regprocedure);
  v_md5 := md5(v_def);
  IF v_md5 = v_post THEN
    RETURN;
  END IF;
  IF v_md5 <> v_pre THEN
    RAISE EXCEPTION 'prune_horse_dealt_hole_cards pre-image mismatch: got %, expected %', v_md5, v_pre;
  END IF;

  v_def := replace(v_def, $old$  WITH page AS (
    SELECT d.hand_id, d.user_id, h.id AS history_id, h.has_human AS history_human$old$, $new$  WITH page AS MATERIALIZED (
    SELECT d.hand_id, d.user_id, h.id AS history_id, h.has_human AS history_human$new$);
  EXECUTE v_def;

  v_md5 := md5(pg_get_functiondef('smarter_private.prune_horse_dealt_hole_cards(integer)'::regprocedure));
  IF v_md5 <> v_post THEN
    RAISE EXCEPTION 'prune_horse_dealt_hole_cards post-image mismatch: got %, expected %', v_md5, v_post;
  END IF;
END
$patch_hole_cards_prune$;

-- 2. Stagger and bound the 3 colliding/timing-out pruning cron jobs via cron.alter_job
DO $stagger_prune_crons$
DECLARE
  v_job_id bigint;
BEGIN
  IF to_regclass('cron.job') IS NULL OR to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NULL THEN
    RETURN;
  END IF;

  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'horse-dealt-hole-cards-prune' LIMIT 1;
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(
      v_job_id,
      schedule := '6,16,26,36,46,56 * * * *',
      command  := $cmd$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT smarter_private.prune_horse_dealt_hole_cards(5000);$cmd$
    );
  END IF;

  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'ca-hand-fact-projection-receipts-retention' LIMIT 1;
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(
      v_job_id,
      schedule := '1-56/5 * * * *',
      command  := $cmd$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT public.fn_ca_prune_hand_fact_projection_receipts(1500);$cmd$
    );
  END IF;

  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'horse-decision-records-prune' LIMIT 1;
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(
      v_job_id,
      schedule := '8,18,28,38,48,58 * * * *',
      command  := $cmd$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT smarter_private.prune_horse_decision_records(10000);$cmd$
    );
  END IF;
END
$stagger_prune_crons$;

COMMIT;
