-- 20261231091053_the_bot_timing_check_keeps_its_progress.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- ONE BUSY HOUR NO LONGER CANCELS THE BOT-TIMING CHECK (alerts 464540, 465943).
--
-- WHAT WAS BROKEN. Since 20261223151414 a run reads the hour being played, plus
-- up to two whole finished hours it has no totals for. Nothing limited the time
-- that took, and a run cancelled at its 10 s limit kept nothing. The busiest
-- hours hold 10,000 to 11,000 hands and one alone took 5.0 s on production on
-- 2026-12-31. On 2026-12-30 the 04:47Z run met the 03:00Z hour, was cancelled,
-- and left it for the next run on top of that run's own work. Five runs failed
-- by 11:47Z and the 03:00Z hour was never totalled. Three more failed on
-- December 25 and 27.
--
-- WHAT THIS CHANGES. The unit is ten minutes instead of an hour, and a run opens
-- no new slice once it has worked for five seconds. It then returns, so every
-- slice it finished is kept and the next run starts from there. The part of the
-- current hour that has ended is kept too, so it is not read a second time.
--
-- WHAT STAYS. The 10 s limit, the 20,000-hand reach (now rounded up to ten
-- minutes), the 50-decision minimum, the 150 ms line, which actions count, and
-- the refusal to report a blind scan as clean. Horses and people are read alike.
--
-- bot_timing_hours held only totals derived from hand_history. It is replaced,
-- not copied: the first runs refill the new table and say so in slices_pending.
-- Only detect_bot_timing_v2 read it.
--
-- No lock on a hot table: hand_history and profiles are only read.
-- periodic-work: none added.
--
-- @replaces-md5: public.detect_bot_timing_v2(timestamp with time zone,timestamp with time zone,integer)=71259bcf0b43098e6b33b4405de176df
-- @live-proof: to_regclass('smarter_private.bot_timing_slices') IS NOT NULL AND to_regclass('smarter_private.bot_timing_hours') IS NULL AND position('bot_timing_slices' in pg_get_functiondef('public.detect_bot_timing_v2(timestamptz,timestamptz,integer)'::regprocedure)) > 0 AND has_function_privilege('service_role','public.detect_bot_timing_v2(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.detect_bot_timing_v2(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.detect_bot_timing_v2(timestamptz,timestamptz,integer)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.detect_bot_timing_v2(timestamptz,timestamptz,integer)'::regprocedure))
       IS DISTINCT FROM '71259bcf0b43098e6b33b4405de176df' THEN
    RAISE EXCEPTION 'bot_timing_predecessor_changed:detect_bot_timing_v2' USING ERRCODE = '55000';
  END IF;
END $preimage$;

