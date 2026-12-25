-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_reliability_controller_health()'::regprocedure)) = '394ec29c30a88af98e436567c47ec457' AND md5(pg_get_functiondef('public.fn_tournament_launch_lateness_metrics(integer,integer,integer,integer)'::regprocedure)) = '28cc1ed4fb168ae49339b84b3f15f927' AND md5(pg_get_functiondef('public.fn_cash_lightning_experience_rollup(integer)'::regprocedure)) = '1d347939589863d994f85431c2923039' AND to_regprocedure('public.fn_cash_lightning_stoppage_ms(timestamp with time zone,timestamp with time zone)') IS NOT NULL)
-- 20261223001325_three_monitors_stop_counting_what_is_not_a_fault.sql
--
-- THREE MONITORS STOP COUNTING WHAT IS NOT A FAULT (2026-12-22).
--
-- Three alerts fired on the platform doing exactly what it is meant to do. Each
-- one is wrong at the line that counts, so that line is changed. No threshold,
-- window or alert rule moves, and each real fault still counts.
--
-- 1. ReliabilityControllerOutboxStuck (critical, row 462625).
--    fn_reliability_controller_health counts every 'queued' notification. Since
--    20261210073140 a money escalation waits, by design, for ONE summary per
--    Chicago day from 08:00. On 2026-12-22 the summary went out at 15:57 UTC and
--    notification 1366 was created at 16:12, so it is held until tomorrow and the
--    alert reads it as stuck all day. A row is now left out only while it has
--    never been tried AND no summary may go out yet today, or today's went out
--    before the row existed. A row that failed an attempt, or that a summary
--    should have carried and did not, still counts.
--
-- 2. MttStartedLate (row 462661), every day at 19:11 UTC from 12-17 to 12-22.
--    fn_tournament_launch_lateness_metrics counts an event from 240 s past its
--    start without asking whether anybody entered. The 19:00 "Daily 25 Chip
--    Freezeout" events had 0 entrants and were cancelled by the engine at 19:30,
--    as emptyPastStartEvent.ts says they must be. fn_tournament_metrics has
--    allowed for that since the same rule; this reading now does too. An event
--    with one entrant is late from 240 s as before, and an empty one is late once
--    its own 30 minute cancel is.
--
-- 3. lightning_alerts person_experience (row 462659).
--    fn_cash_lightning_experience_rollup counts a scheduled engine break as a
--    person's wait. One wait of 410 s ended at 19:05:05.7 UTC; the last-hand
--    drain and the break ran 18:58:00 to 19:05:00.1. Without them it is 5.6 s.
--    fn_cash_lightning_stoppage_ms measures how much of a wait the platform was
--    stopped for: the two minute last-hand drain plus the break, and only for a
--    break of at most 12 minutes, the bound the MTT reading uses. A longer stop is
--    an outage and is still a wait. The recorded waited_ms is not changed.
--
-- SHAPE: one new helper, three functions edited by anchored replacement of their
-- live text, each pinned to production's preimage (read 2026-12-22) and its
-- post-image. No table, row, index, trigger or job is touched. No chips move.
--
-- UNDO: a new migration that puts the replaced lines back and drops the helper.
--
-- Native proof: scripts/ci/test-three-monitors-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('public.fn_reliability_controller_health()', '10b8321fc231b50308a14adb2f370a1c'),
      ('public.fn_tournament_launch_lateness_metrics(integer,integer,integer,integer)', '39e26a8516417c22402059a746accb1e'),
      ('public.fn_cash_lightning_experience_rollup(integer)', 'effa0aa6a3d38301dfa38045403d0a66')
    ) AS v(signature, digest)
  LOOP
    IF to_regprocedure(f.signature) IS NULL
       OR md5(pg_get_functiondef(to_regprocedure(f.signature))) IS DISTINCT FROM f.digest THEN
      RAISE EXCEPTION 'three_monitors_predecessor_changed:%', f.signature;
    END IF;
  END LOOP;
END $preimage$;

