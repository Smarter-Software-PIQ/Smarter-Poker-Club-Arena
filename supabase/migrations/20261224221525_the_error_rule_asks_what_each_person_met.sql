-- 20261224221525_the_error_rule_asks_what_each_person_met.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE ERROR WARNING COUNTED VISITORS. fn_sp_digest_attention warned when a day's
-- client errors passed twice the 7-day average. On 2026-12-23 it reported 2,886
-- against 1,377: 86 people reported instead of about 38 a day, and each met 34
-- errors against 37 the week before. On 2026-12-19 it said nothing while one
-- broken request (lightningPrimeTime.fetch) failed for 32 people.
--
-- It now asks two questions over the same reports (people and unclassified
-- sources; automated test browsers are never compared):
--   error_spike      did each person meet 1.5 times the usual errors;
--   error_new_fault  did one named fault, at 3 times its usual rate, reach 10
--                    people and 15 percent of the day's reporters.
-- Run read-only over production for Dec 13 to 24: quiet on Dec 23; Dec 15 (a
-- failed entries read), 19, 20, 21 and 24 (the Terms lock-out) each name their
-- fault. 25 to 76 ms a day. No other rule changes; one reliability class row is added for
-- the new name.
--
-- @replaces-md5: public.fn_sp_digest_attention(date,jsonb)=c6959ed204cd1310cc5a029a8a8db0f1
-- @live-proof: position('THE_ERROR_RULE_ASKS_PER_PERSON_20261224' in pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) > 0
-- @probe-for: public.fn_sp_digest_attention(date,jsonb)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure))
     IS DISTINCT FROM 'c6959ed204cd1310cc5a029a8a8db0f1' THEN
    RAISE EXCEPTION 'error-rule-20261224: pre-image drift: got %',
      md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure));
  END IF;
END $pin$;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  v_from constant text := $a$  -- Error spike: reports from people plus unclassified reports.$a$;
  v_to constant text := $z$'automated', r.automated, 'avg7', round(avg7)));
  END IF;
$z$;
  v_start int := strpos(v_def, v_from);
  v_end int := strpos(v_def, v_to);
