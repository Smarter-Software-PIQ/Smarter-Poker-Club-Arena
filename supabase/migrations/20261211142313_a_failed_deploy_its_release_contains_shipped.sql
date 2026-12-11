-- 20261211142313_a_failed_deploy_its_release_contains_shipped
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-11 14:23:13 UTC.
--
-- WHAT WAS WRONG
--
-- The daily digest's deploy_failed rule (fn_sp_digest_attention) reads
-- health.deploys from fn_sp_daily_metrics_compute, which counts an unshipped
-- engine release attempt as shipped only when its reason names
-- "protected main had moved to <sha>" (superseded) or the same target later
-- shipped within 12 h (retried). On 2026-12-10 attempt c7967faa (#13056) failed
-- at stage observe at 12:35Z; release 002233c5 shipped at 16:04Z and git proves
-- c7967faa is its ancestor, so those changes shipped. The digest still said
-- "1 engine deploy attempt did not ship" (alert 455398), and it will say so
-- after every failed release that a later release carries. The database holds
-- no ancestry, so it could not know.
--
-- WHAT THIS CHANGES
--
-- 1. public.ca_engine_release_containment: one INSERT-only row per (shipped
--    receipt, earlier unshipped attempt target it was proved by git ancestry to
--    contain). Receipts in ca_engine_deploy_attempts stay append-only and
--    untouched. Same access shape as the receipts: RLS on, no client access,
--    service_role SELECT only; the one writer is the function below.
-- 2. fn_ca_record_engine_deploy_containment(target, shas): service_role only.
--    It binds the latest SHIPPED receipt for the target and keeps only SHAs
--    that are unshipped attempts recorded in the 48 h before that receipt, so a
--    caller cannot record a shipped row, a later attempt or an unknown SHA.
--    Called by scripts/ci/record-engine-release-containment.mjs after the
--    receipt in auto-deploy-hetzner.yml (best effort, never fails a release).
-- 3. fn_sp_daily_metrics_compute: an unshipped attempt is also "superseded"
--    when a shipped attempt within 12 h after it contains its target.
--    Exact preimage e6e191c1 (20261210154729) and one exact anchor; nothing
--    else in the function changes; the max_degraded_run measurement and run
--    rules are retained byte-for-byte and asserted below. Stored digests are
--    not rewritten.
--
-- No backfill: SQL cannot prove ancestry. Containment is recorded from git by
-- the release workflow from the next release on.
--
-- @live-proof: to_regclass('public.ca_engine_release_containment') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ca_engine_release_containment'::regclass) AND NOT has_table_privilege('anon', 'public.ca_engine_release_containment', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.ca_engine_release_containment', 'SELECT') AND NOT has_table_privilege('service_role', 'public.ca_engine_release_containment', 'INSERT')
-- @live-proof: md5(pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) = '0924c684291a51c4ed8b5b414c43764a'
-- @live-proof: has_function_privilege('service_role', 'public.fn_ca_record_engine_deploy_containment(text,text[])', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_record_engine_deploy_containment(text,text[])', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_record_engine_deploy_containment(text,text[])', 'EXECUTE')
-- @probe-exempt: public.fn_sp_daily_metrics_compute the full cross-product daily assembler historically measured 238-264 seconds, beyond the 8s install budget; the exact postimage md5 is proved instead
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE IF NOT EXISTS public.ca_engine_release_containment (
  id bigserial PRIMARY KEY,
  shipped_attempt_id bigint NOT NULL REFERENCES public.ca_engine_deploy_attempts (id),
  contained_sha text NOT NULL CHECK (contained_sha ~ '^[0-9a-f]{40}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shipped_attempt_id, contained_sha)
);

COMMENT ON TABLE public.ca_engine_release_containment IS
  'Insert-only: a shipped engine release receipt and an earlier unshipped attempt target it was proved '
  '(git merge-base --is-ancestor) to contain. Written only by fn_ca_record_engine_deploy_containment.';

ALTER TABLE public.ca_engine_release_containment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_engine_release_containment FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ca_engine_release_containment TO service_role;
REVOKE ALL ON SEQUENCE public.ca_engine_release_containment_id_seq FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_record_engine_deploy_containment(p_target_sha text, p_contains_shas text[])
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.ca_engine_deploy_attempts%ROWTYPE;
BEGIN
  IF p_target_sha IS NULL OR p_target_sha !~ '^[0-9a-f]{40}$' THEN
    RAISE EXCEPTION 'fn_ca_record_engine_deploy_containment: a full lowercase target sha is required'
      USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_row FROM public.ca_engine_deploy_attempts
   WHERE target_sha = p_target_sha AND shipped
   ORDER BY at DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fn_ca_record_engine_deploy_containment: no shipped receipt for %', p_target_sha
      USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.ca_engine_release_containment (shipped_attempt_id, contained_sha)
  SELECT DISTINCT v_row.id, a.target_sha
    FROM public.ca_engine_deploy_attempts a
   WHERE a.target_sha = ANY (COALESCE(p_contains_shas, '{}'::text[]))
     AND a.target_sha ~ '^[0-9a-f]{40}$'
     AND a.target_sha <> p_target_sha
     AND NOT a.shipped
     AND a.at < v_row.at
     AND a.at >= v_row.at - interval '48 hours'
  ON CONFLICT (shipped_attempt_id, contained_sha) DO NOTHING;
  RETURN v_row.id;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_record_engine_deploy_containment(text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_record_engine_deploy_containment(text, text[]) TO service_role;

-- @probe-for: public.fn_ca_record_engine_deploy_containment
DO $probe$
DECLARE v_target text; v_failed text; v_id bigint;
BEGIN
  -- The latest shipped receipt and an unshipped attempt of the 48 h before it,
  -- when production has one; the writer must bind that receipt either way.
  SELECT target_sha INTO v_target FROM public.ca_engine_deploy_attempts
   WHERE shipped AND target_sha ~ '^[0-9a-f]{40}$' ORDER BY at DESC, id DESC LIMIT 1;
  IF v_target IS NOT NULL THEN
    SELECT a.target_sha INTO v_failed FROM public.ca_engine_deploy_attempts a
     WHERE NOT a.shipped AND a.target_sha ~ '^[0-9a-f]{40}$'
       AND a.at < (SELECT max(at) FROM public.ca_engine_deploy_attempts WHERE target_sha = v_target AND shipped)
     ORDER BY a.at DESC LIMIT 1;
    v_id := public.fn_ca_record_engine_deploy_containment(v_target, ARRAY[v_failed, 'ffffffffffffffffffffffffffffffffffffffff']);
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'DEPLOY_CONTAINMENT_PROBE_NO_RECEIPT';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $edit$
DECLARE
  v text;
  anchor text := $a$AND y.target_sha = substring(x.reason from 'protected main had moved to ([0-9a-f]{40})')$a$;
BEGIN
  v := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
  IF md5(v) IS DISTINCT FROM 'e6e191c11b0057f41c3b9f6e1b673e6a' THEN
    RAISE EXCEPTION 'DEPLOY_CONTAINMENT_PREIMAGE_CHANGED: fn_sp_daily_metrics_compute';
  END IF;
  IF (length(v) - length(replace(v, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'DEPLOY_CONTAINMENT_ANCHOR_CHANGED: fn_sp_daily_metrics_compute';
  END IF;
  EXECUTE replace(v, anchor, $b$AND (y.target_sha = substring(x.reason from 'protected main had moved to ([0-9a-f]{40})')
                                          OR (y.at > x.at AND EXISTS (
                                                SELECT 1 FROM public.ca_engine_release_containment c
                                                 WHERE c.shipped_attempt_id = y.id AND c.contained_sha = x.target_sha)))$b$);
  IF (length(v) - length(replace(v, 'max_degraded_run', '')))
     IS DISTINCT FROM (length(pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure))
       - length(replace(pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure), 'max_degraded_run', ''))) THEN
    RAISE EXCEPTION 'DEPLOY_CONTAINMENT_DROPPED_MAX_DEGRADED_RUN: fn_sp_daily_metrics_compute';
  END IF;
  IF md5(pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) IS DISTINCT FROM '0924c684291a51c4ed8b5b414c43764a' THEN
    RAISE EXCEPTION 'DEPLOY_CONTAINMENT_POSTIMAGE_MISMATCH: fn_sp_daily_metrics_compute';
  END IF;
END;
$edit$;

COMMIT;
