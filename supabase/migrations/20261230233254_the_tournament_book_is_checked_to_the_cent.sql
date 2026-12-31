-- The hourly and daily jobs pass a tolerance of 1.00, so a tournament that kept
-- or overpaid up to one chip was never named. The books it reads are in cents and
-- have been exact: 3,986 finished events over the 45 days to 2026-12-30, no
-- difference at all. A caller's tolerance can no longer hide a cent.
-- @replaces-md5: public.fn_tournament_money_conservation(integer,numeric,integer)=1a0bc1bd70d39192e13fa7fb946a7103
-- @live-proof: position('LEAST(GREATEST(p_tolerance, 0), 0.004)' in pg_get_functiondef('public.fn_tournament_money_conservation(integer,numeric,integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
CREATE OR REPLACE FUNCTION public.fn_tournament_money_conservation(p_since_days integer DEFAULT 7, p_tolerance numeric DEFAULT 0.05, p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row       record;
  v_flagged   integer := 0;
  v_scanned   integer := 0;
  v_reported  integer := 0;
  v_resolved  integer := 0;
  v_retained  numeric := 0;
  v_unfunded  numeric := 0;
  v_worst     numeric := 0;
  v_delta     numeric;
  v_ins       integer;
  v_tol       numeric := LEAST(GREATEST(p_tolerance, 0), 0.004);  -- never as much as a cent (2026-12-30)
  v_days      integer := GREATEST(p_since_days, 1);
  v_cap       integer := GREATEST(p_limit, 1);
  v_started   timestamptz := clock_timestamp();
BEGIN
  ---------------------------------------------------------------------------
  -- Pass 1: auto-resolve open alerts that have come back inside tolerance.
  -- Unchanged from the original.
  ---------------------------------------------------------------------------
  FOR v_row IN
    SELECT fa.id, (fa.context->>'tournament_id')::uuid AS tid
      FROM public.financial_alerts fa
     WHERE fa.source = 'fn_tournament_money_conservation'
       AND fa.resolved IS NOT TRUE
       AND fa.context->>'tournament_id' IS NOT NULL
     ORDER BY fa.created_at ASC
     LIMIT 1000
  LOOP
    v_delta := public.fn_tournament_conservation_delta(v_row.tid);
    IF v_delta IS NOT NULL AND abs(v_delta) <= v_tol THEN
      UPDATE public.financial_alerts
         SET resolved = true, resolved_at = now()
       WHERE id = v_row.id;
      v_resolved := v_resolved + 1;
    END IF;
  END LOOP;

  ---------------------------------------------------------------------------
  -- Pass 2: scan the FULL p_since_days window. No LIMIT here -- that was the
  -- defect. Deltas are computed once in the CTE and the offenders are visited
  -- worst-first so that a report truncated by p_limit is still the top of the
  -- problem.
  --
  -- SATELLITES ARE IN THE SCAN NOW (2026-09-02, Phase 4). They were excluded
  -- because they could never balance, which is circular: they could never
  -- balance only because the seat a satellite pays was invisible to the delta.
  -- 'spin' stays out - its pool is funded by the Reserve Pool rather than by
  -- its own collections, and it has its own check.
  ---------------------------------------------------------------------------
  FOR v_row IN
    WITH scan AS (
      -- ONE READ FOR THE WHOLE WINDOW (2026-10-03). The scalar ran once per
      -- event: 143,479 events over 45 days, about 4 ms each, so the deep
      -- daily pass was cancelled at its budget on 3 of its last 4 nights and
      -- returned no verdict. fn_tournament_conservation_deltas is the same
      -- arithmetic summed once per table; it matched the scalar on every one
      -- of 143,543 production events and reads all 45 days in about 24 s.
      SELECT d.id, d.name, d.variant, d.ended_at, d.delta
        FROM public.fn_tournament_conservation_deltas(
               now() - make_interval(days => v_days),
               now() - interval '30 minutes') d
    )
    SELECT s.id, s.name, s.variant, s.delta
      FROM scan s
     ORDER BY abs(s.delta) DESC NULLS LAST, s.ended_at DESC
  LOOP
    v_scanned := v_scanned + 1;
    v_delta := v_row.delta;

    IF v_delta IS NULL OR abs(v_delta) <= v_tol THEN CONTINUE; END IF;

    IF v_delta > 0 THEN v_retained := v_retained + v_delta;
    ELSE                v_unfunded := v_unfunded - v_delta; END IF;
    v_flagged := v_flagged + 1;
    v_worst := GREATEST(v_worst, abs(v_delta));

    -- p_limit caps how many NEW alerts one run may raise. Detection above is
    -- already complete and unconditional; this only throttles the write side.
    IF v_reported < v_cap THEN
      INSERT INTO public.financial_alerts (severity, source, message, context)
      SELECT 'warning', 'fn_tournament_money_conservation',
             CASE WHEN v_delta > 0
                  THEN 'Tournament retained money it never paid out: '
                  ELSE 'Tournament paid out money it never collected: ' END
               || COALESCE(v_row.name, v_row.id::text),
             jsonb_build_object('tournament_id', v_row.id, 'variant', v_row.variant,
                                'delta', v_delta)
       WHERE NOT EXISTS (
         SELECT 1 FROM public.financial_alerts
          WHERE source = 'fn_tournament_money_conservation'
            AND resolved IS NOT TRUE
            AND context->>'tournament_id' = v_row.id::text);
      GET DIAGNOSTICS v_ins = ROW_COUNT;
      v_reported := v_reported + v_ins;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok',               (v_flagged = 0),
    'check_ran',        true,
    'scanned',          v_scanned,
    'flagged',          v_flagged,
    'reported',         v_reported,
    'report_truncated', (v_reported >= v_cap AND v_flagged > v_reported),
    'window_days',      v_days,
    'tolerance',        v_tol,
    'report_limit',     v_cap,
    'auto_resolved',    v_resolved,
    'retained_chips',   round(v_retained, 2),
    'unfunded_chips',   round(v_unfunded, 2),
    'worst_abs_delta',  round(v_worst, 2),
    'duration_ms',      round(extract(epoch FROM clock_timestamp() - v_started) * 1000)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_tournament_money_conservation(integer,numeric,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_tournament_money_conservation(integer,numeric,integer) TO service_role;
-- @probe-exempt: public.fn_tournament_money_conservation reads days of events and measured 8.3 to 24.9 s cold, past the install budget; tests/unit/plantedErrorsTournamentBook.pg.test.ts runs this exact body
COMMIT;
