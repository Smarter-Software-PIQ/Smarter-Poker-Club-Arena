-- 20261223151414_bot_timing_totals_each_finished_hour_once.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE BOT-TIMING CHECK READS EACH HAND ONCE (alerts 462626, 462627).
--
-- WHAT WAS BROKEN. The check runs hourly and read the newest 20,000 full hand
-- records every time. On a quiet morning those reach back 8 to 14 hours, to
-- records PostgreSQL no longer holds in memory. Measured on production on
-- 2026-12-23: the newest 4,000 hands took 0.4 s with 129 blocks from disk; the
-- newest 18,000 took 5.0 s with 5,531. The check has 10 s, so 42 of its 96 runs
-- in four days were cancelled and nobody's timing was judged in those hours.
--
-- WHAT THIS CHANGES. A finished hour is totalled once (decisions, sum and sum
-- of squares per player) and kept. A run reads the current hour, plus at most
-- two finished hours it has no totals for, and adds the kept totals. Mean and
-- standard deviation from those sums are the same numbers.
--
-- WHAT STAYS. The 10 s limit, the 20,000-hand reach (now rounded up to whole
-- hours), the 50-decision minimum, the 150 ms line, which actions count, and
-- the refusal to report a blind scan as clean. Horses and people are read
-- alike. The first runs after install reach back fewer hours until the totals
-- fill, two hours a run; the receipt says so in hours_pending.
--
-- detect_bot_timing_v1 and v2 become VOLATILE because v2 now stores totals:
-- PostgREST runs a STABLE function in a read-only transaction.
--
-- No lock on a hot table: hand_history and profiles are only read.
-- periodic-work: none added.
--
-- @replaces-md5: public.detect_bot_timing_v2(timestamp with time zone,timestamp with time zone,integer)=a6e478de9a3716420b4a8fdeb13fe5a2
-- @live-proof: to_regclass('smarter_private.bot_timing_hours') IS NOT NULL AND position('bot_timing_hours' in pg_get_functiondef('public.detect_bot_timing_v2(timestamptz,timestamptz,integer)'::regprocedure)) > 0 AND (SELECT bool_and(provolatile = 'v') FROM pg_proc WHERE oid IN ('public.detect_bot_timing_v1(timestamptz,timestamptz,integer)'::regprocedure, 'public.detect_bot_timing_v2(timestamptz,timestamptz,integer)'::regprocedure)) AND has_function_privilege('service_role','public.detect_bot_timing_v2(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.detect_bot_timing_v2(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.detect_bot_timing_v2(timestamptz,timestamptz,integer)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.detect_bot_timing_v2(timestamptz,timestamptz,integer)'::regprocedure))
       IS DISTINCT FROM 'a6e478de9a3716420b4a8fdeb13fe5a2' THEN
    RAISE EXCEPTION 'bot_timing_predecessor_changed:detect_bot_timing_v2' USING ERRCODE = '55000';
  END IF;
END $preimage$;

-- One row per player per finished hour, and one row with user_id '' that says
-- the hour was read and how many hands it held.
CREATE TABLE smarter_private.bot_timing_hours (
  hour timestamptz NOT NULL,
  user_id text NOT NULL,
  decisions integer NOT NULL,
  sum_ms numeric NOT NULL,
  sum_sq_ms numeric NOT NULL,
  hands integer NOT NULL DEFAULT 0,
  playable_hands integer NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, user_id),
  CHECK (hour = date_trunc('hour', hour, 'UTC'))
);
ALTER TABLE smarter_private.bot_timing_hours ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.bot_timing_hours FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION smarter_private.fn_bot_timing_read(p_from timestamptz, p_to timestamptz)
RETURNS TABLE(user_id text, decisions integer, sum_ms numeric, sum_sq_ms numeric,
              hands integer, playable_hands integer)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET work_mem TO '64MB'