BEGIN
  IF v_start = 0 OR v_end <= v_start THEN
    RAISE EXCEPTION 'error-rule-20261224: the block to replace is not there';
  END IF;
  EXECUTE left(v_def, v_start - 1) || $new$  -- Error spike (THE_ERROR_RULE_ASKS_PER_PERSON_20261224): what each person met,
  -- never how many people came. 2026-12-23 was reported as 2,886 errors against
  -- 1,377 a day: 86 people instead of 38, each meeting fewer errors than usual.
  -- Two questions, over 7 days of reports from people and unclassified sources
  -- (automated test browsers are never compared): did each person meet many more
  -- errors, and did one named fault newly reach many of them.
  SELECT count(*) INTO v2 FROM public.sp_daily_metrics WHERE day BETWEEN p_day - 7 AND p_day - 1;
  WITH ev AS MATERIALIZED (
    SELECT received_at >= s AS today, (received_at AT TIME ZONE 'America/Chicago')::date AS d,
           COALESCE(user_id::text, 'signed out') AS who,
           COALESCE(NULLIF(source, ''), NULLIF(code, ''), error_name, 'unknown') AS fault, occurrences AS n
      FROM public.client_error_events
     WHERE received_at >= ((p_day - 7)::timestamp AT TIME ZONE 'America/Chicago') AND received_at < e
       AND automated IS NOT TRUE
  ), totals AS (
    SELECT COALESCE(sum(n) FILTER (WHERE today), 0) AS errors,
           count(DISTINCT who) FILTER (WHERE today) AS people,
           sum(n) FILTER (WHERE NOT today) AS week_errors,
           count(DISTINCT (d, who)) FILTER (WHERE NOT today) AS week_people
      FROM ev
  ), faults AS (
    SELECT f.fault, f.errors, f.people
      FROM (SELECT fault, sum(n) FILTER (WHERE today) AS errors, count(DISTINCT who) FILTER (WHERE today) AS people,
                   COALESCE(sum(n) FILTER (WHERE NOT today), 0) AS week_errors
              FROM ev GROUP BY fault) f CROSS JOIN totals t
     WHERE t.week_people > 0 AND f.errors >= 50
       AND f.people >= public.fn_sp_setting('client_error_fault_people', 10) AND f.people >= t.people * 0.15
       AND f.errors::numeric / t.people >= public.fn_sp_setting('client_error_fault_ratio', 3) * f.week_errors / t.week_people
     ORDER BY f.people DESC, f.errors DESC, f.fault LIMIT 5
  )
  SELECT t.*, (SELECT jsonb_agg(jsonb_build_object('fault', f.fault, 'errors', f.errors, 'people', f.people)
                                ORDER BY f.people DESC, f.errors DESC, f.fault) FROM faults f) AS faults
    INTO r FROM totals t;
  IF v2 >= 3 AND r.people >= 10 AND r.week_people > 0
     AND r.errors::numeric / r.people > public.fn_sp_setting('client_error_person_ratio', 1.5) * r.week_errors / r.week_people THEN
    a := a || jsonb_build_object('rule','error_spike','severity','warning',
      'title', format('Each person met %s errors on average, against %s a day over the 7 days before (%s errors, %s people)',
                      round(r.errors::numeric / r.people), round(r.week_errors::numeric / r.week_people), r.errors, r.people),
      'detail', jsonb_build_object('errors', r.errors, 'people', r.people,
                                   'per_person', round(r.errors::numeric / r.people, 1),
                                   'per_person_avg7', round(r.week_errors::numeric / r.week_people, 1), 'faults', r.faults));
  END IF;
  IF v2 >= 3 AND r.faults IS NOT NULL THEN
    a := a || jsonb_build_object('rule','error_new_fault','severity','warning',
      'title', format('%s newly reached many people: %s',
                      CASE WHEN jsonb_array_length(r.faults) = 1 THEN '1 error' ELSE jsonb_array_length(r.faults) || ' errors' END,
                      (SELECT string_agg(format('%s (%s people, %s times)', x ->> 'fault', x ->> 'people', x ->> 'errors'), '; ' ORDER BY o)
                         FROM jsonb_array_elements(r.faults) WITH ORDINALITY AS f(x, o))),
      'detail', jsonb_build_object('faults', r.faults, 'people', r.people));
  END IF;
$new$ || substr(v_def, v_end + length(v_to));
END $edit$;

-- The new rule is a client health warning, as error_spike is.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class, default_severity, escalate_immediately, is_incident, note)
SELECT 150, '%', 'DailyDigest.error_new_fault', '%', 'client_health', 'warning', false, true,
       'fn_sp_digest_attention: one named client error newly reaches many people (20261224221525)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE alertname_pattern = 'DailyDigest.error_new_fault');

DO $probe$
DECLARE v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_sp_digest_attention('2020-01-01'::date, '{}'::jsonb);
    IF jsonb_typeof(v_res) IS DISTINCT FROM 'array'
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_res) x WHERE x ->> 'rule' IN ('error_spike', 'error_new_fault')) THEN
      RAISE EXCEPTION 'error-rule-20261224: a day without reports returned %', v_res;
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
    ('public.fn_sp_digest_attention(date,jsonb)', 'c28667fb4251391c53fc4de30a38396f')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'error-rule-20261224: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
  -- The horse fleet law (tests/the-horse-fleet-measures-its-stuck-horses.law.test.ts):
  -- the max_degraded_run rule survives this edit.
  IF position('max_degraded_run' IN pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'error-rule-20261224: the max_degraded_run rule was lost';
  END IF;
END $post$;

COMMIT;
