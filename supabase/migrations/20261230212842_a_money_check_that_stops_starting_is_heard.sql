-- 20261230212842_a_money_check_that_stops_starting_is_heard.sql
--
-- WHAT WAS WRONG. Three faults in the watch over the money checks (2026-12-30):
--  1. fn_ca_cron_failure_watch joins cron.job to its runs, so it hears a job
--     that FAILS. A job that no longer STARTS has no runs and is invisible.
--  2. fn_ca_guard_integrity_check hears a guard job that is removed or switched
--     off, but only one on ca_guard_inventory. The rake and jackpot audit, the
--     rake attribution audit, Spin and tournament conservation, and the job that
--     carries the promo unlock recount (the check behind the false 7.44 chip
--     drift) were not on that list.
-- Its alert also could never close, because the check recorded no run.
--
--  3. fn_ca_resolve_cleared_incidents says it closes after two runs that did
--     not report a finding, and closed after one: a detector records its run
--     after it files the finding, so the failing run counted as the first clean
--     one. Every detector on its list was affected, money criticals included.
--
-- WHAT THIS CHANGES. The existing hourly guard check also reads each guard job's
-- last start and calls it stopped after several missed turns of its own
-- schedule. Twenty-one money jobs join the list. Two clean runs close what the
-- check raised, and the run that raised a finding is no longer one of them. No
-- new job, table, watcher or repair is added, and nothing here reads or writes a
-- balance. Over the 30 days before this, 14 of 23 incidents the function closed
-- had one clean run behind them, and 5 of those were raised again within 3 hours.
--
-- MEASURED on production 2026-12-30 before writing this: every listed job was
-- inside its limit, and over seven days the longest gap was 2 h for an hourly
-- job (limit 3 h), 6 h for a six-hourly one (13 h) and 32 h for a daily one
-- (49 h), so the new rule would have raised nothing.
--
-- @replaces-md5: public.fn_ca_guard_integrity_check()=47d3797e0ebbcc929fa5aa613e195020
-- @replaces-md5: public.fn_ca_resolve_cleared_incidents()=20bc2bc04ca4ad4940a5d731cb9bf6f5
-- @live-proof: position('v_silent' in pg_get_functiondef('public.fn_ca_guard_integrity_check()'::regprocedure)) > 0 AND position('fn_ca_guard_integrity_check' in pg_get_functiondef('public.fn_ca_resolve_cleared_incidents()'::regprocedure)) > 0 AND (SELECT count(*) FROM public.ca_guard_inventory WHERE kind = 'cron' AND active AND object_a = 'promo-principal-product-expiry') = 1

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_guard_integrity_check()
 RETURNS TABLE(kind text, object_a text, object_b text, ok boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  g RECORD; v_ok boolean; v_missing int := 0; v_detail jsonb := '[]'::jsonb;
  v_silent text[];
BEGIN
  /* A GUARD JOB THAT STOPS STARTING IS A DROPPED GUARD (2026-12-30).
     fn_ca_cron_failure_watch reads runs, so a job with no runs is invisible to
     it. The limit comes from the job's own schedule: several missed turns, never
     one. Weekly and monthly jobs are left out: run history is kept seven days. A job
     with no history is silent only when a job created after it has been running
     for longer than that limit, so a new job is never called silent. */
  WITH runs AS (
    SELECT d.jobid, min(d.start_time) AS first_start, max(d.start_time) AS last_start
      FROM cron.job_run_details d
     WHERE d.start_time > now() - interval '4 days'
     GROUP BY d.jobid
  ), due AS (
    SELECT j.jobid, j.jobname::text AS jobname,
           CASE WHEN split_part(j.schedule, ' ', 3) <> '*' OR split_part(j.schedule, ' ', 4) <> '*'
                  OR split_part(j.schedule, ' ', 5) <> '*' THEN NULL
                WHEN split_part(j.schedule, ' ', 2) = '*' THEN interval '3 hours'
                WHEN split_part(j.schedule, ' ', 2) ~ '^\*/[0-9]+$'
                  THEN make_interval(hours => 2 * substr(split_part(j.schedule, ' ', 2), 3)::int + 1)
                ELSE interval '49 hours' END AS quiet_for
      FROM cron.job j
     WHERE j.active
  )
  SELECT COALESCE(array_agg(d.jobname), '{}') INTO v_silent
    FROM due d LEFT JOIN runs r ON r.jobid = d.jobid
   WHERE d.quiet_for IS NOT NULL
     AND COALESCE(r.last_start <= now() - d.quiet_for,
           EXISTS (SELECT 1 FROM runs later
                    WHERE later.jobid > d.jobid AND later.first_start <= now() - d.quiet_for));

  FOR g IN SELECT * FROM public.ca_guard_inventory WHERE active LOOP
    v_ok := CASE g.kind
      WHEN 'trigger' THEN EXISTS (
        SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
         WHERE t.tgname = g.object_a AND c.relname = g.object_b
           AND NOT t.tgisinternal AND t.tgenabled <> 'D')
      WHEN 'cron' THEN EXISTS (
        SELECT 1 FROM cron.job j WHERE j.jobname = g.object_a AND j.active)
        AND NOT (g.object_a = ANY (v_silent))
      WHEN 'constraint' THEN EXISTS (
        SELECT 1 FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid
         WHERE x.conname = g.object_a AND c.relname = g.object_b)
      WHEN 'index' THEN EXISTS (
        SELECT 1 FROM pg_indexes i
         WHERE i.indexname = g.object_a AND i.schemaname = 'public')
        OR EXISTS (SELECT 1 FROM pg_constraint x WHERE x.conname = g.object_a)
      WHEN 'function' THEN EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = g.object_a)
      WHEN 'revoked_dml' THEN NOT EXISTS (
        SELECT 1 FROM information_schema.role_table_grants r
         WHERE r.table_schema = 'public' AND r.table_name = g.object_a
           AND r.grantee IN ('anon','authenticated')
           AND r.privilege_type IN ('INSERT','UPDATE','DELETE'))
      ELSE false END;

    IF NOT v_ok THEN
      v_missing := v_missing + 1;
      v_detail := v_detail || jsonb_build_object('kind', g.kind, 'a', g.object_a, 'b', g.object_b,
        'why', CASE WHEN g.kind = 'cron' AND g.object_a = ANY (v_silent)
                    THEN 'scheduled but no longer starting' ELSE 'missing or disabled' END);
    END IF;
    kind := g.kind; object_a := g.object_a; object_b := g.object_b; ok := v_ok;
    RETURN NEXT;
  END LOOP;

  IF v_missing > 0 THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_guard_integrity_check', 'unauthorized_adjustment', 'critical',
      'guard-missing:' || CURRENT_DATE::text,
      0, NULL, NULL, 'ledger', 'ca_guard_inventory', NULL, NULL, NULL, NULL, NULL,
      NULL, NULL, NULL, NULL,
      v_missing || ' zero-drift guard(s) are MISSING, disabled or no longer starting - a protection was dropped',
      false, jsonb_build_object('missing', v_detail));
  END IF;

  -- This check reads the whole inventory, so two clean runs close what it raised.
  INSERT INTO public.ca_detector_runs (detector, detail)
  VALUES ('fn_ca_guard_integrity_check', jsonb_build_object('missing', v_missing));
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_resolve_cleared_incidents()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '120s'
AS $function$
DECLARE
  d          record;
  v_second   timestamptz;
  v_raised   timestamptz;
  v_last     timestamptz;
  v_closed   int := 0;
  v_total    int := 0;
  v_out      jsonb := '[]'::jsonb;
  v_actor    uuid := '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid;
