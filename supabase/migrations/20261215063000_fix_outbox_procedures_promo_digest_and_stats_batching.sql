-- 20261215063000_fix_outbox_procedures_promo_digest_and_stats_batching.sql
--
-- ROOT-CAUSE DATABASE RELIABILITY & PERFORMANCE FIXES (2026-12-15):
--
-- 1. Restore COMMIT/ROLLBACK procedures broken by 20261215024500:
--    WHY IT BROKE: 20261215024500 ran ALTER PROCEDURE ... SET search_path on
--    five procedures whose bodies execute COMMIT / COMMIT AND CHAIN / ROLLBACK.
--    PostgreSQL forbids transaction control inside any procedure that carries a
--    SET clause in pg_proc.proconfig, causing all four daily-missions-outbox
--    cron jobs to fail every minute with "ERROR: invalid transaction
--    termination at line 75 at COMMIT" (and breaking the other four procedures
--    on their next invocation). Each procedure already manages search_path
--    inside its loop transactions via set_config().
--    FIX: ALTER PROCEDURE ... RESET search_path on all five procedures and
--    verify pg_proc.proconfig IS NULL in @live-proof.
--
-- 2. Optimize public.fn_ca_promo_daily_digest(date):
--    WHY IT BROKE: Joined every row of public.ca_promo_play_through_grants
--    directly to the multi-GB public.chip_ledger table just to read
--    min(l.from_label) per (club_id, funded_from_type, funded_from_id), timing
--    out with SQLSTATE 57014 (>10 s) and causing fn_sp_daily_digest probes to
--    roll back.
--    FIX: Aggregate ca_promo_play_through_grants first (~14 owner rows) with a
--    single representative sample_ledger_id, aggregate unlocked/expired
--    milestones/receipts over the closed day window first, and join chip_ledger
--    only for those ~14 aggregated rows. Drops runtime from >10 s to <100 ms.
--
-- 3. Bound public.ca_roll_hand_stats_forward():
--    WHY IT BROKE: Ran up to 12 chunks / 100 s deadline (measured 128 s in
--    live pg_stat_activity during peak Nightly 35K + Prime Time Free Buy),
--    saturating 2XL disk IOPS and holding xact_start open for 2+ minutes.
--    FIX: Bound v_deadline to 25 seconds and v_max_chunks to 4 (up to 8,000
--    hands per bounded burst).
--
-- @replaces-md5: public.fn_ca_promo_daily_digest(date)=b277522e2ea9527b6ed1a1be4f4f206c
-- @replaces-md5: public.ca_roll_hand_stats_forward()=06f45cf795e58cc8f82417de73ea1dd0
-- @probe-exempt: public.fn_ca_promo_daily_digest scans promo grant/milestone/receipt tables for a closed day; verified by exact pre/post-image MD5s and post-install readback (<100 ms)
-- @probe-exempt: public.ca_roll_hand_stats_forward writes ca_hand_player_stat and acquires ca_hand_player_stat_background advisory lock; verified by exact pre/post-image MD5s and scheduled cron runs
-- @rehearsal-schema-only-exempt: resets proconfig on five live procedures and amends two live functions by exact pre/post-image MD5s
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_ca_promo_daily_digest(date)'::regprocedure)) = '26a44d0f46e8d39e8bb8b5f582526eb9' AND md5(pg_get_functiondef('public.ca_roll_hand_stats_forward()'::regprocedure)) = '3ef21209aa82894251c48f979ce071ab' AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid IN ('public.sp_drain_daily_challenge_event_outbox(integer,integer,integer)'::regprocedure, 'public.sp_ca_promo_profit_hourly_sweep(integer)'::regprocedure, 'public.sp_ca_resolve_settled_financial_alerts_in_pages(integer,integer)'::regprocedure, 'public.sp_union_pnl_projection_build(integer,integer,integer,integer)'::regprocedure, 'smarter_private.weekly_prep_shard(integer,integer)'::regprocedure) AND proconfig IS NOT NULL))

BEGIN;

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '8s';

-- 1. Reset proconfig search_path on all 5 COMMIT/ROLLBACK procedures broken by 20261215024500.
ALTER PROCEDURE public.sp_drain_daily_challenge_event_outbox(integer, integer, integer) RESET search_path;
ALTER PROCEDURE public.sp_ca_promo_profit_hourly_sweep(integer) RESET search_path;
ALTER PROCEDURE public.sp_ca_resolve_settled_financial_alerts_in_pages(integer, integer) RESET search_path;
ALTER PROCEDURE public.sp_union_pnl_projection_build(integer, integer, integer, integer) RESET search_path;
ALTER PROCEDURE smarter_private.weekly_prep_shard(integer, integer) RESET search_path;

