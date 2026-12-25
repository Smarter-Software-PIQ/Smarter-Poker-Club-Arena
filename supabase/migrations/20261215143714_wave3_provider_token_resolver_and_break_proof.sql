-- Wave 3 Systemic Hardening: ProviderAccountTokenExpiringSoon resolver & proof + owner-operational-notifications break_failed proof (2026-12-15)
--
-- 1. public.fn_provider_account_observe(text,jsonb,jsonb,jsonb):
--    Closes the wiring gap for ProviderAccountTokenExpiringSoon (emitted by World Hub
--    src/lib/security/providerAccountWatch.mjs): when a complete vercel:token listing
--    observes that the expiring token is rotated or removed (no longer expiring within
--    14 days), resolves the firing alert deterministically with resolved_by_run_id.
--
-- 2. public.fn_sp_original_alert_proof(bigint):
--    - Adds deterministic proof kind 'provider_token_rotated_or_removed' for
--      ProviderAccountTokenExpiringSoon.
--    - Extends 'maintenance_break_recovered_and_hardened' to also prove companion
--      owner-operational-notifications alerts with alertname LIKE 'engine_break_failed:%'
--      (e.g. alert 456058 alongside DailyDigest.break_failed 456082).
--
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)'::regprocedure)) AS observe_md5, md5(pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure)) AS proof_md5, public.fn_sp_original_alert_proof(456058) AS proof_456058;
-- @probe-exempt: public.fn_provider_account_observe writes a production provider_account_runs row on every call; verified by exact pre/post-image MD5 and read-only proof probe
-- @probe-for: public.fn_sp_original_alert_proof

BEGIN;

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

-- 1. public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)
DO $edit_provider_observe_wave3$
DECLARE
  v_fn regprocedure := 'public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$  SELECT v_resolved + count(*)::integer INTO v_resolved FROM resolved_gaps;

  -- Decoy alerts of quiet sources resolve on this daily call too (if installed).$o$;
  v_new text := $n$  SELECT v_resolved + count(*)::integer INTO v_resolved FROM resolved_gaps;

  -- Resolve ProviderAccountTokenExpiringSoon alerts when a complete vercel:token
  -- listing no longer sees that manual token expiring within 14 days.
  WITH resolved_expiring AS (
    UPDATE public.operational_alert_events a
       SET status = 'resolved',
           payload = coalesce(a.payload, '{}'::jsonb) || jsonb_build_object(
             'resolved_at', to_jsonb(clock_timestamp()),
             'resolved_by_run_id', v_run,
             'resolution', format('provider-account-watch run %s observed vercel token %s rotated or removed',
               v_run, a.payload->>'token_id'))
     WHERE a.source = 'worldhub.provider-account-watch'
       AND a.alertname = 'ProviderAccountTokenExpiringSoon'
       AND a.status = 'firing'
       AND nullif(a.payload->>'token_id', '') IS NOT NULL
       AND coalesce(p_coverage->'complete', '[]'::jsonb) @> '["vercel:token"]'::jsonb
       AND NOT EXISTS (
         SELECT 1
           FROM jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) it
          WHERE it->>'provider' = 'vercel'
            AND it->>'kind' = 'token'
            AND it->>'key' = (a.payload->>'token_id')
            AND nullif(it->'detail'->>'expiresAt', '') IS NOT NULL
            AND pg_input_is_valid(it->'detail'->>'expiresAt', 'double precision')
            AND (it->'detail'->>'expiresAt')::double precision > 0
            AND (it->'detail'->>'expiresAt')::double precision
                <= (EXTRACT(EPOCH FROM (clock_timestamp() + interval '14 days')) * 1000)
       )
     RETURNING 1
  )
  SELECT v_resolved + count(*)::integer INTO v_resolved FROM resolved_expiring;

  -- Decoy alerts of quiet sources resolve on this daily call too (if installed).$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '0eb562f9da8882f498b16ee0bf95643b' THEN
    RAISE EXCEPTION 'pre-image of public.fn_provider_account_observe changed (got %)', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'anchor for public.fn_provider_account_observe did not match once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM 'abcedc15c2bec94f76a5d14b6f95a55c' THEN
    RAISE EXCEPTION 'post-image of public.fn_provider_account_observe is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_provider_observe_wave3$;

-- 2. public.fn_sp_original_alert_proof(bigint)
DO $edit_original_alert_proof_wave3$
DECLARE
  v_fn regprocedure := 'public.fn_sp_original_alert_proof(bigint)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$    IF FOUND THEN kind:='provider_watch_clean_run'; reference:=witness; END IF;
  ELSIF original.source='sp-daily-digest'
    AND original.alertname='DailyDigest.break_failed' THEN$o$;
  v_new text := $n$    IF FOUND THEN kind:='provider_watch_clean_run'; reference:=witness; END IF;
  ELSIF original.source='worldhub.provider-account-watch'
    AND original.alertname='ProviderAccountTokenExpiringSoon'
    AND nullif(original.payload->>'token_id','') IS NOT NULL THEN
    SELECT format('Provider account watch run %s confirmed vercel token %s rotated or removed',
                  r.id, original.payload->>'token_id')
      INTO witness
      FROM smarter_private.provider_account_runs r
     WHERE r.at >= original.received_at
       AND coalesce(r.coverage->'complete','[]'::jsonb) @> '["vercel:token"]'::jsonb
       AND original.status = 'resolved'
       AND nullif(original.payload->>'resolved_by_run_id','') IS NOT NULL
       AND r.id::text = (original.payload->>'resolved_by_run_id')
     ORDER BY r.id DESC
     LIMIT 1;
    IF FOUND THEN kind:='provider_token_rotated_or_removed'; reference:=witness; END IF;
  ELSIF (original.source='sp-daily-digest'
         AND original.alertname='DailyDigest.break_failed')
     OR (original.source='owner-operational-notifications'
         AND original.alertname LIKE 'engine_break_failed:%') THEN$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '4d06e0e4e52306e39f1d5e1073ec522d' THEN
    RAISE EXCEPTION 'pre-image of public.fn_sp_original_alert_proof changed (got %)', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'anchor for public.fn_sp_original_alert_proof did not match once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '9d841dc941b51f93293001675269bc27' THEN
    RAISE EXCEPTION 'post-image of public.fn_sp_original_alert_proof is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_original_alert_proof_wave3$;

-- Fast read-only probe for fn_sp_original_alert_proof
DO $probe$
DECLARE
  v_p1 jsonb;
  v_p2 jsonb;
BEGIN
  v_p1 := public.fn_sp_original_alert_proof(456058);
  v_p2 := public.fn_sp_original_alert_proof(456082);
  IF v_p1 IS NULL OR NOT (v_p1 ? 'verified') OR v_p2 IS NULL OR NOT (v_p2 ? 'verified') THEN
    RAISE EXCEPTION 'fn_sp_original_alert_proof probe returned invalid payload';
  END IF;
END $probe$;

COMMIT;
