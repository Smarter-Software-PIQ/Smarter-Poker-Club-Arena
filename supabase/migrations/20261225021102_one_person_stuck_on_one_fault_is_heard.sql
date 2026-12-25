-- One person stuck on one fault is heard, on the first day.
--
-- WHY. From 2026-12-21 one player could not spin the Diamond Wheel: the page refused a
-- receipt the server had sent, on every visit, 87 times over three days. Nothing was
-- raised. ClientErrorSpike needs ten players on one code in ten minutes, and the daily
-- summary's error_new_fault needs ten people.
--
-- WHAT, in the alerting that is there:
--  * fn_sp_digest_attention gains error_one_person: one person met one fault at least 20
--    times on two or more of the last 7 days, today included, while at most 3 people met it
--    all week. A fault many people share (a dropped connection) belongs to the other rules.
--  * WheelReceiptUnreadable, whose rule and gauge ship in the same change
--    (infra/monitoring/alert-rules.yml, collect-monitoring-health.sh), has its class, and so
--    does the new daily line. Both go where ClientErrorSpike goes.
-- Replayed read-only over 2026-12-12 to 24 the daily rule speaks on 5 of 13 days and names
-- three faults: a hole card read (12th, 13th), an auto top-up (17th) and this one (22nd,
-- 24th). Without the 3-person limit it would name 5 to 27 people every day.
--
-- @replaces-md5: public.fn_sp_digest_attention(date,jsonb)=c28667fb4251391c53fc4de30a38396f
-- @live-proof: position('ONE_PERSON_ONE_FAULT_20261225' in pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) > 0
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'WheelReceiptUnreadable', 'warning', false)).incident_class = 'client_health')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  v_after constant text := $a$'detail', jsonb_build_object('faults', r.faults, 'people', r.people));
  END IF;
$a$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'c28667fb4251391c53fc4de30a38396f' THEN
    RAISE EXCEPTION 'one-person-20261225: pre-image drift: got %', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, v_after, ''))) / length(v_after) <> 1 THEN
    RAISE EXCEPTION 'one-person-20261225: the place to add the rule is not there once';
  END IF;
  EXECUTE replace(v_def, v_after, v_after || $new$  -- One person, one fault, day after day (ONE_PERSON_ONE_FAULT_20261225). On 2026-12-21
  -- one player was shut out of the wheel by one refused receipt; the rules above count
  -- people, so nobody heard for four days. A fault that many people meet is theirs.
  WITH met AS (
    SELECT user_id, COALESCE(NULLIF(source, ''), NULLIF(code, ''), error_name, 'unknown') AS fault,
           sum(occurrences) AS times, max(received_at) >= s AS today,
           count(DISTINCT (received_at AT TIME ZONE 'America/Chicago')::date) AS days
      FROM public.client_error_events
     WHERE received_at >= ((p_day - 6)::timestamp AT TIME ZONE 'America/Chicago') AND received_at < e
       AND automated IS NOT TRUE
     GROUP BY 1, 2
  ), alone AS (
    SELECT m.*, count(*) OVER (PARTITION BY m.fault) AS people FROM met m
  )
  SELECT jsonb_agg(to_jsonb(x) ORDER BY x.times DESC, x.fault) AS stuck INTO r
    FROM (SELECT user_id AS person, fault, times, days FROM alone
           WHERE today AND days >= 2 AND times >= public.fn_sp_setting('client_error_one_person_times', 20)
             AND people <= public.fn_sp_setting('client_error_one_person_people', 3)
           ORDER BY times DESC, fault LIMIT 5) x;
  IF r.stuck IS NOT NULL THEN
    a := a || jsonb_build_object('rule','error_one_person','severity','warning',
      'title', format('%s kept failing for one person and almost nobody else: %s',
                      CASE WHEN jsonb_array_length(r.stuck) = 1 THEN '1 fault' ELSE jsonb_array_length(r.stuck) || ' faults' END,
                      (SELECT string_agg(format('%s (%s times over %s days)', x ->> 'fault', x ->> 'times', x ->> 'days'), '; ' ORDER BY o)
                         FROM jsonb_array_elements(r.stuck) WITH ORDINALITY AS f(x, o))),
      'detail', jsonb_build_object('stuck', r.stuck));
  END IF;
$new$);
END $edit$;

