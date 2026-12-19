-- 20261219033019_bot_timing_detector_reads_real_turn_deltas.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE BOT-TIMING DETECTOR READS REAL TURN DELTAS AND NEVER FAILS SILENTLY (2026-12-18).
--
-- WHAT WAS BROKEN. public.detect_bot_timing_v1 (20261216225331) had two defects
-- that made it 100% blind to bots while reporting green runs:
--   1. Inside each hand's LATERAL subquery it computed
--        x.ts - lag(x.ts) OVER (PARTITION BY x.user_id ORDER BY x.ts)
--      Partitioning by x.user_id within a single hand discarded every hand in
--      which a player acted once (preflop fold or uncalled raise), included
--      forced non-decisions (sb, bb, ante, uncalled bet returns), and measured
--      the elapsed time between a player's preflop action and that same player's
--      flop/turn/river action - which is the SUM of all 2-8 other seats' random
--      thinking times and street dealing pauses, never the actor's own turn
--      reaction latency. Even a deterministic 240 ms bot had stddev_pop > 5,000 ms
--      whenever opponents had human variance.
--   2. Because HAVING count(*) >= 50 AND stddev_pop < 150 filtered the returned
--      TABLE, any clean or broken scan returned 0 rows, causing the workers route
--      to report hands_scanned: 0 on every green run even if timestamps vanished.
--
-- WHAT THIS CHANGES (one transaction):
--   1. public.detect_bot_timing_v2(p_since, p_until, p_max_hands) walks each
--      hand's chronological actions array WITH ORDINALITY and measures each
--      voluntary player decision's latency from the immediately preceding event
--      on the SAME street (stage = prev_stage), excluding forced blinds/antes,
--      uncalled returns, show/muck events, and street-deal boundaries.
--      Measured read-only on production 2026-12-18 over 15,000 hands (140,527
--      decisions, 138 accounts with 200+ decisions): ~1.2 s, min std_ms 1,008.7 ms,
--      p05 1,515.6 ms, median 2,859.3 ms (0 false positives at < 150 ms).
--   2. Always returns a JSONB scan receipt (hands_scanned, multi_action_hands,
--      decisions_sampled, users_evaluated, suspects). If multi_action_hands >= 5
--      and decisions_sampled = 0, it RAISES 55000 ('bot-timing scan is blind')
--      so a schema/key regression in hand_history.actions can never report green.
--   3. Horses are evaluated identically to humans (CLAUDE.md 10.5); is_horse is
--      attached as data on each suspect row. Read-only: writes nothing.
--   4. public.detect_bot_timing_v1 keeps its exact signature for compatibility
--      and answers from v2, returning a summary row (user_id NULL, hands_scanned)
--      when suspects is empty so existing callers never see hands_scanned = 0
--      on a real scan.
--
-- No lock on a hot table: hand_history and profiles are only read.
--
-- @replaces-md5: public.detect_bot_timing_v1(timestamp with time zone,timestamp with time zone,integer)=155f499fe1f046c0e009e0331a774b61
-- @live-proof: position('detect_bot_timing_v2' in pg_get_functiondef('public.detect_bot_timing_v1(timestamptz,timestamptz,integer)'::regprocedure)) > 0 AND has_function_privilege('service_role','public.detect_bot_timing_v2(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.detect_bot_timing_v2(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.detect_bot_timing_v2(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.detect_bot_timing_v1(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.detect_bot_timing_v1(timestamptz,timestamptz,integer)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.detect_bot_timing_v2(
  p_since timestamptz,
  p_until timestamptz DEFAULT now(),
  p_max_hands integer DEFAULT 20000
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '10s'
SET work_mem TO '64MB'
AS $fn$
DECLARE
  v_cap integer := LEAST(GREATEST(COALESCE(p_max_hands, 20000), 1), 100000);
  v_hands_scanned integer := 0;
  v_multi_action_hands integer := 0;
  v_decisions_sampled integer := 0;
  v_users_evaluated integer := 0;
  v_suspects jsonb := '[]'::jsonb;
BEGIN
  IF p_since IS NULL OR p_until IS NULL OR p_until <= p_since THEN
    RAISE EXCEPTION 'bot-timing window is invalid: % .. %', p_since, p_until
      USING ERRCODE = '22023';
  END IF;

  WITH recent_hands AS MATERIALIZED (
    SELECT h.id, h.actions
      FROM public.hand_history h
     WHERE h.created_at >= p_since
       AND h.created_at < p_until
       AND h.actions IS NOT NULL
       AND jsonb_typeof(h.actions) = 'array'
     ORDER BY h.created_at DESC, h.id DESC
     LIMIT v_cap
  ),
  hand_counts AS (
    SELECT count(*)::integer AS total_hands,
           count(*) FILTER (
             WHERE EXISTS (
               SELECT 1
                 FROM jsonb_array_elements(rh.actions) e
                WHERE COALESCE(e->>'origin', '') <> 'forced'
                  AND e->>'historyEvent' IS NULL
                  AND COALESCE(e->>'action', '') NOT IN (
                    'sb', 'bb', 'ante', 'bomb_ante', 'straddle', 'post', 'dead', 'return', 'muck', 'show'
                  )
             )
               AND jsonb_array_length(rh.actions) >= 2
           )::integer AS playable_hands
      FROM recent_hands rh
  ),
  turn_deltas AS MATERIALIZED (
    SELECT s.user_id,
           (s.ts - s.prev_ts) AS delta_ms
      FROM recent_hands rh
      CROSS JOIN LATERAL (
        SELECT COALESCE(a.elem->>'userId', a.elem->>'user_id', a.elem->>'id') AS user_id,
               a.elem->>'stage' AS stage,
               COALESCE(a.elem->>'origin', '') AS origin,
               COALESCE(a.elem->>'action', '') AS act,
               a.elem->>'historyEvent' AS hist_evt,
               CASE
                 WHEN jsonb_typeof(a.elem->'timestamp') = 'number' THEN (a.elem->>'timestamp')::numeric
                 WHEN jsonb_typeof(a.elem->'ts') = 'number' THEN (a.elem->>'ts')::numeric
                 WHEN jsonb_typeof(a.elem->'time') = 'number' THEN (a.elem->>'time')::numeric
                 ELSE NULL
               END AS ts,
               lag(a.elem->>'stage') OVER (ORDER BY a.ord) AS prev_stage,
               lag(
                 CASE
                   WHEN jsonb_typeof(a.elem->'timestamp') = 'number' THEN (a.elem->>'timestamp')::numeric
                   WHEN jsonb_typeof(a.elem->'ts') = 'number' THEN (a.elem->>'ts')::numeric
                   WHEN jsonb_typeof(a.elem->'time') = 'number' THEN (a.elem->>'time')::numeric
                   ELSE NULL
                 END
               ) OVER (ORDER BY a.ord) AS prev_ts
          FROM jsonb_array_elements(rh.actions) WITH ORDINALITY AS a(elem, ord)
      ) s
     WHERE s.user_id IS NOT NULL
       AND s.user_id <> 'system'
       AND s.ts IS NOT NULL
       AND s.prev_ts IS NOT NULL
       AND s.stage IS NOT NULL
       AND s.stage = s.prev_stage
       AND s.origin <> 'forced'
       AND s.hist_evt IS NULL
       AND s.act NOT IN (
         'sb', 'bb', 'ante', 'bomb_ante', 'straddle', 'post', 'dead', 'return', 'muck', 'show'
       )
       AND (s.ts - s.prev_ts) > 0
       AND (s.ts - s.prev_ts) <= 90000
  ),
  per_user AS MATERIALIZED (
    SELECT td.user_id,
           count(*)::integer AS sample_count,
           round(avg(td.delta_ms), 2) AS mean_ms,
           round(COALESCE(stddev_pop(td.delta_ms), 0), 2) AS std_ms
      FROM turn_deltas td
     GROUP BY td.user_id
    HAVING count(*) >= 50
  ),
  flagged AS (
    SELECT pu.user_id,
           COALESCE(pr.is_horse, false) AS is_horse,
           pu.sample_count,
           pu.mean_ms,
           pu.std_ms
      FROM per_user pu
      LEFT JOIN public.profiles pr
        ON pr.id::text = pu.user_id
     WHERE pu.std_ms < 150
     ORDER BY pu.std_ms ASC, pu.sample_count DESC
  )
  SELECT hc.total_hands,
         hc.playable_hands,
         (SELECT count(*)::integer FROM turn_deltas),
         (SELECT count(*)::integer FROM per_user),
         COALESCE((SELECT jsonb_agg(to_jsonb(f)) FROM flagged f), '[]'::jsonb)
    INTO v_hands_scanned,
         v_multi_action_hands,
         v_decisions_sampled,
         v_users_evaluated,
         v_suspects
    FROM hand_counts hc;

  IF v_multi_action_hands >= 5 AND v_decisions_sampled = 0 THEN
    RAISE EXCEPTION 'bot-timing scan is blind: % playable hands scanned, 0 turn decisions sampled',
      v_multi_action_hands
      USING ERRCODE = '55000';
  END IF;

  RETURN jsonb_build_object(
    'hands_scanned', v_hands_scanned,
    'playable_hands', v_multi_action_hands,
    'decisions_sampled', v_decisions_sampled,
    'users_evaluated', v_users_evaluated,
    'window_start', p_since,
    'window_end', p_until,
    'truncated', v_hands_scanned >= v_cap,
    'suspects', v_suspects
  );
END
$fn$;

REVOKE ALL ON FUNCTION public.detect_bot_timing_v2(timestamptz, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_bot_timing_v2(timestamptz, timestamptz, integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.detect_bot_timing_v1(
  p_since timestamptz,
  p_until timestamptz DEFAULT now(),
  p_max_hands integer DEFAULT 20000
)
RETURNS TABLE(
  user_id text,
  sample_count integer,
  mean_ms numeric,
  std_ms numeric,
  hands_scanned integer
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '10s'
AS $fn$
DECLARE
  v_run jsonb := public.detect_bot_timing_v2(p_since, p_until, p_max_hands);
BEGIN
  RETURN QUERY
  SELECT x.user_id,
         x.sample_count,
         x.mean_ms,
         x.std_ms,
         (v_run->>'hands_scanned')::integer
    FROM jsonb_to_recordset(v_run->'suspects') AS x(
           user_id text,
           sample_count integer,
           mean_ms numeric,
           std_ms numeric
         );
  IF NOT FOUND THEN
    RETURN QUERY
    SELECT NULL::text, 0, 0::numeric, 0::numeric, (v_run->>'hands_scanned')::integer;
  END IF;
END
$fn$;

REVOKE ALL ON FUNCTION public.detect_bot_timing_v1(timestamptz, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_bot_timing_v1(timestamptz, timestamptz, integer)
  TO service_role;

-- Both bodies execute against real hand_history rows before COMMIT and unwind cleanly.
-- @probe-for: public.detect_bot_timing_v2
-- @probe-for: public.detect_bot_timing_v1
DO $probe$
DECLARE
  v_run jsonb;
  v_rows integer;
BEGIN
  v_run := public.detect_bot_timing_v2(now() - interval '24 hours', now(), 200);
  IF v_run->'hands_scanned' IS NULL OR v_run->'decisions_sampled' IS NULL THEN
    RAISE EXCEPTION 'BOT_TIMING_V2_RETURNED_NO_RECEIPT' USING ERRCODE = '55000';
  END IF;
  SELECT count(*) INTO v_rows FROM public.detect_bot_timing_v1(now() - interval '24 hours', now(), 200);
  IF v_rows < 1 THEN
    RAISE EXCEPTION 'BOT_TIMING_V1_RETURNED_NO_RECEIPT' USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