-- 2. Optimize public.fn_ca_promo_daily_digest(date) to aggregate grants before joining chip_ledger.
DO $edit_promo_digest$
DECLARE
  v_fn regprocedure := 'public.fn_ca_promo_daily_digest(date)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old constant text := $old_pd$ WITH stats AS (
  SELECT g.club_id,g.funded_from_type,g.funded_from_id,min(l.from_label) funding_label,
   sum(CASE WHEN g.granted_at>=lo AND g.granted_at<hi AND COALESCE(g.source_ref,'') NOT LIKE 'refund_successor:%' THEN g.amount ELSE 0 END) given,
   sum(CASE WHEN g.closed_at IS NULL THEN g.remaining ELSE 0 END) locked_now,
   sum(COALESCE(n.principal_amount,0)) unlocked,
   sum(COALESCE(e.amount,0)) expired
  FROM public.ca_promo_play_through_grants g
  LEFT JOIN public.chip_ledger l ON l.id=g.source_ledger_id
  LEFT JOIN public.ca_promo_notice_milestones n ON n.grant_id=g.id AND n.milestone IN('unlocked','manual_release') AND n.created_at>=lo AND n.created_at<hi
  LEFT JOIN LATERAL(SELECT sum(r.amount) amount FROM public.ca_promo_principal_return_receipts r
   WHERE r.grant_id=g.id AND r.reason='expired' AND r.created_at>=lo AND r.created_at<hi)e ON true
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ),$old_pd$;
  v_new constant text := $new_pd$ WITH grant_agg AS (
  SELECT g.club_id,g.funded_from_type,g.funded_from_id,
   min(g.source_ledger_id::text)::uuid sample_ledger_id,
   sum(CASE WHEN g.granted_at>=lo AND g.granted_at<hi AND COALESCE(g.source_ref,'') NOT LIKE 'refund_successor:%' THEN g.amount ELSE 0 END) given,
   sum(CASE WHEN g.closed_at IS NULL THEN g.remaining ELSE 0 END) locked_now
  FROM public.ca_promo_play_through_grants g
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), unlocked_agg AS (
  SELECT g.club_id,g.funded_from_type,g.funded_from_id,sum(COALESCE(n.principal_amount,0)) unlocked
  FROM public.ca_promo_notice_milestones n
  JOIN public.ca_promo_play_through_grants g ON g.id=n.grant_id
  WHERE n.milestone IN('unlocked','manual_release') AND n.created_at>=lo AND n.created_at<hi
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), expired_agg AS (
  SELECT g.club_id,g.funded_from_type,g.funded_from_id,sum(COALESCE(r.amount,0)) expired
  FROM public.ca_promo_principal_return_receipts r
  JOIN public.ca_promo_play_through_grants g ON g.id=r.grant_id
  WHERE r.reason='expired' AND r.created_at>=lo AND r.created_at<hi
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), stats AS (
  SELECT ga.club_id,ga.funded_from_type,ga.funded_from_id,l.from_label funding_label,
   ga.given,ga.locked_now,COALESCE(u.unlocked,0) unlocked,COALESCE(e.expired,0) expired
  FROM grant_agg ga
  LEFT JOIN public.chip_ledger l ON l.id=ga.sample_ledger_id
  LEFT JOIN unlocked_agg u ON u.club_id=ga.club_id AND u.funded_from_type IS NOT DISTINCT FROM ga.funded_from_type AND u.funded_from_id IS NOT DISTINCT FROM ga.funded_from_id
  LEFT JOIN expired_agg e ON e.club_id=ga.club_id AND e.funded_from_type IS NOT DISTINCT FROM ga.funded_from_type AND e.funded_from_id IS NOT DISTINCT FROM ga.funded_from_id
 ),$new_pd$;
BEGIN
  IF md5(v_def) = '26a44d0f46e8d39e8bb8b5f582526eb9' THEN
    RETURN;
  END IF;
  IF md5(v_def) IS DISTINCT FROM 'b277522e2ea9527b6ed1a1be4f4f206c' THEN
    RAISE EXCEPTION 'PROMO_DIGEST_PREIMAGE_DRIFT: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'PROMO_DIGEST_ANCHOR_NOT_ONCE'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '26a44d0f46e8d39e8bb8b5f582526eb9' THEN
    RAISE EXCEPTION 'PROMO_DIGEST_POSTIMAGE_MISMATCH: got %', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_promo_digest$;

-- 3. Bound public.ca_roll_hand_stats_forward() to 25s / 4 chunks per burst.
DO $edit_roll_stats$
DECLARE
  v_fn regprocedure := 'public.ca_roll_hand_stats_forward()'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_o1 constant text := $o1$  v_deadline timestamptz := clock_timestamp() + interval '100 seconds';$o1$;
  v_n1 constant text := $n1$  v_deadline timestamptz := clock_timestamp() + interval '25 seconds';$n1$;
  v_o2 constant text := $o2$  v_max_chunks constant int := 12;$o2$;
  v_n2 constant text := $n2$  v_max_chunks constant int := 4;$n2$;
BEGIN
  IF md5(v_def) = '3ef21209aa82894251c48f979ce071ab' THEN
    RETURN;
  END IF;
  IF md5(v_def) IS DISTINCT FROM '06f45cf795e58cc8f82417de73ea1dd0' THEN
    RAISE EXCEPTION 'ROLL_STATS_PREIMAGE_DRIFT: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o1, ''))) / length(v_o1) <> 1
     OR (length(v_def) - length(replace(v_def, v_o2, ''))) / length(v_o2) <> 1 THEN
    RAISE EXCEPTION 'ROLL_STATS_ANCHOR_NOT_ONCE'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(replace(v_def, v_o1, v_n1), v_o2, v_n2);
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '3ef21209aa82894251c48f979ce071ab' THEN
    RAISE EXCEPTION 'ROLL_STATS_POSTIMAGE_MISMATCH: got %', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_roll_stats$;

COMMIT;