BEGIN
  /* WHAT MAY BE ON THIS LIST. Only a detector whose raise condition looks
     at the whole standing state, so that not raising a finding means the
     finding is gone. fn_ca_quick_reconcile is deliberately absent: it looks
     at a ten minute window, so its silence means the window moved on, not
     that anything was fixed, and auto-closing its criticals would bury real
     unanswered money.
     fn_ca_money_rpc_drift joined on 2026-09-11: it reads every row of
     pg_proc on every run, so a name it stops reporting is registered or
     gone. Before it recorded a run, a dropped function left an incident
     open forever.
     2026-09-20: these closures now stamp closure_basis='verified_remeasured'.
     THIS is the branch that earned the word "verified" - a detector ran twice
     and did not report the finding either time. The escalation tick's
     silence-based retirement is a different outcome and is recorded as
     'aged_out_unverified'; the two must never be read as the same thing.
     2026-12-30: THE RUN THAT RAISED IT IS NOT A CLEAN RUN. A detector files
     its finding at its transaction's start and records its run at the end, so
     that run is newer than the finding it made. Reading "older than the
     second newest run" therefore counted the failing run as clean and closed
     after one. A finding must be older than the THIRD newest run: that one may
     be the run that raised it, and the two after it did not. */
  FOR d IN SELECT unnest(ARRAY['fn_ca_conservation_sweep','fn_ca_ratchet_watch','fn_bbj_reconcile','fn_ca_money_rpc_drift','fn_ca_cron_failure_watch','fn_ca_guard_integrity_check']) AS detector
  LOOP
    SELECT ran_at INTO v_last
      FROM public.ca_detector_runs WHERE detector = d.detector
     ORDER BY ran_at DESC LIMIT 1;
    SELECT ran_at INTO v_second
      FROM public.ca_detector_runs WHERE detector = d.detector
     ORDER BY ran_at DESC OFFSET 1 LIMIT 1;
    SELECT ran_at INTO v_raised
      FROM public.ca_detector_runs WHERE detector = d.detector
     ORDER BY ran_at DESC OFFSET 2 LIMIT 1;

    IF v_raised IS NULL THEN
      v_out := v_out || jsonb_build_object('detector', d.detector,
                 'closed', 0, 'why', 'fewer than three recorded runs so far');
      CONTINUE;
    END IF;

    UPDATE public.ca_drift_incidents i
       SET status         = 'resolved',
           closure_basis  = 'verified_remeasured',
           resolved_at    = now(),
           resolved_by    = v_actor,
           root_cause     = 'the measurement that raised this stopped reporting it: '
                         || d.detector || ' completed at ' || v_second::text
                         || ' and again at ' || v_last::text
                         || ' without raising it either time, so the condition it '
                         || 'found no longer holds. Closed by the same measurement '
                         || 'that opened it, never by assumption.',
           correction_ref = 'verified: ' || d.detector || ' ran twice without re-raising this, '
                         || 'most recently at ' || v_last::text,
           resolution     = 'no chips moved to close this. The detector re-measured and '
                         || 'found nothing; if the condition returns, the next run raises '
                         || 'it again with a fresh incident.'
     WHERE i.resolved_at IS NULL
       AND i.source LIKE d.detector || '%'
       AND i.created_at < v_raised
       AND i.last_seen_at < v_raised
       AND (i.source<>'fn_ca_conservation_sweep:fn_union_governance_check'
         OR (NOT (COALESCE(i.metadata->'rows','[]'::jsonb) @> '[{"invariant":"union_eco_not_recorded"}]'::jsonb)
             AND NOT (i.metadata ? 'eco_obligations'))
         OR public.fn_ca_governance_eco_proven(i.metadata));
    GET DIAGNOSTICS v_closed = ROW_COUNT;
    v_total := v_total + v_closed;
    v_out := v_out || jsonb_build_object('detector', d.detector, 'closed', v_closed,
               'clean_since', v_second, 'last_run', v_last);
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'closed', v_total, 'detectors', v_out);
END;
$function$;