-- One row per player per finished ten minutes, and one row with user_id '' that
-- says the slice was read and how many hands it held.
CREATE TABLE smarter_private.bot_timing_slices (
  slice timestamptz NOT NULL,
  user_id text NOT NULL,
  decisions integer NOT NULL,
  sum_ms numeric NOT NULL,
  sum_sq_ms numeric NOT NULL,
  hands integer NOT NULL DEFAULT 0,
  playable_hands integer NOT NULL DEFAULT 0,
  PRIMARY KEY (slice, user_id),
  CHECK (slice = date_bin('10 minutes', slice, 'epoch'::timestamptz))
);
ALTER TABLE smarter_private.bot_timing_slices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.bot_timing_slices FROM PUBLIC, anon, authenticated, service_role;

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
  c_slice constant interval := '10 minutes';
  -- Half of the 10 s limit: no new slice is opened after this.
  c_spend constant interval := '5 seconds';
  v_started constant timestamptz := clock_timestamp();
  v_cap integer := LEAST(GREATEST(COALESCE(p_max_hands, 20000), 1), 100000);
  v_from timestamptz;
  v_live jsonb;
  v_part jsonb;
  v_kept timestamptz[] := '{}';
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

  -- The ten minutes still being played are read every time and never kept.
  v_from := date_bin(c_slice, p_until, 'epoch'::timestamptz);
  SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb), COALESCE(max(r.hands), 0)
    INTO v_live, v_hands
    FROM smarter_private.fn_bot_timing_read(GREATEST(p_since, v_from), p_until) r;

  -- Finished slices, newest first, until the scan reaches its hand count.
  v_from := v_from - c_slice;
  WHILE v_hands < v_cap AND v_from + c_slice > p_since LOOP
    v_part_hands := NULL;
    IF v_from >= p_since THEN
      SELECT t.hands INTO v_part_hands
        FROM smarter_private.bot_timing_slices t
       WHERE t.slice = v_from AND t.user_id = '';
    END IF;
    IF v_part_hands IS NOT NULL THEN
      v_kept := v_kept || v_from;
    ELSE
      -- Out of time: return what was read, so what was kept commits. A run that
      -- is cancelled keeps nothing and leaves the next one more to read.
      IF clock_timestamp() - v_started >= c_spend THEN
        v_pending := true;
        EXIT;
      END IF;
      v_read := v_read + 1;
      SELECT jsonb_agg(to_jsonb(r)), max(r.hands)
        INTO v_part, v_part_hands
        FROM smarter_private.fn_bot_timing_read(
               GREATEST(p_since, v_from), v_from + c_slice) r;
      -- Kept only when whole and five minutes old: a hand saved as the slice
      -- ended must be in it.
      IF v_from >= p_since AND v_from + c_slice + interval '5 minutes' <= now() THEN
        INSERT INTO smarter_private.bot_timing_slices AS t
          (slice, user_id, decisions, sum_ms, sum_sq_ms, hands, playable_hands)
        SELECT v_from, x.user_id, x.decisions, x.sum_ms, x.sum_sq_ms, x.hands, x.playable_hands
          FROM jsonb_to_recordset(v_part) AS x(user_id text, decisions integer, sum_ms numeric,
                                               sum_sq_ms numeric, hands integer, playable_hands integer)
        ON CONFLICT (slice, user_id) DO NOTHING;
      END IF;
      v_live := v_live || v_part;
    END IF;
    v_hands := v_hands + v_part_hands;
    v_from := v_from - c_slice;
  END LOOP;

  WITH parts AS (
    SELECT t.user_id, t.decisions, t.sum_ms, t.sum_sq_ms, t.playable_hands
      FROM smarter_private.bot_timing_slices t
     WHERE t.slice = ANY (v_kept)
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

  DELETE FROM smarter_private.bot_timing_slices t WHERE t.slice < now() - interval '9 days';

  RETURN jsonb_build_object(
    'hands_scanned', v_hands,
    'playable_hands', v_playable,
    'decisions_sampled', v_decisions,
    'users_evaluated', v_users,
    'window_start', p_since,
    'window_end', p_until,
    'truncated', v_hands >= v_cap,
    'slices_kept', cardinality(v_kept),
    'slices_read', v_read,
    'slices_pending', v_pending,
    'suspects', v_suspects
  );
END
$fn$;

REVOKE ALL ON FUNCTION public.detect_bot_timing_v2(timestamptz, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_bot_timing_v2(timestamptz, timestamptz, integer)
  TO service_role;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.detect_bot_timing_v2(timestamp with time zone,timestamp with time zone,integer)', '5f0833bb3eb131a64594714ebf3cbef7')
  ) AS installed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'bot_timing_post_image_mismatch: % is %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure)) USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $postimage$;

DROP TABLE smarter_private.bot_timing_hours;

-- Every body executes against real hand_history rows before COMMIT and unwinds cleanly.
-- @probe-for: public.detect_bot_timing_v2
-- @probe-for: smarter_private.fn_bot_timing_read
DO $probe$
DECLARE
  v_run jsonb;
  v_rows integer;
BEGIN
  v_run := public.detect_bot_timing_v2(now() - interval '5 minutes', now(), 1);
  IF v_run->'hands_scanned' IS NULL OR v_run->'slices_pending' IS NULL THEN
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
