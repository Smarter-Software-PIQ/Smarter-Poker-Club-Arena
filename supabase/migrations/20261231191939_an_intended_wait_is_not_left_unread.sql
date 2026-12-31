-- 20261231191939_an_intended_wait_is_not_left_unread.sql
--
-- A hand delay warning that was only an intended wait is not left for an agent to read.
--
-- WHY (review of #15468). 20261231181557 keeps every resolved fn_ca_hand_gap_watch warning unread until an
-- agent has reviewed it. One kind was reviewed already: smarter_private.reliability_runbook_hand_gap_classification
-- looks at every slow hand of the alert, and resolves it only when each one was a wait the rules owe
-- (hand for hand, a bounty reveal, a break, a rebuy). There is no fault left to read.
--
-- WHAT. In the same condition, such a warning becomes `informational` when it resolves, as it did before.
-- It is known by the words that runbook writes into the resolution. Every other resolved hand delay
-- warning still waits for an agent, and a critical alert still waits whoever resolved it.
--
-- Proof: scripts/ci/test-a-resolved-hand-delay-warning-stays-open.py.
--
-- @replaces-md5: public.fn_operational_alert_resolved_twin_closes_firing()=8b63463ab97e171d609c19b50b69185c
-- @live-proof: position('AN_INTENDED_WAIT_IS_READ_20261231' in pg_get_functiondef('public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_proc constant regprocedure := 'public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure;
  v_def text := pg_get_functiondef(v_proc);
  c_old constant text := $o$LIKE 'replaced by a critical alert:%')$o$;
  c_new constant text := $n$LIKE 'replaced by a critical alert:%'
                 -- AN_INTENDED_WAIT_IS_READ_20261231: the runbook classified every slow hand of it.
                 OR COALESCE(NEW.payload #>> '{original_event,resolution}', '')
                    LIKE 'reliability runbook hand_gap_classification: every slow hand %was an intended wait%')$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '8b63463ab97e171d609c19b50b69185c' THEN
    RAISE EXCEPTION 'intended-wait-20261231: pre-image drift on the twin rule: %', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'intended-wait-20261231: the anchor is not there exactly once';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef(v_proc)) IS DISTINCT FROM 'ce4501a68e6fadc0357293d175d129d0' THEN
    RAISE EXCEPTION 'intended-wait-20261231: post-image mismatch on the twin rule: %', md5(pg_get_functiondef(v_proc));
  END IF;
END $edit$;

-- @probe-for: public.fn_operational_alert_resolved_twin_closes_firing
DO $probe$
DECLARE
  v_id constant text := gen_random_uuid()::text;
  v_got text;
BEGIN
  -- Two resolved hand delay warnings, in the inbox only and unwound: an intended wait, and a real delay.
  INSERT INTO public.operational_alert_events(source, event_key, alertname, status, severity, payload)
  SELECT 'financial-alerts-backfill', v_id || n, 'fn_ca_hand_gap_watch', 'firing', 'warning', '{}'::jsonb
    FROM (VALUES ('1'), ('2')) x(n);
  INSERT INTO public.operational_alert_events(source, event_key, alertname, status, severity, payload)
  SELECT 'financial-alerts-updates', v_id || n || ':r', 'fn_ca_hand_gap_watch', 'resolved', 'warning',
         jsonb_build_object('original_event', jsonb_build_object('resolution', r))
    FROM (VALUES ('1', 'reliability runbook hand_gap_classification: every slow hand (3) in the 15-minute window ending now was an intended wait {}'),
                 ('2', 'back within budget')) x(n, r);
  SELECT string_agg(status || '/' || investigation_status, ' ' ORDER BY event_key) INTO v_got
    FROM public.operational_alert_events
   WHERE source = 'financial-alerts-backfill' AND event_key IN (v_id || '1', v_id || '2');
  IF v_got IS DISTINCT FROM 'resolved/informational resolved/new' THEN
    RAISE EXCEPTION 'intended-wait-20261231: two resolved warnings read as %', v_got;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
