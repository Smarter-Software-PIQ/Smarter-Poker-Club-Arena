-- The watch groups authorization failures by status. The previous condition
-- ("one query without that error") also accepted blind runs and could call
-- them verified fixes in the digest. Preserve history and triage. Only future
-- complete observations can close an open gap or absorb a change.
-- @live-proof: md5(pg_get_functiondef('public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)'::regprocedure)) = 'd8d38c9303cc37a3717bcd50e707802a' AND md5(pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure)) = '44cd2bf469a7bf6ec267164c48aa03d2' AND NOT has_function_privilege('service_role','smarter_private.fn_provider_coverage_restored(jsonb,jsonb)','EXECUTE')
-- @probe-exempt: public.fn_provider_account_observe always inserts a run. Exact body pinned and exercised by tests/sql/provider-account-watch-2026-12-11/run.sh on isolated PG17.
-- @probe-for: public.fn_sp_original_alert_proof
-- @probe-for: smarter_private.fn_provider_coverage_restored

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- The producer emits 401/403 groups by provider. A 404, an error, an unrelated
-- query or an incomplete 200 does not restore the affected inventory. Use one
-- decision for both the write and the digest. Unknown labels fail closed.
CREATE OR REPLACE FUNCTION smarter_private.fn_provider_coverage_restored(p_payload jsonb, p_coverage jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $coverage$
  WITH affected AS (
    SELECT label, CASE
      WHEN label = 'vercel:user-tokens' THEN 'vercel:token'
      WHEN label = 'vercel:team-members' THEN 'vercel:member'
      WHEN label = 'vercel:integrations' THEN 'vercel:integration'
      WHEN label IN ('vercel:team-events', 'vercel:user-events') THEN 'vercel:access-client'
      WHEN label IN ('github:org:members', 'github:org:admins') THEN 'github:org-member'
      WHEN label = 'github:org:installations' THEN 'github:app-installation'
      WHEN label = 'github:org:audit-log' THEN 'github:audit-log'
      WHEN label = 'github:user:ssh-keys' THEN 'github:ssh-key'
      WHEN label = 'github:user:gpg-keys' THEN 'github:gpg-key'
      WHEN label ~ '^github:[^:/]+/[^:/]+:(rulesets|ruleset:[0-9]+)$' THEN 'github:ruleset'
      WHEN label ~ '^github:[^:/]+/[^:/]+:branch-protection$' THEN 'github:branch-protection'
      WHEN label ~ '^github:[^:/]+/[^:/]+:deploy-keys$' THEN 'github:deploy-key'
      WHEN label ~ '^github:[^:/]+/[^:/]+:hooks$' THEN 'github:webhook'
      WHEN label ~ '^github:[^:/]+/[^:/]+:collaborators$' THEN 'github:collaborator'
      WHEN label = 'supabase:database-roles' THEN 'supabase:database-role'
    END AS kind
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p_payload->'endpoints') = 'array'
      THEN p_payload->'endpoints' ELSE '[]'::jsonb END) labels(label)
  )
  SELECT coalesce(
    p_payload->'http_status' IN ('401'::jsonb, '403'::jsonb)
    AND count(*) > 0 AND count(DISTINCT label) = count(*)
    AND to_jsonb(count(*)) = p_payload->'endpoint_count'
    AND jsonb_typeof(p_coverage->'gaps') = 'object'
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(p_coverage->'endpoints') = 'object'
        THEN p_coverage->'endpoints' ELSE '{}'::jsonb END) e
      WHERE split_part(e.key, ':', 1) = p_payload->>'provider'
        AND e.value = p_payload->>'http_status'
    )
    AND bool_and(coalesce(
      kind IS NOT NULL AND split_part(label, ':', 1) = p_payload->>'provider'
      AND p_coverage->'endpoints'->label = '200'::jsonb
      AND NOT (p_coverage->'gaps' ? kind)
      -- Audit access is checked for a valid array but has no diffed inventory.
      AND (kind = 'github:audit-log' OR p_coverage->'complete' @> jsonb_build_array(kind))
      AND (kind <> 'vercel:access-client' OR (
        p_coverage->'events_complete' @> '["vercel"]'::jsonb
        AND NOT (p_coverage->'gaps' ? 'vercel:events')
      )), false)), false)
    FROM affected;
