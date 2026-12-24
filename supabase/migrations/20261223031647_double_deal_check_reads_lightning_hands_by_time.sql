-- 20261223031647_double_deal_check_reads_lightning_hands_by_time.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE DOUBLE DEAL CHECK READS LIGHTNING HANDS BY TIME
--
-- World Hub's spin-sweep asks fn_detect_double_dealing every 15 minutes whether
-- one table was dealt twice at once. In busy hours the call is canceled at the
-- 8 s limit of the role that makes it: 8 of 95 calls in the 24 hours to
-- 2026-12-23 03:10 UTC. Two in a row opened the alerts of 2026-12-22 04:52 and
-- 06:52 UTC (462438, 462485), and the check saw nothing while it failed.
--
-- WHERE THE TIME WENT. Each hand of the window looked up its Lightning record
-- by hand_history_id. That index is 19,944 pages in random uuid order, so a
-- 120 minute window (17,583 hands, 70% of them classic with no such record)
-- touched most of it. Production, 2026-12-23, that join alone: 5,920 ms and
-- 5,075 pages read from disk. Reading lightning_hand by formed_at and joining
-- in memory: 230 ms and 692 pages, one row per hand as before.
--
-- WHY TWO HOURS OF MARGIN. A Lightning hand is formed before its history row is
-- written: over 25,064 hands in 30 hours, never after, and at most 3 min 32 s
-- before. If a gap ever passed two hours, that hand would be read as a classic
-- hand of the host table and reported, never hidden.
--
-- NOT CHANGED: what counts as a double deal, the window, the signature, the
-- owner, the grants and the callers. Function only, no table lock.
-- Native proof: scripts/ci/test-double-deal-detector-postgres.py
-- Law: tests/a-double-deal-is-found-inside-lightning.law.test.ts
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): reinstall the body from
--   20261219003146_double_deal_detector_reads_lightning_by_instance.sql.
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_detect_double_dealing(integer)'::regprocedure)) = 'd1a38867dc69b9693a9cb1a6489ba581' AND NOT has_function_privilege('anon', 'public.fn_detect_double_dealing(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_detect_double_dealing(integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_detect_double_dealing(integer)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_detect_double_dealing(integer)'::regprocedure))
     IS DISTINCT FROM 'fb144396b128c5c865974899443bc2e4' THEN
    RAISE EXCEPTION 'DOUBLE_DEAL_PREIMAGE_CHANGED: public.fn_detect_double_dealing is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_detect_double_dealing(p_lookback_mins integer DEFAULT 30)
 RETURNS TABLE(table_id uuid, hand_a bigint, hand_b bigint, overlap_seconds numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  RETURN QUERY
  WITH lightning AS MATERIALIZED (
    -- Read by time, never by hand_history_id: that index is ordered by random
    -- uuid, and every hand of the window, classic ones too, cost a cold page.
    -- A history row follows its hand's forming by minutes, so two hours more
    -- than the window finds them all.
    SELECT l.hand_history_id, l.hand_id, l.cluster_id, l.lightning_instance_id
    FROM public.lightning_hand l
    WHERE l.formed_at > now() - make_interval(mins => GREATEST(p_lookback_mins, 1) + 120)
      AND l.hand_history_id IS NOT NULL
  ), recent AS MATERIALIZED (
    -- A lane is what one dealer deals: a classic table, or one Lightning instance.
    SELECT h.table_id AS felt, h.hand_number::bigint AS hand_number, h.created_at,
           h.started_at, h.ended_at,
           lh.hand_id AS lightning_hand_id, lh.cluster_id,
           COALESCE(lh.lightning_instance_id, h.table_id) AS lane
    FROM public.hand_history h
    LEFT JOIN lightning lh ON lh.hand_history_id = h.id
    WHERE h.created_at > now() - make_interval(mins => GREATEST(p_lookback_mins, 1))
      AND h.started_at IS NOT NULL
      AND h.ended_at IS NOT NULL
  ), timeline AS (
    SELECT r.lane, r.started_at, r.ended_at,
           max(r.ended_at) OVER (PARTITION BY r.lane ORDER BY r.started_at, r.hand_number
                                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS busy_until
    FROM recent r
  ), busy_lanes AS MATERIALIZED (
    -- Two AND tests, not LEAST(): LEAST skips a NULL, and a lane's first hand
    -- has no busy_until.
    SELECT DISTINCT t.lane
    FROM timeline t
    WHERE t.busy_until - t.started_at > interval '1 second'
      AND t.ended_at - t.started_at > interval '1 second'
  ), both_kinds AS MATERIALIZED (
    SELECT r.felt
    FROM recent r
    GROUP BY r.felt
    HAVING bool_or(r.lightning_hand_id IS NULL) AND bool_or(r.lightning_hand_id IS NOT NULL)
  ), held AS (
    -- When a Lightning game let each player go: at their fold, or at the end.
    SELECT r.cluster_id, r.felt, r.hand_number, r.started_at, lp.player_id,
           CASE WHEN lp.fold_type IN ('fast', 'normal') THEN LEAST(lp.folded_at, r.ended_at)
                ELSE r.ended_at END AS released_at
    FROM recent r
    JOIN public.lightning_hand_player lp ON lp.hand_id = r.lightning_hand_id
    WHERE r.created_at > now() - make_interval(mins => 30)
  ), player_timeline AS (
    SELECT p.felt, p.hand_number, p.started_at,
           max(ARRAY[EXTRACT(EPOCH FROM p.released_at), p.hand_number::numeric])
             OVER (PARTITION BY p.cluster_id, p.player_id ORDER BY p.started_at, p.hand_number
                   ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS held_until
    FROM held p
  )
  -- One lane, two hands at once.
  SELECT a.felt, a.hand_number, b.hand_number,
         round(EXTRACT(EPOCH FROM (LEAST(a.ended_at, b.ended_at) - GREATEST(a.started_at, b.started_at)))::numeric, 1)
  FROM busy_lanes s
  JOIN recent a ON a.lane = s.lane
  JOIN recent b ON b.lane = s.lane
   AND b.hand_number > a.hand_number
   AND a.started_at < b.ended_at
   AND b.started_at < a.ended_at
  WHERE EXTRACT(EPOCH FROM (LEAST(a.ended_at, b.ended_at) - GREATEST(a.started_at, b.started_at))) > 1
  UNION
  -- A classic hand and a Lightning hand on one table at once.
  SELECT c.felt, LEAST(c.hand_number, l.hand_number), GREATEST(c.hand_number, l.hand_number),
         round(EXTRACT(EPOCH FROM (LEAST(c.ended_at, l.ended_at) - GREATEST(c.started_at, l.started_at)))::numeric, 1)
  FROM both_kinds k
  JOIN recent c ON c.felt = k.felt AND c.lightning_hand_id IS NULL
  JOIN recent l ON l.felt = k.felt AND l.lightning_hand_id IS NOT NULL
   AND c.started_at < l.ended_at
   AND l.started_at < c.ended_at
  WHERE EXTRACT(EPOCH FROM (LEAST(c.ended_at, l.ended_at) - GREATEST(c.started_at, l.started_at))) > 1
  UNION
  -- One player still held by a Lightning game that dealt them another hand.
  SELECT t.felt, LEAST(t.held_until[2]::bigint, t.hand_number), GREATEST(t.held_until[2]::bigint, t.hand_number),
         round(max(t.held_until[1] - EXTRACT(EPOCH FROM t.started_at)), 1)
  FROM player_timeline t
  WHERE t.held_until[1] - EXTRACT(EPOCH FROM t.started_at) > 1
  GROUP BY 1, 2, 3;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_detect_double_dealing(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_detect_double_dealing(integer) TO service_role;

-- @probe-for: public.fn_detect_double_dealing
DO $probe$
BEGIN
  -- One minute of hands: it proves the body plans and runs. What it finds is
  -- the sweep's to report, never a reason to refuse this file.
  PERFORM count(*) FROM public.fn_detect_double_dealing(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_detect_double_dealing(integer)'::regprocedure))
     IS DISTINCT FROM 'd1a38867dc69b9693a9cb1a6489ba581' THEN
    RAISE EXCEPTION 'DOUBLE_DEAL_POSTIMAGE_WRONG: public.fn_detect_double_dealing is not the definition this migration declares'
      USING ERRCODE = '55000';
  END IF;
END $postimage$;

COMMIT;
