-- 20261231160904_a_hand_delay_pages_on_enough_slow_hands.sql
--
-- A hand delay is critical, and pages, only when enough hands were slow.
--
-- WHY (alert 466578, December 31 2026, 6:19 AM Chicago). The watch asks whether the p95 of the
-- unintended gap is over the 250 ms budget in three 5-minute windows running. A p95 over the
-- budget only says that more than 1 hand in 20 was slow. With 37, 40 and 39 hands, 7 slow ones
-- were enough (6.0%, latest p95 254 ms), which is what chance alone gives when 1 in 20 is slow.
--
-- WHAT. The same three windows still open the alert and the budget stays 250 ms. Over those 15
-- minutes the alert is critical only when the slow hands are at least five AND more than chance
-- gives at 1 in 20 (one-sided 90% bound: 5% of the hands + 1.2816 x sqrt(hands x 0.05 x 0.95)),
-- OR when any single hand was held for 8 seconds or longer: one badly stalled table is never small.
-- Below that it opens as a WARNING: the agents still get it, with the table and the slowest phase,
-- and the owner is not paged. That matters: the 6:19 AM fault was real (one table was held 3
-- seconds, see #15455), so it must stay on record. When a warning grows into a proven delay it
-- closes and one critical alert opens in its place, in the same pass.
--
-- WHY 8 SECONDS. In December the slowest hand of an incident that stayed small was 7.9 s (December 17
-- 05:55Z). The next ones, 8.2, 8.8 and 13.5 s (December 15, 1 and 17), are stalls a player notices.
-- The history kept a p95 and a p99 but not the slowest hand, which a big shape hides, so
-- ca_hand_gap_watch_history gains unintended_max_ms. A window from before this install has only its p99.
--
-- REPLAY of ca_hand_gap_watch_history, December 1 to 31, read only: 525 breaches in 35 incidents.
-- 509 breaches are critical and 16 are warnings. 32 incidents are critical from their first breach,
-- so no page comes later than before. The three that stay warnings are December 17 05:55Z (3 slow
-- hands of 55, 7.9 s at most), December 30 02:00Z (3 of 20, 0.8 s) and this one (7 of 116, 3.2 s).
-- scripts/ci/test-hand-delay-needs-enough-slow-hands.py replays all 35.
--
-- @replaces-md5: public.fn_ca_hand_gap_watch(timestamp with time zone)=fcf6386896a96d0ad8d03f56d6812ac0
-- @live-proof: position('ENOUGH_SLOW_HANDS_20261231' in pg_get_functiondef('public.fn_ca_hand_gap_watch(timestamp with time zone)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_hand_gap_watch_history ADD COLUMN IF NOT EXISTS unintended_max_ms integer;
COMMENT ON COLUMN public.ca_hand_gap_watch_history.unintended_max_ms IS
  'The slowest hand of the window: milliseconds beyond the beats it was owed. NULL before 20261231160904.';

DO $edit$
DECLARE
  v_proc constant regprocedure := 'public.fn_ca_hand_gap_watch(timestamp with time zone)'::regprocedure;
  v_def text := pg_get_functiondef(v_proc);
  v_edit text[];
  c_edits constant text[] := ARRAY[
    ARRAY[$o$  r record;
  res record;
BEGIN$o$, $n$  r record;
  res record;
  -- ENOUGH_SLOW_HANDS_20261231: how many slow hands in 15 minutes prove a delay.
  c_min_slow constant int := 5;
  -- And one hand held this long is a stall by itself, however few there were.
  c_stall_ms constant int := 8000;
  v_hands_15m int; v_slow_15m int; v_slow_needed int; v_slowest_ms int; v_severity text;
BEGIN$n$],
    ARRAY[$o$            after_bust_and_seat_move_over_budget, neither_unintended_p95_ms)
    VALUES$o$, $n$            after_bust_and_seat_move_over_budget, neither_unintended_p95_ms, unintended_max_ms)
    VALUES$n$],
    ARRAY[$o$            r.after_bust_and_seat_move_over_budget, r.neither_unintended_p95_ms)
    ON CONFLICT$o$, $n$            r.after_bust_and_seat_move_over_budget, r.neither_unintended_p95_ms, r.unintended_max_ms)
    ON CONFLICT$n$],
    ARRAY[$o$           prev1.over_budget AS prev1_over,$o$, $n$           greatest(cur.unintended_max_ms, prev1.unintended_max_ms, prev2.unintended_max_ms,
                    cur.unintended_p99_ms, prev1.unintended_p99_ms, prev2.unintended_p99_ms) AS slowest_ms,
           prev1.over_budget AS prev1_over,$n$],
    ARRAY[$o$    v_breaching := v_breaching + 1;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.financial_alerts fa
                           WHERE fa.source = c_source AND NOT fa.resolved
                             AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape);