-- The class ClientErrorSpike and the other two daily error lines have. Identical on
-- production, on a schema-only rehearsal copy and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class, default_severity, escalate_immediately, is_incident, note)
SELECT 150, '%', v.name, '%', 'client_health', 'warning', false, true, v.note
  FROM (VALUES
    ('DailyDigest.error_one_person', 'fn_sp_digest_attention: one person keeps meeting one fault almost nobody else meets (20261225021102)'),
    ('WheelReceiptUnreadable', 'infra/monitoring/alert-rules.yml, gauge written by collect-monitoring-health.sh (20261225021102)')) v(name, note)
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes c
                    WHERE c.source_pattern = '%' AND c.alertname_pattern = v.name AND c.severity_pattern = '%');

-- @probe-for: public.fn_sp_digest_attention
DO $probe$
DECLARE
  v_res jsonb;
  v_one uuid := gen_random_uuid();
BEGIN
  BEGIN
    -- A week nothing else reported in: one person meets one fault 12 times on each of two
    -- days; four people share another; one person meets a third on one day only.
    INSERT INTO public.client_error_events (received_at, occurred_at, user_id, code, source, occurrences)
    SELECT t, t, u, 'ERROR', f, n FROM (VALUES
      ('2020-01-05 18:00+00'::timestamptz, v_one, 'Probe.one', 12), ('2020-01-06 18:00+00', v_one, 'Probe.one', 12),
      ('2020-01-06 18:00+00', v_one, 'Probe.today_only', 40),
      ('2020-01-05 18:00+00', v_one, 'Probe.shared', 30), ('2020-01-06 18:00+00', v_one, 'Probe.shared', 30),
      ('2020-01-06 18:00+00', gen_random_uuid(), 'Probe.shared', 1), ('2020-01-06 18:00+00', gen_random_uuid(), 'Probe.shared', 1),
      ('2020-01-06 18:00+00', gen_random_uuid(), 'Probe.shared', 1)) v(t, u, f, n);
    v_res := (SELECT jsonb_agg(x) FROM jsonb_array_elements(public.fn_sp_digest_attention('2020-01-06'::date, '{}'::jsonb)) x WHERE x ->> 'rule' = 'error_one_person');
    IF jsonb_array_length(v_res) IS DISTINCT FROM 1
       OR v_res #> '{0,detail,stuck}' IS DISTINCT FROM jsonb_build_array(jsonb_build_object('person', v_one, 'fault', 'Probe.one', 'times', 24, 'days', 2)) THEN
      RAISE EXCEPTION 'one-person-20261225: one person stuck on one fault read as %', v_res;
    END IF;
    -- The day after, with nothing more reported, it is quiet.
    IF public.fn_sp_digest_attention('2020-01-07'::date, '{}'::jsonb)::text LIKE '%error_one_person%' THEN
      RAISE EXCEPTION 'one-person-20261225: a fault that has stopped is still reported';
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_sp_digest_attention(date,jsonb)', 'c28667fb4251391c53fc4de30a38396f', 'c87d2b283aead0ebf627c30163cd7464')
  ) AS installed(signature, pre, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'one-person-20261225: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
  IF position('max_degraded_run' IN pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'one-person-20261225: the max_degraded_run rule was lost';
  END IF;
  IF (smarter_private.reliability_classify('alertmanager', 'WheelReceiptUnreadable', 'warning', false)).incident_class IS DISTINCT FROM 'client_health' THEN
    RAISE EXCEPTION 'WheelReceiptUnreadable did not classify as client_health';
  END IF;
END $post$;

COMMIT;
