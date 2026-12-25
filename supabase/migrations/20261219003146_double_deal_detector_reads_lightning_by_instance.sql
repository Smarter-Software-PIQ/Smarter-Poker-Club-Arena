-- 20261219003146_double_deal_detector_reads_lightning_by_instance.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE DOUBLE DEAL DETECTOR READS LIGHTNING BY INSTANCE
--
-- fn_detect_double_dealing (20260821003944) calls two overlapping hands on one
-- table_id two engines dealing one table. Every hand of a Lightning game is
-- recorded under the game's one host table, so there overlap is the product:
-- on 2026-12-18 the World Hub spin-sweep named d90b1d6a and abd7e08f on every
-- run from 22:07Z, answered 500 all evening, and a real double deal would have
-- been one more identifier in the same line.
--
-- WHAT THIS CHANGES
--  1. A Lightning hand is compared with hands of its own
--     lightning_hand.lightning_instance_id: one instance is one virtual table.
--  2. A classic hand is compared with every classic hand of its table exactly
--     as before: same window, same 1 second floor, one row per pair.
--  3. A classic hand overlapping a Lightning hand on one table_id is still
--     reported: a converting table finishes its classic hand first.
--  4. NEW: one player held by one Lightning game in two hands at once. Read
--     from fn_lightning_fast_fold and the release trigger: a 'fast' or 'normal'
--     fold releases the player at folded_at and they may be dealt again while
--     the old hand plays on, so that is never reported. Everyone else
--     ('none', 'fold_watch') is held until the hand ends, and
--     lightning_reservation_one_active_per_player allows one held hand per
--     player and game. A player may sit in several games at once, so two
--     different games are never compared.
--
-- COST. As a LANGUAGE sql body the old query was planned without its argument
-- and expected 924,629 hands where 120 minutes holds about 10,000. It is now
-- planned for the window it is asked about; overlap is found in one ordered
-- pass per table, and pairs are only built for a lane that pass names. The
-- player check reads lightning_hand_player by random uuid, which took 15 s cold
-- over 120 minutes and at most 1.2 s over 30, so it covers the newest 30 minutes: two
-- runs of the 15 minute sweep.
--
-- Function only, no table lock: an ordinary migration. Signature, owner, grants
-- and callers are unchanged. Native proof:
-- scripts/ci/test-double-deal-detector-postgres.py
-- Law: tests/a-double-deal-is-found-inside-lightning.law.test.ts
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_detect_double_dealing(integer)'::regprocedure)) = 'fb144396b128c5c865974899443bc2e4' AND NOT has_function_privilege('anon', 'public.fn_detect_double_dealing(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_detect_double_dealing(integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_detect_double_dealing(integer)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_detect_double_dealing(integer)'::regprocedure))
     IS DISTINCT FROM 'ca1e04e04ee30d398319da62552d2ad5' THEN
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
  WITH recent AS MATERIALIZED (
    -- A lane is what one dealer deals: a classic table, or one Lightning instance.
    SELECT h.table_id AS felt, h.hand_number::bigint AS hand_number, h.created_at,
           h.started_at, h.ended_at,
           lh.hand_id AS lightning_hand_id, lh.cluster_id,
           COALESCE(lh.lightning_instance_id, h.table_id) AS lane
    FROM public.hand_history h
    LEFT JOIN public.lightning_hand lh ON lh.hand_history_id = h.id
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
     IS DISTINCT FROM 'fb144396b128c5c865974899443bc2e4' THEN
    RAISE EXCEPTION 'DOUBLE_DEAL_POSTIMAGE_WRONG: public.fn_detect_double_dealing is not the definition this migration declares'
      USING ERRCODE = '55000';
  END IF;
END $postimage$;

COMMIT;