-- Keep the existing caller boundary on a clean database too.
REVOKE ALL ON FUNCTION public.fn_ca_guard_integrity_check() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_guard_integrity_check() TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_resolve_cleared_incidents() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_resolve_cleared_incidents() TO service_role;

-- Only jobs that exist and run today. The list is checked against cron.job here
-- so a misspelled or retired name can never become a standing false alarm.
INSERT INTO public.ca_guard_inventory (kind, object_a, note, active)
SELECT 'cron', w.jobname, w.note, true
  FROM (VALUES
    ('rake-bbj-invariant-audit-hourly', 'cash rake and jackpot invariants, every hand'),
    ('rake-attribution-drift-audit-hourly', 'each player''s rake credit against the hand'),
    ('rake-law-adherence-hourly', 'rake charged against the rake law'),
    ('rake-law-wide-daily', 'rake law over a full day'),
    ('ca-promo-profit-hourly-sweep', 'promo fee progress and settlement'),
    ('promo-principal-product-expiry', 'carries the hourly promo unlock recount and leak audit'),
    ('spin_chip_conservation_hourly', 'Spin chips in against chips out'),
    ('tournament_rake_settlement_check_hourly', 'tournament fees settled against fees charged'),
    ('tourney_money_conservation_hourly', 'tournament money in against money out'),
    ('tourney_money_conservation_deep_daily', 'tournament money, 45 days'),
    ('ca-tournament-conservation-10m', 'tournament conservation confirmation'),
    ('ca-cash-pot-conservation-hourly', 'pot = rake + jackpot + awarded'),
    ('ca-payout-guarantee-check-hourly', 'paid places and guarantees'),
    ('ca-uncollected-entry-check-hourly', 'seats with no entry paid'),
    ('ca-results-without-a-hand-6h', 'results no hand produced'),
    ('reconcile-ledger-integrity-6h', 'balances against the ledger'),
    ('ca-ledger-replay-nightly', 'balances replayed from the ledger'),
    ('ca-money-tripwire-5m', 'money moved without its ledger row'),
    ('ca-escalate-reconcile-criticals-hourly', 'reconcile criticals reach the incident board'),
    ('union-integrity-sweep', 'union treasury and member club books'),
    ('ungated-money-rpc-check', 'money functions reachable without a gate')
  ) w(jobname, note)
 WHERE EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = w.jobname AND j.active)
   AND NOT EXISTS (SELECT 1 FROM public.ca_guard_inventory i WHERE i.kind = 'cron' AND i.object_a = w.jobname);

-- @probe-for: public.fn_ca_guard_integrity_check
DO $probe$
BEGIN
  PERFORM public.fn_ca_guard_integrity_check();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_resolve_cleared_incidents
DO $probe$
BEGIN
  PERFORM public.fn_ca_resolve_cleared_incidents();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
