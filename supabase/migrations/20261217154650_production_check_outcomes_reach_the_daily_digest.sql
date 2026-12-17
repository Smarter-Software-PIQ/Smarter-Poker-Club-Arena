-- 20261217154650_production_check_outcomes_reach_the_daily_digest.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The owner's 7:00 AM Chicago digest (World Hub /api/cron/daily-digest renders
-- whatever fn_sp_daily_digest returns, and its Needs Your Attention box prints
-- every item fn_sp_digest_attention stored at the 00:15 snapshot) never named a
-- failed production verification check: the Post-Deploy E2E jobs and scoped
-- proofs live in GitHub Actions and nothing wrote their outcome where the digest
-- reads. On 2026-12-16 26 such jobs failed and the email said nothing.
--
-- 1. public.ca_production_check_outcomes: one row per GitHub job of
--    post-deploy-e2e.yml (key: the job id), with the run, attempt, job name,
--    conclusion, the exact revision it verified and the job link. Cold, new, no
--    foreign key to anything. RLS on, no client access at all.
-- 2. public.fn_ca_record_production_check_outcomes(run, attempt, workflow,
--    revision, revision_source, jobs): the one writer, called once per run by the
--    workflow's final recorder job with the identity it already uses for its
--    database checks (the postgres role; DATABASE_URL). Idempotent on the job id.
--    EXECUTE is revoked from PUBLIC, anon, authenticated and service_role.
-- 3. public.fn_sp_digest_failed_production_checks(day): reads only that ledger
--    and returns at most one attention item for the Chicago day (rule
--    production_check_failed, not dispatched to the fleet).
-- 4. fn_sp_digest_attention: exactly one line is added before its single
--    RETURN, putting that item first in Needs Your Attention. Installed only
--    when the live source is the exact preimage (md5 ec58f4cd...), otherwise the
--    file aborts and nothing changes.
--
-- No backfill: the ledger starts with the first run after this installs.
--
-- @live-proof: to_regclass('public.ca_production_check_outcomes') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ca_production_check_outcomes'::regclass) AND NOT has_table_privilege('anon', 'public.ca_production_check_outcomes', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.ca_production_check_outcomes', 'SELECT') AND NOT has_table_privilege('service_role', 'public.ca_production_check_outcomes', 'INSERT')
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_ca_record_production_check_outcomes(bigint,integer,text,text,text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_record_production_check_outcomes(bigint,integer,text,text,text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.fn_ca_record_production_check_outcomes(bigint,integer,text,text,text,jsonb)', 'EXECUTE')
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_sp_digest_failed_production_checks(date)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_sp_digest_failed_production_checks(date)', 'EXECUTE')
-- @live-proof: (SELECT md5(prosrc) = '42e4e0757adc96490f8a472082130628' FROM pg_proc WHERE oid = 'public.fn_sp_digest_attention(date,jsonb)'::regprocedure)
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE TABLE public.ca_production_check_outcomes (
  job_id bigint PRIMARY KEY CHECK (job_id > 0),
  run_id bigint NOT NULL CHECK (run_id > 0),
  run_attempt integer NOT NULL CHECK (run_attempt >= 1),
  workflow text NOT NULL CHECK (workflow ~ '^[a-z0-9._-]+[.]ya?ml$'),
  job_name text NOT NULL CHECK (length(job_name) BETWEEN 1 AND 300),
  conclusion text NOT NULL CHECK (conclusion IN ('success', 'failure', 'cancelled', 'timed_out', 'neutral', 'action_required', 'stale', 'skipped')),
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{40}$'),
  revision_source text NOT NULL CHECK (revision_source IN ('client', 'engine', 'publisher', 'workflow')),
  job_url text NOT NULL CHECK (job_url ~ '^https://github[.]com/'),
  completed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ca_production_check_outcomes_failed_by_time
  ON public.ca_production_check_outcomes (completed_at)
  WHERE conclusion = 'failure';

COMMENT ON TABLE public.ca_production_check_outcomes IS
  'One row per post-deploy-e2e.yml job: its conclusion and the exact revision it verified. Written only by '
  'fn_ca_record_production_check_outcomes; read by fn_sp_digest_failed_production_checks for the daily digest.';

ALTER TABLE public.ca_production_check_outcomes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_production_check_outcomes FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.fn_ca_record_production_check_outcomes(
  p_run_id bigint,
  p_run_attempt integer,
  p_workflow text,
  p_revision text,
  p_revision_source text,
  p_jobs jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_inserted integer;
BEGIN
  IF p_run_id IS NULL OR p_run_id <= 0 OR p_run_attempt IS NULL OR p_run_attempt < 1 THEN
    RAISE EXCEPTION 'fn_ca_record_production_check_outcomes: a run id and attempt are required' USING ERRCODE = '22023';
  END IF;
  IF p_revision IS NULL OR p_revision !~ '^[0-9a-f]{40}$' THEN
    RAISE EXCEPTION 'fn_ca_record_production_check_outcomes: a full lowercase revision is required' USING ERRCODE = '22023';
  END IF;
  IF p_jobs IS NULL OR jsonb_typeof(p_jobs) <> 'array' OR jsonb_array_length(p_jobs) = 0 THEN
    RAISE EXCEPTION 'fn_ca_record_production_check_outcomes: at least one job is required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.ca_production_check_outcomes
    (job_id, run_id, run_attempt, workflow, job_name, conclusion, revision, revision_source, job_url, completed_at)
  SELECT (j->>'id')::bigint, p_run_id, p_run_attempt, p_workflow, j->>'name', j->>'conclusion',
         p_revision, p_revision_source, j->>'html_url', (j->>'completed_at')::timestamptz
    FROM jsonb_array_elements(p_jobs) AS j
  ON CONFLICT (job_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_record_production_check_outcomes(bigint, integer, text, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.fn_sp_digest_failed_production_checks(p_day date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  s timestamptz := (p_day::timestamp AT TIME ZONE 'America/Chicago');
  e timestamptz := ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago');
  v_total integer;
  v_list text;
  v_checks jsonb;
  v_failures jsonb;
BEGIN
  IF p_day IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  WITH f AS (
    SELECT o.* FROM public.ca_production_check_outcomes o
     WHERE o.conclusion = 'failure' AND o.completed_at >= s AND o.completed_at < e
  ), g AS (
    SELECT f.job_name,
           count(*)::integer AS n,
           (array_agg(f.revision ORDER BY f.completed_at DESC, f.job_id DESC))[1] AS revision,
           (array_agg(f.run_id ORDER BY f.completed_at DESC, f.job_id DESC))[1] AS run_id,
           (array_agg(f.job_url ORDER BY f.completed_at DESC, f.job_id DESC))[1] AS job_url
      FROM f GROUP BY f.job_name
  )
  SELECT (SELECT count(*)::integer FROM f),
         string_agg(format('%s%s (latest revision %s, run %s)', g.job_name,
                           CASE WHEN g.n > 1 THEN format(' x%s', g.n) ELSE '' END,
                           left(g.revision, 12), g.run_id), '; ' ORDER BY g.n DESC, g.job_name),
         jsonb_agg(jsonb_build_object('check', g.job_name, 'failures', g.n, 'revision', g.revision,
                                      'run_id', g.run_id, 'job_url', g.job_url) ORDER BY g.n DESC, g.job_name),
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('check', f.job_name, 'revision', f.revision, 'run_id', f.run_id,
                                                       'run_attempt', f.run_attempt, 'job_url', f.job_url,
                                                       'completed_at', f.completed_at) ORDER BY f.completed_at), '[]'::jsonb)
            FROM f)
    INTO v_total, v_list, v_checks, v_failures
    FROM g;

  IF COALESCE(v_total, 0) = 0 THEN
    RETURN '[]'::jsonb;
  END IF;

  RETURN jsonb_build_array(jsonb_build_object(
    'rule', 'production_check_failed',
    'severity', 'warning',
    'dispatch', false,
    'key', 'production_check_failed',
    'title', format('%s production verification check%s failed on %s: %s',
                    v_total, CASE WHEN v_total = 1 THEN '' ELSE 's' END, to_char(p_day, 'YYYY-MM-DD'), v_list),
    'detail', jsonb_build_object('day', p_day, 'count', v_total, 'checks', v_checks, 'failures', v_failures)
  ));
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_failed_production_checks(date) FROM PUBLIC, anon, authenticated, service_role;

-- fn_sp_digest_attention: one added line, on the exact preimage only.
DO $install$
DECLARE
  v_src text;
  v_def text;
  anchor constant text := E'\n  RETURN a;\nEND';
  added constant text := E'\n  -- Failed production verification checks (2026-12-17): first in Needs Your Attention.\n  a := public.fn_sp_digest_failed_production_checks(p_day) || a;\n\n  RETURN a;\nEND';
BEGIN
  SELECT p.prosrc, pg_get_functiondef(p.oid) INTO v_src, v_def
    FROM pg_catalog.pg_proc p
   WHERE p.oid = 'public.fn_sp_digest_attention(date,jsonb)'::regprocedure AND p.prosecdef;
  IF NOT FOUND OR md5(v_src) <> 'ec58f4cd087f4f8eea5fe3b015dfd9df' THEN
    RAISE EXCEPTION 'DIGEST_ATTENTION_SOURCE_CHANGED: fn_sp_digest_attention is not the pinned preimage';
  END IF;
  IF (length(v_def) - length(replace(v_def, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'DIGEST_ATTENTION_ANCHOR_NOT_UNIQUE';
  END IF;
  EXECUTE replace(v_def, anchor, added);
  -- The horse fleet law (tests/the-horse-fleet-measures-its-stuck-horses.law.test.ts):
  -- the degraded-run measurement and its max_degraded_run rule survive this patch.
  IF position('max_degraded_run' in (SELECT p.prosrc FROM pg_catalog.pg_proc p
       WHERE p.oid = 'public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'DIGEST_ATTENTION_LOST_MAX_DEGRADED_RUN';
  END IF;
END
$install$;

-- @probe-for: public.fn_ca_record_production_check_outcomes
-- @probe-for: public.fn_sp_digest_failed_production_checks
DO $probe$
DECLARE
  v_n integer;
  v_items jsonb;
BEGIN
  v_n := public.fn_ca_record_production_check_outcomes(
    9000000000001, 1, 'post-deploy-e2e.yml', repeat('a', 40), 'client',
    jsonb_build_array(
      jsonb_build_object('id', 9000000000011, 'name', 'Probe failing check', 'conclusion', 'failure',
                         'html_url', 'https://github.com/probe/job/1', 'completed_at', '2000-01-02T12:00:00Z'),
      jsonb_build_object('id', 9000000000012, 'name', 'Probe passing check', 'conclusion', 'success',
                         'html_url', 'https://github.com/probe/job/2', 'completed_at', '2000-01-02T12:00:00Z')));
  IF v_n <> 2 THEN RAISE EXCEPTION 'probe: expected 2 rows, got %', v_n; END IF;
  v_n := public.fn_ca_record_production_check_outcomes(
    9000000000001, 1, 'post-deploy-e2e.yml', repeat('a', 40), 'client',
    jsonb_build_array(jsonb_build_object('id', 9000000000011, 'name', 'Probe failing check', 'conclusion', 'failure',
                         'html_url', 'https://github.com/probe/job/1', 'completed_at', '2000-01-02T12:00:00Z')));
  IF v_n <> 0 THEN RAISE EXCEPTION 'probe: a repeated job was written again'; END IF;
  v_items := public.fn_sp_digest_failed_production_checks(date '2000-01-02');
  IF jsonb_array_length(v_items) <> 1 OR (v_items->0->'detail'->>'count')::int <> 1 THEN
    RAISE EXCEPTION 'probe: expected one item counting one failure, got %', v_items;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-exempt: public.fn_sp_digest_attention measured 4.8 s on production for 2026-12-16 (one read-only call), over the 5 s statement and 8 s install budget; its one added line is the probed fn_sp_digest_failed_production_checks and its exact postimage md5 is the live-proof above

COMMIT;