AS $fn$
  WITH read_hands AS MATERIALIZED (
    SELECT h.actions
      FROM public.hand_history h
     WHERE h.created_at >= p_from
       AND h.created_at < p_to
       AND h.actions IS NOT NULL
       AND jsonb_typeof(h.actions) = 'array'
  ),
  events AS MATERIALIZED (
    SELECT s.*
      FROM read_hands rh
      CROSS JOIN LATERAL (
        SELECT e.user_id, e.ord, e.event_count, e.voluntary, e.stage, e.ts,
               bool_or(e.voluntary) OVER () AS hand_has_voluntary,
               lag(e.stage) OVER (ORDER BY e.ord) AS prev_stage,
               lag(e.ts) OVER (ORDER BY e.ord) AS prev_ts
          FROM (
            SELECT COALESCE(a.elem->>'userId', a.elem->>'user_id', a.elem->>'id') AS user_id,
                   a.ord,
                   count(*) OVER () AS event_count,
                   a.elem->>'stage' AS stage,
                   COALESCE(a.elem->>'origin', '') <> 'forced'
                     AND a.elem->>'historyEvent' IS NULL
                     AND COALESCE(a.elem->>'action', '') NOT IN (
                       'sb', 'bb', 'ante', 'bomb_ante', 'straddle', 'post', 'dead', 'return', 'muck', 'show'
                     ) AS voluntary,
                   CASE
                     WHEN jsonb_typeof(a.elem->'timestamp') = 'number' THEN (a.elem->>'timestamp')::numeric
                     WHEN jsonb_typeof(a.elem->'ts') = 'number' THEN (a.elem->>'ts')::numeric
                     WHEN jsonb_typeof(a.elem->'time') = 'number' THEN (a.elem->>'time')::numeric
                   END AS ts
              FROM jsonb_array_elements(rh.actions) WITH ORDINALITY AS a(elem, ord)
          ) e
      ) s
  ),
  per_user AS (
    SELECT ev.user_id,
           count(*)::integer AS decisions,
           sum(ev.ts - ev.prev_ts) AS sum_ms,
           sum((ev.ts - ev.prev_ts) * (ev.ts - ev.prev_ts)) AS sum_sq_ms
      FROM events ev
     WHERE ev.user_id IS NOT NULL
       AND ev.user_id NOT IN ('system', '')
       AND ev.voluntary
       AND ev.stage = ev.prev_stage
       AND (ev.ts - ev.prev_ts) > 0
       AND (ev.ts - ev.prev_ts) <= 90000
     GROUP BY ev.user_id
  )
  SELECT pu.user_id, pu.decisions, pu.sum_ms, pu.sum_sq_ms, 0, 0 FROM per_user pu
  UNION ALL
  SELECT '', 0, 0, 0,
         (SELECT count(*)::integer FROM read_hands),
         (SELECT count(*)::integer FROM events ev
           WHERE ev.ord = 1 AND ev.event_count >= 2 AND ev.hand_has_voluntary)
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_bot_timing_read(timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.detect_bot_timing_v2(
  p_since timestamptz,
  p_until timestamptz DEFAULT now(),
  p_max_hands integer DEFAULT 20000
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '10s'
SET work_mem TO '64MB'
AS $fn$
DECLARE
  c_hours_read_per_run constant integer := 2;
  v_cap integer := LEAST(GREATEST(COALESCE(p_max_hands, 20000), 1), 100000);
  v_hour timestamptz;
  v_live jsonb;
  v_part jsonb;
  v_hours timestamptz[] := '{}';
  v_hands integer;
  v_part_hands integer;
  v_read integer := 0;
  v_pending boolean := false;
  v_playable integer;
  v_decisions integer;
  v_users integer;
  v_suspects jsonb;
BEGIN
  IF p_since IS NULL OR p_until IS NULL OR p_until <= p_since THEN
    RAISE EXCEPTION 'bot-timing window is invalid: % .. %', p_since, p_until
      USING ERRCODE = '22023';
  END IF;

  -- The hour still being played is read every time and never kept.
  v_hour := date_trunc('hour', p_until, 'UTC');
  SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb), COALESCE(max(r.hands), 0)
    INTO v_live, v_hands
    FROM smarter_private.fn_bot_timing_read(GREATEST(p_since, v_hour), p_until) r;

  -- Finished hours, newest first, until the scan reaches its hand count.
  v_hour := v_hour - interval '1 hour';
  WHILE v_hands < v_cap AND v_hour + interval '1 hour' > p_since LOOP
    v_part_hands := NULL;
    IF v_hour >= p_since THEN
      SELECT t.hands INTO v_part_hands
        FROM smarter_private.bot_timing_hours t
       WHERE t.hour = v_hour AND t.user_id = '';
    END IF;
    IF v_part_hands IS NOT NULL THEN
      v_hours := v_hours || v_hour;
    ELSE
      IF v_read >= c_hours_read_per_run THEN
        v_pending := true;
        EXIT;
      END IF;
      v_read := v_read + 1;
      SELECT jsonb_agg(to_jsonb(r)), max(r.hands)
        INTO v_part, v_part_hands
        FROM smarter_private.fn_bot_timing_read(
               GREATEST(p_since, v_hour), v_hour + interval '1 hour') r;
      -- Kept only when whole and five minutes old: a hand saved as the hour
      -- turned must be in it.
      IF v_hour >= p_since AND v_hour + interval '65 minutes' <= now() THEN
        INSERT INTO smarter_private.bot_timing_hours AS t
          (hour, user_id, decisions, sum_ms, sum_sq_ms, hands, playable_hands)
        SELECT v_hour, x.user_id, x.decisions, x.sum_ms, x.sum_sq_ms, x.hands, x.playable_hands
          FROM jsonb_to_recordset(v_part) AS x(user_id text, decisions integer, sum_ms numeric,
                                               sum_sq_ms numeric, hands integer, playable_hands integer)
        ON CONFLICT (hour, user_id) DO NOTHING;
      END IF;
      v_live := v_live || v_part;
    END IF;
    v_hands := v_hands + v_part_hands;
    v_hour := v_hour - interval '1 hour';
  END LOOP;

  WITH parts AS (
    SELECT t.user_id, t.decisions, t.sum_ms, t.sum_sq_ms, t.playable_hands
      FROM smarter_private.bot_timing_hours t
     WHERE t.hour = ANY (v_hours)
    UNION ALL
    SELECT x.user_id, x.decisions, x.sum_ms, x.sum_sq_ms, x.playable_hands
      FROM jsonb_to_recordset(v_live) AS x(user_id text, decisions integer, sum_ms numeric,
                                           sum_sq_ms numeric, playable_hands integer)
  ),
  totals AS (
    SELECT p.user_id,
           sum(p.decisions)::integer AS n,
           sum(p.sum_ms) AS s,
           sum(p.sum_sq_ms) AS q,
           sum(p.playable_hands)::integer AS playable
      FROM parts p
     GROUP BY p.user_id
  ),
  per_user AS (
    SELECT t.user_id,
           t.n AS sample_count,
           round(t.s / t.n, 2) AS mean_ms,
           -- n*q - s*s is exact, so a perfectly regular player reads as 0.
           round(sqrt(GREATEST(t.n * t.q - t.s * t.s, 0)) / t.n, 2) AS std_ms
      FROM totals t
     WHERE t.user_id <> '' AND t.n >= 50
  ),
  flagged AS (
    SELECT pu.user_id, COALESCE(pr.is_horse, false) AS is_horse,
           pu.sample_count, pu.mean_ms, pu.std_ms
      FROM per_user pu
      LEFT JOIN public.profiles pr ON pr.id::text = pu.user_id
     WHERE pu.std_ms < 150
     ORDER BY pu.std_ms ASC, pu.sample_count DESC
  )
  SELECT COALESCE((SELECT sum(t.playable) FROM totals t), 0)::integer,
         COALESCE((SELECT sum(t.n) FROM totals t), 0)::integer,
         (SELECT count(*)::integer FROM per_user),
         COALESCE((SELECT jsonb_agg(to_jsonb(f)) FROM flagged f), '[]'::jsonb)
    INTO v_playable, v_decisions, v_users, v_suspects;

  IF v_playable >= 5 AND v_decisions = 0 THEN
    RAISE EXCEPTION 'bot-timing scan is blind: % playable hands scanned, 0 turn decisions sampled',
      v_playable
      USING ERRCODE = '55000';
  END IF;

  DELETE FROM smarter_private.bot_timing_hours t WHERE t.hour < now() - interval '9 days';

  RETURN jsonb_build_object(
    'hands_scanned', v_hands,
    'playable_hands', v_playable,
    'decisions_sampled', v_decisions,
    'users_evaluated', v_users,
    'window_start', p_since,
    'window_end', p_until,
    'truncated', v_hands >= v_cap,
    'hours_kept', cardinality(v_hours),
    'hours_read', v_read,
    'hours_pending', v_pending,
    'suspects', v_suspects
  );
END
$fn$;

REVOKE ALL ON FUNCTION public.detect_bot_timing_v2(timestamptz, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_bot_timing_v2(timestamptz, timestamptz, integer)
  TO service_role;

ALTER FUNCTION public.detect_bot_timing_v1(timestamptz, timestamptz, integer) VOLATILE;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.detect_bot_timing_v2(timestamp with time zone,timestamp with time zone,integer)', '71259bcf0b43098e6b33b4405de176df')
  ) AS installed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'bot_timing_post_image_mismatch: % is %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure)) USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $postimage$;

-- Every body executes against real hand_history rows before COMMIT and unwinds cleanly.
-- @probe-for: public.detect_bot_timing_v2
-- @probe-for: smarter_private.fn_bot_timing_read
DO $probe$
DECLARE
  v_run jsonb;
  v_rows integer;
BEGIN
  v_run := public.detect_bot_timing_v2(now() - interval '5 minutes', now(), 1);
  IF v_run->'hands_scanned' IS NULL OR v_run->'hours_pending' IS NULL THEN
    RAISE EXCEPTION 'BOT_TIMING_V2_RETURNED_NO_RECEIPT' USING ERRCODE = '55000';
  END IF;
  SELECT count(*) INTO v_rows FROM public.detect_bot_timing_v1(now() - interval '5 minutes', now(), 1);
  IF v_rows < 1 THEN
    RAISE EXCEPTION 'BOT_TIMING_V1_RETURNED_NO_RECEIPT' USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
