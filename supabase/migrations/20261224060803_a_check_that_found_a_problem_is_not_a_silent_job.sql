-- 20261224060803_a_check_that_found_a_problem_is_not_a_silent_job
--
-- A CHECK THAT FOUND A PROBLEM IS NOT A SILENT JOB (2026-12-24)
--
-- WHAT HAPPENED (operational_alert_events 463513, 463100, 463088). Club
-- Commander's hourly tournament check has run on time every hour since
-- 2026-12-23 06:13 UTC and has answered every time: one event at Club JAQK has
-- more chips counted than were issued. A check that finds something is logged
-- with status 'error', and v_openclaw_job_staleness counted only 'success' as
-- an answer. So a job that had run half an hour earlier was reported as
-- "silent for 1,471 minutes" and OpenClawFleetLongSilence fired critical.
--
-- WHY IT IS WORSE THAN A WRONG SENTENCE. The two alerts read
-- count(is_stale) > 0 and max(silent_minutes) > 1440. While this one job holds
-- both up, a second job that really stops being dispatched changes neither
-- alert's state, so it is never announced.
--
-- THE FIX. Silence is measured from the job's last ANSWER: its last success,
-- or a later run that finished its check and reported what it found. What a
-- finding is, is written once, in fn_ca_cron_result_is_a_finding: `checked` is
-- a number of at least 1, `problems` is a non-empty array, and `truncated` is
-- not true. Everything else is unchanged. HTTP 500s, script exits, kills,
-- timeouts and a check that examined nothing are still not answers, so the
-- failing jobs 20261015035957 made visible stay visible.
--
-- WHAT STILL REPORTS THE FINDING. This removes no report of the problem: the
-- Open Claw dispatcher pages it after two failures in a row (CRITICAL_JOBS,
-- '/api/internal/commander-tournament-watch-live', row 463087) and repeats it.
--
-- COST. The new read covers only runs after a job's last success, by the
-- (job_name, started_at) index: nothing at all for a healthy job.
--
-- Columns, types, owner and security_invoker are unchanged. Signed-in readers and
-- service_role keep SELECT; anon loses it.
-- last_success_at still means the last success. The preimage is pinned.
--
-- Regression: scripts/ci/test-a-check-that-found-a-problem-is-not-silent.py,
-- run by .github/workflows/a-check-that-found-a-problem-is-not-silent.yml.
--
-- @live-proof: (SELECT pg_get_viewdef('public.v_openclaw_job_staleness'::regclass, true) LIKE '%fn_ca_cron_result_is_a_finding%' AND public.fn_ca_cron_result_is_a_finding('{"checked": 1, "problems": [{"code": "x"}]}'::jsonb) AND NOT public.fn_ca_cron_result_is_a_finding('{"success": false}'::jsonb))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_viewdef('public.v_openclaw_job_staleness'::regclass, true)) <> '4d54670add83d48e690321edfa3396f9' THEN
    RAISE EXCEPTION 'v_openclaw_job_staleness is not the pinned preimage (md5 %)',
      md5(pg_get_viewdef('public.v_openclaw_job_staleness'::regclass, true));
  END IF;
END
$pre$;

CREATE TEMP TABLE ca_finding_view_before ON COMMIT DROP AS
  SELECT pg_get_userbyid(c.relowner) AS owner, c.reloptions::text AS opts,
         (SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod), ',' ORDER BY attnum)
            FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0) AS cols
    FROM pg_class c WHERE c.oid = 'public.v_openclaw_job_staleness'::regclass;

