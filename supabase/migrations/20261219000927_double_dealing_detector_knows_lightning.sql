-- 20261219000927_double_dealing_detector_knows_lightning.sql
--
-- THE DOUBLE-DEALING DETECTOR KNOWS WHAT A LIGHTNING GAME IS (2026-12-18).
--
-- WHAT WAS TRUE. fn_detect_double_dealing (20260821003944) reports any two
-- hands on one table whose play windows overlap: one dealer cannot deal two
-- hands at once. Lightning broke that premise on purpose. A Lightning game
-- deals many hands at the same moment, and every one of them is stored under
-- the one host table id. From the moment Lightning converted at 15:54 Chicago
-- on 2026-12-18 the detector returned thousands of pairs (8,999 in four hours,
-- every one of them Lightning against Lightning), the World Hub spin-sweep job
-- failed on every run, and a real double deal would have been invisible among
-- them. The engine's own lease showed no conflict throughout.
--
-- It was also quadratic in the busiest table: the self-join compared every hand
-- of a table with every other, so a growing Lightning game would have walked it
-- into the caller's 8 s limit.
--
-- WHAT THIS CHANGES. A Lightning hand belongs to a lightning_instance, and one
-- instance is dealt exactly one hand (24 h measured: no instance has two). So:
--   * two ordinary hands that overlap on a table are still reported;
--   * an ordinary hand that overlaps a Lightning hand on its table is reported
--     (the table cannot be dealt both ways at once);
--   * two Lightning hands are reported only when they share one instance;
--   * two Lightning hands of different instances are the game working.
-- What marks a hand as Lightning is its settled lightning_hand row, not a label
-- in the hand's JSON.
--
-- Measured on production for the job's 120 minute window: 0 rows in 0.35 s.
-- Same signature, return shape, owner and grants. No table is altered or locked.
--
-- ROLLBACK: reinstall the body of 20260821003944.
--
-- @live-proof: (strpos(pg_get_functiondef('public.fn_detect_double_dealing(integer)'::regprocedure), 'lightning_instance_id') > 0 AND has_function_privilege('service_role', 'public.fn_detect_double_dealing(integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_detect_double_dealing(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_detect_double_dealing(integer)', 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_detect_double_dealing(integer)'::regprocedure))
     IS DISTINCT FROM 'ca1e04e04ee30d398319da62552d2ad5' THEN
    RAISE EXCEPTION 'fn_detect_double_dealing changed since this migration was written';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_detect_double_dealing(p_lookback_mins integer DEFAULT 30)
RETURNS TABLE (
  table_id uuid,
  hand_a bigint,
  hand_b bigint,
  overlap_seconds numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH lightning AS MATERIALIZED (
    -- An hour of margin: a hand is formed before its history row is written.
    SELECT l.hand_history_id, l.lightning_instance_id
      FROM public.lightning_hand l
     WHERE l.formed_at > now() - make_interval(mins => GREATEST(p_lookback_mins, 1) + 60)
       AND l.hand_history_id IS NOT NULL
  ), recent AS MATERIALIZED (
    SELECT h.table_id, h.hand_number, h.started_at, h.ended_at, l.lightning_instance_id AS instance_id
      FROM public.hand_history h
      LEFT JOIN lightning l ON l.hand_history_id = h.id
     WHERE h.created_at > now() - make_interval(mins => GREATEST(p_lookback_mins, 1))
       AND h.started_at IS NOT NULL
       AND h.ended_at IS NOT NULL
  ), overlapping AS (
    -- An ordinary hand against any other hand on its table, each pair once.
    SELECT o.table_id,
           LEAST(o.hand_number, r.hand_number) AS hand_a,
           GREATEST(o.hand_number, r.hand_number) AS hand_b,
           LEAST(o.ended_at, r.ended_at) - GREATEST(o.started_at, r.started_at) AS overlap
      FROM recent o
      JOIN recent r
        ON r.table_id = o.table_id
       AND r.hand_number <> o.hand_number
       AND (r.instance_id IS NOT NULL OR r.hand_number > o.hand_number)
       AND o.started_at < r.ended_at
       AND r.started_at < o.ended_at
     WHERE o.instance_id IS NULL
    UNION ALL
    -- Two hands dealt for one Lightning instance.
    SELECT a.table_id, a.hand_number, b.hand_number,
           LEAST(a.ended_at, b.ended_at) - GREATEST(a.started_at, b.started_at)
      FROM recent a
      JOIN recent b
        ON b.instance_id = a.instance_id
       AND b.hand_number > a.hand_number
       AND a.started_at < b.ended_at
       AND b.started_at < a.ended_at
  )
  SELECT p.table_id, p.hand_a::bigint, p.hand_b::bigint, round(EXTRACT(EPOCH FROM p.overlap)::numeric, 1)
    FROM overlapping p
   WHERE p.overlap > interval '1 second'
$function$;
REVOKE ALL ON FUNCTION public.fn_detect_double_dealing(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_detect_double_dealing(integer) TO service_role;

-- Run it as the job does: no pair it returns is two Lightning hands of
-- different instances.
DO $post$
DECLARE v_t0 timestamptz := clock_timestamp(); v_false integer; v_ms numeric;
BEGIN
  SELECT count(*) INTO v_false
    FROM public.fn_detect_double_dealing(120) d
    JOIN public.lightning_hand a ON a.hand_number = d.hand_a
    JOIN public.lightning_hand b ON b.hand_number = d.hand_b
   WHERE a.lightning_instance_id <> b.lightning_instance_id;
  v_ms := extract(epoch FROM clock_timestamp() - v_t0) * 1000;
  IF v_false > 0 THEN
    RAISE EXCEPTION 'the detector still reports % pairs of separate Lightning hands', v_false;
  END IF;
  RAISE NOTICE 'fn_detect_double_dealing(120) took % ms', round(v_ms);
  IF has_function_privilege('anon', 'public.fn_detect_double_dealing(integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_detect_double_dealing(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a client role can execute the detector';
  END IF;
END
$post$;

COMMIT;