$o$, $n$    v_breaching := v_breaching + 1;
    -- A p95 over the budget says only that more than 1 hand in 20 was slow. It is a proven
    -- delay (critical) when at least c_min_slow hands were, and more than chance gives at
    -- 1 in 20 (one-sided 90% bound), or when one hand was held for c_stall_ms or longer.
    -- Otherwise it is a warning, for the agents only.
    v_hands_15m := r.hands + r.prev1_hands + r.prev2_hands;
    v_slow_15m := COALESCE(r.over_budget, 0) + COALESCE(r.prev1_over, 0) + COALESCE(r.prev2_over, 0);
    v_slow_needed := greatest(c_min_slow,
      ceil(v_hands_15m * 0.05 + 1.2816 * sqrt(v_hands_15m * 0.05 * 0.95)))::int;
    v_slowest_ms := r.slowest_ms;
    v_severity := CASE WHEN v_slow_15m >= v_slow_needed OR v_slowest_ms >= c_stall_ms THEN 'critical' ELSE 'warning' END;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.financial_alerts fa
                           WHERE fa.source = c_source AND NOT fa.resolved
                             AND (fa.severity = 'critical' OR v_severity = 'warning')
                             AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape);
    -- The warning is replaced by the critical alert opened below: one open alert, one page.
    UPDATE public.financial_alerts fa
       SET resolved = true, resolved_at = now(),
           resolution = 'replaced by a critical alert: ' || v_slow_15m || ' slow hands of '
                        || v_hands_15m || ' in 15 minutes, the slowest ' || COALESCE(v_slowest_ms::text, '?')
                        || ' ms, for ' || r.kind || ' ' || r.shape
     WHERE fa.source = c_source AND NOT fa.resolved
       AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape;
$n$],
    ARRAY[$o$    VALUES ('critical', c_source,$o$, $n$    VALUES (v_severity, c_source,$n$],
    ARRAY[$o$              'budget_ms', r.budget_ms,
              'previous_window_p95_ms'$o$, $n$              'budget_ms', r.budget_ms,
              'hands_15m', v_hands_15m, 'slow_hands_15m', v_slow_15m, 'slow_hands_needed', v_slow_needed,
              'slowest_hand_ms_15m', v_slowest_ms, 'stall_ms', c_stall_ms,
              'previous_window_p95_ms'$n$]];
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'fcf6386896a96d0ad8d03f56d6812ac0' THEN
    RAISE EXCEPTION 'enough-slow-hands-20261231: pre-image drift on fn_ca_hand_gap_watch: %', md5(v_def);
  END IF;
  FOREACH v_edit SLICE 1 IN ARRAY c_edits LOOP
    IF (length(v_def) - length(replace(v_def, v_edit[1], ''))) / length(v_edit[1]) <> 1 THEN
      RAISE EXCEPTION 'enough-slow-hands-20261231: an anchor is not there exactly once: %', left(v_edit[1], 60);
    END IF;
    v_def := replace(v_def, v_edit[1], v_edit[2]);
  END LOOP;
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_proc)) IS DISTINCT FROM '6429cb394a34c93aa2536426f8c0d99b' THEN
    RAISE EXCEPTION 'enough-slow-hands-20261231: post-image mismatch on fn_ca_hand_gap_watch: %', md5(pg_get_functiondef(v_proc));
  END IF;
END $edit$;

REVOKE ALL ON FUNCTION public.fn_ca_hand_gap_watch(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_gap_watch(timestamptz) TO service_role;

-- @probe-for: public.fn_ca_hand_gap_watch
DO $probe$
DECLARE
  v_got text;
BEGIN
  -- The 6:19 AM page, replayed in 2020 and unwound. It opens as a warning, so nobody is paged.
  INSERT INTO public.ca_hand_gap_watch_history
         (window_end, window_minutes, kind, shape, graded, hands, unintended_p95_ms, over_budget, budget_ms)
  VALUES ('2020-01-01 12:05+00', 5, 'cash', 'probe', true, 37, 503, 2, 250),
         ('2020-01-01 12:10+00', 5, 'cash', 'probe', true, 40, 2529, 3, 250),
         ('2020-01-01 12:15+00', 5, 'cash', 'probe', true, 39, 254, 2, 250);
  PERFORM public.fn_ca_hand_gap_watch('2020-01-01 12:19+00');
  -- And one hand held for 8 seconds in the first of three small windows: critical.
  INSERT INTO public.ca_hand_gap_watch_history
         (window_end, window_minutes, kind, shape, graded, hands, unintended_p95_ms, over_budget, budget_ms, unintended_max_ms)
  SELECT window_end, 5, 'cash', 'probe2', true, hands, unintended_p95_ms, over_budget, budget_ms,
         CASE WHEN window_end = '2020-01-01 12:05+00' THEN 8000 END
    FROM public.ca_hand_gap_watch_history WHERE shape = 'probe' AND window_end BETWEEN '2020-01-01 12:05+00' AND '2020-01-01 12:15+00';
  PERFORM public.fn_ca_hand_gap_watch('2020-01-01 12:19+00');
  SELECT string_agg(concat_ws(' ', severity, context->>'slow_hands_15m', context->>'hands_15m', context->>'slow_hands_needed', context->>'slowest_hand_ms_15m'), ';' ORDER BY context->>'shape')
    INTO v_got FROM public.financial_alerts
   WHERE source = 'fn_ca_hand_gap_watch' AND NOT resolved AND context->>'shape' LIKE 'probe%';
  IF v_got IS DISTINCT FROM 'warning 7 116 9;critical 7 116 9 8000' THEN
    RAISE EXCEPTION 'enough-slow-hands-20261231: the 6:19 AM page, and the same with a stall, read as %', v_got;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