CREATE FUNCTION public.fn_ca_cron_result_is_a_finding(p_result jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $fn$
  SELECT CASE
    WHEN jsonb_typeof(p_result -> 'checked') = 'number'
     AND jsonb_typeof(p_result -> 'problems') = 'array'
    THEN (p_result ->> 'checked')::numeric >= 1
     AND jsonb_array_length(p_result -> 'problems') > 0
     AND (p_result -> 'truncated') IS DISTINCT FROM 'true'::jsonb
    ELSE false
  END
$fn$;

COMMENT ON FUNCTION public.fn_ca_cron_result_is_a_finding(jsonb) IS
  'True when a scheduled check finished and reported problems it found. That run is an answer, not silence (v_openclaw_job_staleness).';

-- The view is security_invoker and authenticated holds SELECT on it, so
-- every role that may read the view must be able to call this. It reads no table.
REVOKE ALL ON FUNCTION public.fn_ca_cron_result_is_a_finding(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_cron_result_is_a_finding(jsonb) TO authenticated, service_role;

CREATE OR REPLACE VIEW public.v_openclaw_job_staleness WITH (security_invoker = true) AS
 WITH s AS MATERIALIZED (
         SELECT cel.job_name,
            cel.started_at,
            lag(cel.started_at) OVER (PARTITION BY cel.job_name ORDER BY cel.started_at) AS prev_started_at
           FROM public.cron_execution_log cel
          WHERE cel.started_at > (now() - '30 days'::interval) AND cel.status = 'success'::text AND NOT (EXISTS ( SELECT 1
                   FROM public.ca_retired_cron_jobs r
                  WHERE r.job_name = cel.job_name))
        ), g AS (
         SELECT s.job_name,
            EXTRACT(epoch FROM s.started_at - s.prev_started_at) / 60.0 AS gap_minutes
           FROM s
          WHERE s.prev_started_at IS NOT NULL
        ), p AS MATERIALIZED (
         SELECT g.job_name,
            percentile_cont(0.9::double precision) WITHIN GROUP (ORDER BY (g.gap_minutes::double precision)) AS p90_gap_minutes
           FROM g
          GROUP BY g.job_name
        ), fired AS MATERIALIZED (
         SELECT cel.job_name,
            min(cel.started_at) AS first_seen_at,
            count(*) FILTER (WHERE cel.started_at > (now() - '10 days'::interval)) AS fires_10d
           FROM public.cron_execution_log cel
          WHERE cel.started_at > (now() - '30 days'::interval) AND cel.status <> 'running'::text AND NOT (EXISTS ( SELECT 1
                   FROM public.ca_retired_cron_jobs r
                  WHERE r.job_name = cel.job_name))
          GROUP BY cel.job_name
        ), agg AS MATERIALIZED (
         SELECT f.job_name,
            COALESCE(a30.last_success_at, ( SELECT max(c.started_at) AS max
                   FROM public.cron_execution_log c
                  WHERE c.job_name = f.job_name AND c.status = 'success'::text)) AS last_success_at,
            COALESCE(a30.successes_30d, 0::bigint) AS successes_30d,
            f.first_seen_at,
            f.fires_10d
           FROM fired f
             LEFT JOIN ( SELECT s.job_name,
                    max(s.started_at) AS last_success_at,
                    count(*) AS successes_30d
                   FROM s
                  GROUP BY s.job_name) a30 ON a30.job_name = f.job_name
        ), m AS (
         SELECT agg.job_name,
            agg.last_success_at,
            agg.successes_30d,
            agg.fires_10d,
            EXTRACT(epoch FROM now() - COALESCE(answer.last_finding_at, agg.last_success_at, agg.first_seen_at)) / 60.0 AS silent_minutes
           FROM agg
             CROSS JOIN LATERAL ( SELECT max(c.started_at) AS last_finding_at
                   FROM public.cron_execution_log c
                  WHERE c.job_name = agg.job_name AND c.started_at > GREATEST(agg.last_success_at, now() - '30 days'::interval) AND c.status = 'error'::text AND public.fn_ca_cron_result_is_a_finding(c.result)) answer
        )
 SELECT m.job_name,
    m.last_success_at,
    m.successes_30d,
    round(m.silent_minutes, 2) AS silent_minutes,
    round(p.p90_gap_minutes::numeric, 2) AS p90_gap_minutes,
    round(
        CASE
            WHEN m.successes_30d >= 5 THEN LEAST(GREATEST(2::double precision * p.p90_gap_minutes, 45::double precision), 14400::double precision)
            ELSE 14400::double precision
        END::numeric, 2) AS threshold_minutes,
    m.successes_30d >= 5 AND m.silent_minutes::double precision > LEAST(GREATEST(2::double precision * p.p90_gap_minutes, 45::double precision), 14400::double precision) OR m.silent_minutes > 14400::numeric AND (m.successes_30d > 0 OR m.fires_10d >= 2) AS is_stale
   FROM m
     LEFT JOIN p ON p.job_name = m.job_name;

-- Signed-out visitors have no use for an operations view; they could read it
-- until now. service_role keeps SELECT, all a grouped view can be used for.
REVOKE ALL ON TABLE public.v_openclaw_job_staleness FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.v_openclaw_job_staleness TO authenticated, service_role;

DO $post$
DECLARE b record;
BEGIN
  SELECT * INTO STRICT b FROM ca_finding_view_before;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
     WHERE c.oid = 'public.v_openclaw_job_staleness'::regclass
       AND pg_get_userbyid(c.relowner) = b.owner
       AND c.reloptions::text IS NOT DISTINCT FROM b.opts
       AND (SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod), ',' ORDER BY attnum)
              FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0) = b.cols) THEN
    RAISE EXCEPTION 'v_openclaw_job_staleness changed owner, options or columns';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.v_openclaw_job_staleness', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.v_openclaw_job_staleness', 'SELECT')
     OR has_table_privilege('anon', 'public.v_openclaw_job_staleness', 'SELECT') THEN
    RAISE EXCEPTION 'v_openclaw_job_staleness is not readable by exactly the signed-in roles';
  END IF;
END
$post$;

COMMIT;