-- 1. How long the platform itself was stopped inside a wait, in milliseconds.
CREATE FUNCTION public.fn_cash_lightning_stoppage_ms(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- range_agg merges a break that is both running and already logged, so it is
  -- never subtracted twice.
  SELECT coalesce(sum(extract(epoch FROM upper(s.span) - lower(s.span))) * 1000, 0)::numeric
    FROM (
      SELECT unnest(range_agg(tstzrange(greatest(b.stop_at, p_from), least(b.go_at, p_to)))) AS span
        FROM (
          SELECT l.break_started_at - interval '2 minutes' AS stop_at, l.break_ended_at AS go_at
            FROM public.engine_maintenance_break_log l
           WHERE l.break_started_at < p_to + interval '2 minutes'
             AND l.break_ended_at > p_from
             AND l.break_ended_at <= l.break_started_at + interval '12 minutes'
          UNION ALL
          SELECT least(m.announced_at, m.break_started_at - interval '2 minutes'),
                 least(m.break_ends_at, m.break_started_at + interval '12 minutes')
            FROM public.engine_maintenance_break m
           WHERE m.break_started_at IS NOT NULL AND m.break_ends_at IS NOT NULL
             AND m.announced_at >= m.break_started_at - interval '10 minutes'
        ) b
       WHERE b.stop_at < p_to AND b.go_at > p_from AND b.stop_at < b.go_at AND p_from < p_to
    ) s;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_stoppage_ms(timestamp with time zone, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_stoppage_ms(timestamp with time zone, timestamp with time zone) TO service_role;
COMMENT ON FUNCTION public.fn_cash_lightning_stoppage_ms(timestamp with time zone, timestamp with time zone) IS
  'Milliseconds of a Lightning wait for which the platform was stopped on purpose: the two minute last-hand drain and a scheduled engine break of at most 12 minutes (20261223001325). Reporting only.';

-- 2. The three counting lines.
DO $edit$
DECLARE
  e record;
  v_def text;
  v_before text;
  v_sig regprocedure;
BEGIN
  FOR e IN
    SELECT * FROM (VALUES
      (0, 'public.fn_reliability_controller_health()', '394ec29c30a88af98e436567c47ec457',
       $o$n WHERE n.state = 'queued'),$o$,
       $n$n
           WHERE n.state = 'queued'
             -- HELD FOR THE DAILY MONEY SUMMARY IS NOT STUCK (20261223001325):
             -- never tried, and either no summary may go out yet today or
             -- today's went out before this row existed.
             AND NOT (n.attempts = 0 AND n.kind = 'escalation'
                      AND ((clock_timestamp() AT TIME ZONE 'America/Chicago')::time < time '08:00'
                           OR EXISTS (SELECT 1 FROM smarter_private.reliability_owner_money_summaries d
                                       WHERE d.summary_date = (clock_timestamp() AT TIME ZONE 'America/Chicago')::date
                                         AND n.created_at >= d.created_at)))),$n$),
      (1, 'public.fn_tournament_launch_lateness_metrics(integer,integer,integer,integer)', NULL::text,
       $o$    SELECT t.start_time,
           GREATEST($o$,
       $n$    SELECT t.id,
           COALESCE(t.current_players, 0) AS current_players,
           t.start_time,
           GREATEST($n$),
      (2, 'public.fn_tournament_launch_lateness_metrics(integer,integer,integer,integer)', '28cc1ed4fb168ae49339b84b3f15f927',
       $o$        AND c.effective_start_time < b.now_at - b.late - b.headroom AS late_waiting,$o$,
       $n$        AND c.effective_start_time < b.now_at - b.late - b.headroom
        -- NOBODY ENTERED, NOBODY IS WAITING (20261223001325): the engine cancels
        -- an empty event 30 minutes after its start (emptyPastStartEvent.ts), so
        -- it is late only once that cancel is, as in fn_tournament_metrics.
        AND (c.current_players <> 0
             OR EXISTS (SELECT 1 FROM public.tournament_players tp
                         WHERE tp.tournament_id = c.id
                           AND tp.status IN ('registered','playing'))
             OR c.effective_start_time < b.now_at - b.late - b.headroom - interval '30 minutes') AS late_waiting,$n$),
      (3, 'public.fn_cash_lightning_experience_rollup(integer)', NULL::text,
       $o$      SELECT count(*) FILTER (WHERE coalesce(ps.first_hand_at, least(coalesce(ps.exited_at, clock_timestamp()), clock_timestamp()))
                                    - ps.entered_at > interval '60 seconds')::integer,
             max(extract(epoch FROM (coalesce(ps.first_hand_at, least(coalesce(ps.exited_at, clock_timestamp()), clock_timestamp()))
                                     - ps.entered_at)))::numeric(10,1),$o$,
       $n$      -- OUR OWN BREAK IS NOT A WAIT (20261223001325): fn_cash_lightning_stoppage_ms.
      SELECT count(*) FILTER (WHERE w.first_ms > 60000)::integer,
             (max(w.first_ms) / 1000)::numeric(10,1),$n$),
      (4, 'public.fn_cash_lightning_experience_rollup(integer)', NULL::text,
       $o$        FROM public.cash_lightning_person_session ps
       WHERE ps.game_id = r.game_id AND ps.entered_at >= clock_timestamp() - interval '60 minutes';$o$,
       $n$        FROM public.cash_lightning_person_session ps
       CROSS JOIN LATERAL (
         SELECT coalesce(ps.first_hand_at, least(coalesce(ps.exited_at, clock_timestamp()), clock_timestamp())) AS until_at
       ) u
       CROSS JOIN LATERAL (
         SELECT extract(epoch FROM (u.until_at - ps.entered_at)) * 1000
                - public.fn_cash_lightning_stoppage_ms(ps.entered_at, u.until_at) AS first_ms
       ) w
       WHERE ps.game_id = r.game_id AND ps.entered_at >= clock_timestamp() - interval '60 minutes';$n$),
      (5, 'public.fn_cash_lightning_experience_rollup(integer)', '1d347939589863d994f85431c2923039',
       $o$(percentile_cont(0.95) WITHIN GROUP (ORDER BY ph.waited_ms))::numeric(12,0)$o$,
       $n$(percentile_cont(0.95) WITHIN GROUP (ORDER BY CASE WHEN ph.waited_ms > 10000
                THEN ph.waited_ms - public.fn_cash_lightning_stoppage_ms(
                       ph.formed_at - ph.waited_ms * interval '1 millisecond', ph.formed_at)
                ELSE ph.waited_ms END))::numeric(12,0)$n$)
    ) AS v(ord, signature, post_digest, old_text, new_text)
    ORDER BY ord
  LOOP
    v_sig := e.signature::regprocedure;
    v_def := pg_get_functiondef(v_sig);
    IF (length(v_def) - length(replace(v_def, e.old_text, ''))) / length(e.old_text) <> 1 THEN
      RAISE EXCEPTION 'three_monitors_anchor_refused:% (%)', e.signature, e.ord;
    END IF;
    SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile,
                     array_to_string(p.proconfig, ','), array_to_string(p.proacl, ','))
      INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
    EXECUTE replace(v_def, e.old_text, e.new_text);
    IF (SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile,
                         array_to_string(p.proconfig, ','), array_to_string(p.proacl, ','))
          FROM pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'three_monitors_security_changed:%', e.signature;
    END IF;
    IF e.post_digest IS NOT NULL
       AND md5(pg_get_functiondef(v_sig)) IS DISTINCT FROM e.post_digest THEN
      RAISE EXCEPTION 'three_monitors_postimage_refused:%', e.signature;
    END IF;
  END LOOP;
END $edit$;

-- 3. Every changed or new function runs once before COMMIT, and is undone.
-- @probe-for: public.fn_reliability_controller_health
DO $probe$
BEGIN
  PERFORM * FROM public.fn_reliability_controller_health();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_tournament_launch_lateness_metrics
DO $probe$
BEGIN
  PERFORM * FROM public.fn_tournament_launch_lateness_metrics(240, 120, 15, 2);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_lightning_stoppage_ms
DO $probe$
BEGIN
  IF public.fn_cash_lightning_stoppage_ms('2000-01-01 00:00+00', '2000-01-01 01:00+00') <> 0 THEN
    RAISE EXCEPTION 'probe expected no stoppage in 2000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_lightning_experience_rollup
DO $probe$
BEGIN
  PERFORM public.fn_cash_lightning_experience_rollup(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