$coverage$;
REVOKE ALL ON FUNCTION smarter_private.fn_provider_coverage_restored(jsonb,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

DO $require_complete_observations$
DECLARE
  v_fn regprocedure := 'public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  obs_old text := $o$  -- Earlier runs' alerts: the change is now the baseline (status only).
  UPDATE public.operational_alert_events a
     SET status = 'resolved',
         payload = a.payload || jsonb_build_object('resolved_at', clock_timestamp(),
           'resolution', 'a later provider account watch run absorbed this change into the baseline')
   WHERE a.source = 'provider-account-watch' AND a.status = 'firing'
     AND coalesce((a.payload->>'run_id')::bigint, 0) < v_run;
  GET DIAGNOSTICS v_resolved = ROW_COUNT;

  -- Coverage-gap alerts (worldhub.provider-account-watch) resolve once a later
  -- run queries that provider and observes zero responses with that alert's
  -- HTTP status (401/403).
  WITH resolved_gaps AS (
    UPDATE public.operational_alert_events a
       SET status = 'resolved',
           payload = a.payload || jsonb_build_object(
             'resolved_at', clock_timestamp(),
             'resolved_by_run_id', v_run,
             'resolution', format('provider-account-watch run %s observed zero HTTP %s responses for %s',
               v_run, a.payload->>'http_status', a.payload->>'provider'))
     WHERE a.source = 'worldhub.provider-account-watch'
       AND a.alertname = 'ProviderAccountWatchCoverageGap'
       AND a.status = 'firing'
       AND jsonb_typeof(coalesce(p_coverage->'endpoints', '{}'::jsonb)) = 'object'
       AND nullif(a.payload->>'provider', '') IS NOT NULL
       AND nullif(a.payload->>'http_status', '') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM jsonb_each(coalesce(p_coverage->'endpoints', '{}'::jsonb)) e
          WHERE e.key LIKE (a.payload->>'provider') || ':%'
       )
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_each(coalesce(p_coverage->'endpoints', '{}'::jsonb)) e
          WHERE e.key LIKE (a.payload->>'provider') || ':%'
            AND e.value::text = (a.payload->>'http_status')
       )
$o$;
  obs_new text := $n$  -- A run can absorb only the changes whose inventory or event stream
  -- it actually read. Other providers and incomplete kinds stay open.
  UPDATE public.operational_alert_events a
     SET status = 'resolved',
         payload = a.payload || jsonb_build_object('resolved_at', clock_timestamp(),
           'resolved_by_run_id', v_run,
           'resolution', 'a later provider account watch run absorbed this change into the baseline')
   WHERE a.source = 'provider-account-watch' AND a.status = 'firing'
     AND coalesce((a.payload->>'run_id')::bigint, 0) < v_run
     AND nullif(a.payload->>'provider','') IS NOT NULL
     AND CASE WHEN a.payload->>'kind' = 'event'
       THEN p_coverage->'events_complete' @> jsonb_build_array(a.payload->>'provider')
       ELSE (a.payload->>'provider') || ':' || (a.payload->>'kind') = ANY(v_complete)
     END;
  GET DIAGNOSTICS v_resolved = ROW_COUNT;

  WITH resolved_gaps AS (
    UPDATE public.operational_alert_events a
       SET status = 'resolved',
           payload = a.payload || jsonb_build_object(
             'resolved_at', clock_timestamp(),
             'resolved_by_run_id', v_run,
             'resolution', format('provider-account-watch run %s confirmed complete HTTP 200 reads of all %s affected %s endpoints',
               v_run, a.payload->>'endpoint_count', a.payload->>'provider'))
     WHERE a.source = 'worldhub.provider-account-watch'
       AND a.alertname = 'ProviderAccountWatchCoverageGap'
       AND a.status = 'firing'
       AND greatest(a.received_at, a.last_received_at) <=
           (SELECT w.at FROM smarter_private.provider_account_runs w WHERE w.id = v_run)
       AND smarter_private.fn_provider_coverage_restored(a.payload, p_coverage)
$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'abcedc15c2bec94f76a5d14b6f95a55c' THEN
    RAISE EXCEPTION 'unexpected preimage for %: %', v_fn, md5(v_def) USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, obs_old, ''))) <> length(obs_old) THEN
    RAISE EXCEPTION 'obs anchor must occur exactly once' USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, obs_old, obs_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM 'd8d38c9303cc37a3717bcd50e707802a' THEN
    RAISE EXCEPTION 'unexpected postimage for %: %', v_fn, md5(pg_get_functiondef(v_fn)) USING ERRCODE = '55000';
  END IF;
