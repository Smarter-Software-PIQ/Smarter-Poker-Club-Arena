-- 20261231181557_a_resolved_hand_delay_warning_stays_open.sql
--
-- A hand delay warning stays open for the agents after the delay ends.
--
-- WHY (review of #15468). A small hand delay now opens as a warning: an agent reads it and the owner
-- is not paged. But a delay ends by itself, usually within minutes. When it does,
-- fn_operational_alert_resolved_twin_closes_firing marks the inbox row of every resolved warning
-- `informational`, which means there is nothing to read. The warning would have been closed before
-- anyone saw it: 824 of 908 non-critical alerts of the last 14 days went that way.
--
-- WHAT. The row of a resolved fn_ca_hand_gap_watch warning keeps investigation_status `new`, as a
-- critical one always has. Its status still becomes `resolved`. Only an agent's review closes it.
-- One case still closes by itself: a warning that was replaced by a critical alert, because the
-- critical row carries the same fault. No other alert changes.
--
-- Proof: scripts/ci/test-a-resolved-hand-delay-warning-stays-open.py runs production's own alert
-- triggers, resolves a warning and finds it.
--
-- @replaces-md5: public.fn_operational_alert_resolved_twin_closes_firing()=20dd33c7b3c0ff0a0da48cf14cc4d05b
-- @live-proof: position('HAND_DELAY_WARNING_STAYS_OPEN_20261231' in pg_get_functiondef('public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_proc constant regprocedure := 'public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure;
  v_def text := pg_get_functiondef(v_proc);
  -- In the financial-alerts and drift-incidents branch, and only the UPDATE that relabels.
  c_old constant text := $o$AND split_part(f.event_key, ':', 1) = v_aid AND f.investigation_status = 'new' AND f.id <> NEW.id
            AND f.severity IS DISTINCT FROM 'critical' FOR UPDATE SKIP LOCKED );$o$;
  c_new constant text := $n$AND split_part(f.event_key, ':', 1) = v_aid AND f.investigation_status = 'new' AND f.id <> NEW.id
            AND f.severity IS DISTINCT FROM 'critical'
            -- HAND_DELAY_WARNING_STAYS_OPEN_20261231: the delay ended, the fault is still unread.
            AND (f.alertname IS DISTINCT FROM 'fn_ca_hand_gap_watch'
                 OR COALESCE(NEW.payload #>> '{original_event,resolution}', '') LIKE 'replaced by a critical alert:%')
          FOR UPDATE SKIP LOCKED );$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '20dd33c7b3c0ff0a0da48cf14cc4d05b' THEN
    RAISE EXCEPTION 'hand-delay-warning-20261231: pre-image drift on the twin rule: %', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'hand-delay-warning-20261231: the anchor is not there exactly once';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef(v_proc)) IS DISTINCT FROM '8b63463ab97e171d609c19b50b69185c' THEN
    RAISE EXCEPTION 'hand-delay-warning-20261231: post-image mismatch on the twin rule: %', md5(pg_get_functiondef(v_proc));
  END IF;
END $edit$;

-- @probe-for: public.fn_operational_alert_resolved_twin_closes_firing
DO $probe$
DECLARE
  v_id constant text := gen_random_uuid()::text;
  v_got text;
BEGIN
  -- Three resolved warnings, in the inbox only and unwound: a hand delay, one replaced, another alert.
  INSERT INTO public.operational_alert_events(source, event_key, alertname, status, severity, payload)
  SELECT 'financial-alerts-backfill', v_id || n, a, 'firing', 'warning', '{}'::jsonb
    FROM (VALUES ('1', 'fn_ca_hand_gap_watch'), ('2', 'fn_ca_hand_gap_watch'), ('3', 'probe')) x(n, a);
  INSERT INTO public.operational_alert_events(source, event_key, alertname, status, severity, payload)
  SELECT 'financial-alerts-updates', v_id || n || ':r', a, 'resolved', 'warning',
         jsonb_build_object('original_event', jsonb_build_object('resolution', r))
    FROM (VALUES ('1', 'fn_ca_hand_gap_watch', 'back within budget'),
                 ('2', 'fn_ca_hand_gap_watch', 'replaced by a critical alert: 9 slow hands'),
                 ('3', 'probe', 'back within budget')) x(n, a, r);
  SELECT string_agg(status || '/' || investigation_status, ' ' ORDER BY event_key) INTO v_got
    FROM public.operational_alert_events
   WHERE source = 'financial-alerts-backfill' AND event_key IN (v_id || '1', v_id || '2', v_id || '3');
  IF v_got IS DISTINCT FROM 'resolved/new resolved/informational resolved/informational' THEN
    RAISE EXCEPTION 'hand-delay-warning-20261231: three resolved warnings read as %', v_got;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