END $require_complete_observations$;

DO $require_linked_proof$
DECLARE
  v_fn regprocedure := 'public.fn_sp_original_alert_proof(bigint)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  proof_old text := $o$    SELECT format('Provider account watch run %s queried %s with zero HTTP %s responses',
                  r.id, original.payload->>'provider', original.payload->>'http_status')
      INTO witness
      FROM smarter_private.provider_account_runs r
     WHERE r.at >= original.received_at
       AND jsonb_typeof(coalesce(r.coverage->'endpoints','{}'::jsonb)) = 'object'
       AND EXISTS (
         SELECT 1 FROM jsonb_each(coalesce(r.coverage->'endpoints','{}'::jsonb)) e
          WHERE e.key LIKE (original.payload->>'provider') || ':%'
       )
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_each(coalesce(r.coverage->'endpoints','{}'::jsonb)) e
          WHERE e.key LIKE (original.payload->>'provider') || ':%'
            AND e.value::text = (original.payload->>'http_status')
       )
     ORDER BY r.id DESC
     LIMIT 1;
$o$;
  proof_new text := $n$    SELECT format('Provider account watch run %s confirmed complete HTTP 200 reads of all %s affected %s endpoints',
                  r.id, original.payload->>'endpoint_count', original.payload->>'provider')
      INTO witness
      FROM smarter_private.provider_account_runs r
     WHERE original.status = 'resolved'
       AND to_jsonb(r.id) = original.payload->'resolved_by_run_id'
       AND r.at >= v_last_firing_at
       AND smarter_private.fn_provider_coverage_restored(original.payload, r.coverage);
$n$;
  fallback_old text := $o$  IF NOT verified AND NOT reviewed AND v_recovered_at IS NULL THEN$o$;
  fallback_new text := $n$  -- A previous status-only closure cannot substitute for the required
  -- provider observation if the linked run is missing, stale or incomplete.
  IF NOT verified AND NOT reviewed AND v_recovered_at IS NULL
     AND NOT (original.source='worldhub.provider-account-watch'
              AND original.alertname='ProviderAccountWatchCoverageGap') THEN$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '9d841dc941b51f93293001675269bc27' THEN
    RAISE EXCEPTION 'unexpected preimage for %: %', v_fn, md5(v_def) USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, proof_old, ''))) <> length(proof_old) THEN
    RAISE EXCEPTION 'proof anchor must occur exactly once' USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, proof_old, proof_new);
  IF (length(v_def) - length(replace(v_def, fallback_old, ''))) <> length(fallback_old) THEN
    RAISE EXCEPTION 'fallback anchor must occur exactly once' USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, fallback_old, fallback_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '44cd2bf469a7bf6ec267164c48aa03d2' THEN
    RAISE EXCEPTION 'unexpected postimage for %: %', v_fn, md5(pg_get_functiondef(v_fn)) USING ERRCODE = '55000';
  END IF;
END $require_linked_proof$;

-- Read-only probes. No manufactured production runs or status transitions.
DO $probe$
DECLARE
  v_gap jsonb := '{"provider":"vercel","http_status":403,"endpoint_count":1,"endpoints":["vercel:user-tokens"]}';
  v_coverage jsonb := '{"endpoints":{"vercel:user-tokens":200},"complete":["vercel:token"],"gaps":{}}';
BEGIN
  IF NOT smarter_private.fn_provider_coverage_restored(v_gap, v_coverage)
     OR smarter_private.fn_provider_coverage_restored(v_gap, v_coverage - 'complete')
     OR smarter_private.fn_provider_coverage_restored(v_gap, jsonb_set(v_coverage,'{endpoints,vercel:user-tokens}','503')) THEN
    RAISE EXCEPTION 'coverage proof did not distinguish complete and failed reads';
  END IF;
  PERFORM public.fn_sp_original_alert_proof(a.id)
    FROM public.operational_alert_events a
   WHERE a.source = 'worldhub.provider-account-watch'
     AND a.alertname = 'ProviderAccountWatchCoverageGap'
   ORDER BY a.id DESC LIMIT 1;
END $probe$;

COMMIT;
