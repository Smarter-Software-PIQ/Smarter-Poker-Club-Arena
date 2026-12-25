-- 20261225162037_a_cleared_financial_alert_is_not_a_verified_fix.sql
--
-- WHAT THIS CHANGES, AND WHY
--
-- 20261209054006 ruled that a recovery is never a verified fix and changed the
-- Alertmanager, local-runtime and engine-crash branches of
-- public.fn_sp_original_alert_proof. The financial-alert branch was missed: a
-- resolved financial alert still answered verified=true. Most financial alerts
-- close themselves. The owner's summary of December 24 therefore said 11 of 11
-- fn_ca_hand_gap_watch alerts were "verified fixed" on the evidence "p95 back
-- within the 250 ms budget", and said the same of alert 463803
-- (authoritative_hand_semantic_refusal) while its cause was still being
-- investigated. In ten days, 150 hand-gap copies closed this way.
--
-- A resolved financial alert now answers recovered=true with "cause not yet
-- verified fixed", the shape the other three branches use. A real fix still
-- verifies: investigation_status='verified_fixed' then names its pull request.
--
-- Unchanged: every other kind, every grant, and no row is written. Reliability
-- incidents still close after 24 quiet hours.
--
-- @replaces-md5: public.fn_sp_original_alert_proof(bigint)=3777f87d391f6c900b5c20d8924dbd04
-- @live-proof: (SELECT md5(prosrc) = '6383327efbbaec5f77aed2610fb7bffc' FROM pg_proc WHERE oid = 'public.fn_sp_original_alert_proof(bigint)'::regprocedure) AND COALESCE((public.fn_sp_original_alert_proof(463763)->>'verified')::boolean, false) AND public.fn_sp_original_alert_proof(463763)->>'kind' = 'verified_fixed' AND public.fn_sp_original_alert_proof(463763)->>'reference' LIKE '%#14350'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Anchored edits on the exact production body; refuse anything else.
DO $edit$
DECLARE
  v_p text := pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure);
  c_old text[]; c_new text[];
  i int;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_sp_original_alert_proof(bigint)'::regprocedure)
     IS DISTINCT FROM '3777f87d391f6c900b5c20d8924dbd04' THEN
    RAISE EXCEPTION 'CLEARED_NOT_FIXED_PREIMAGE_DRIFT: fn_sp_original_alert_proof changed since this file was written';
  END IF;
  c_old := ARRAY[
 $o$    SELECT financial.id::text INTO witness FROM public.financial_alerts financial$o$,
 $o$    IF FOUND THEN kind:='financial_alert'; reference:='Resolved financial alert '||witness; END IF;$o$];
  c_new := ARRAY[
 $n$    SELECT financial.id::text, financial.resolved_at INTO witness, v_recovered_at FROM public.financial_alerts financial$n$,
 $n$    -- a_cleared_financial_alert_is_not_a_verified_fix (2026-12-25): the alert
    -- cleared or its one case was settled; its cause may stand. RECOVERED.
    IF FOUND THEN v_recovery:='Recovered at '||to_char(v_recovered_at AT TIME ZONE 'America/Chicago','Mon DD HH12:MI AM')||' Chicago (resolved financial alert '||witness||'); cause not yet verified fixed'; END IF;$n$];
  FOR i IN 1..array_length(c_old, 1) LOOP
    IF (length(v_p) - length(replace(v_p, c_old[i], ''))) / length(c_old[i]) <> 1 THEN
      RAISE EXCEPTION 'CLEARED_NOT_FIXED_ANCHOR_%: anchor did not match exactly once', i;
    END IF;
    v_p := replace(v_p, c_old[i], c_new[i]);
  END LOOP;
  EXECUTE v_p;
END
$edit$;

REVOKE ALL ON FUNCTION public.fn_sp_original_alert_proof(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_original_alert_proof(bigint) TO service_role;

-- @probe-for: public.fn_sp_original_alert_proof
-- Probed on an id no alert can have, so the install reads no production row.
DO $probe_cleared_not_fixed$
DECLARE
  v jsonb;
  v_src text := (SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_sp_original_alert_proof(bigint)'::regprocedure);
BEGIN
  v := public.fn_sp_original_alert_proof(-1);
  IF v IS NULL OR (v->>'verified')::boolean IS DISTINCT FROM false OR (v->>'reviewed')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'CLEARED_NOT_FIXED_PROBE: a missing alert must be neither verified nor reviewed: %', v;
  END IF;
  IF strpos(v_src, 'kind:=''financial_alert''') > 0 THEN
    RAISE EXCEPTION 'CLEARED_NOT_FIXED_PROBE: a cleared financial alert still verifies';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_cleared_not_fixed$;

DO $post$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_sp_original_alert_proof(bigint)'::regprocedure)
     IS DISTINCT FROM '6383327efbbaec5f77aed2610fb7bffc' THEN
    RAISE EXCEPTION 'CLEARED_NOT_FIXED_POSTIMAGE_MISMATCH fn_sp_original_alert_proof(bigint)';
  END IF;
END $post$;

COMMIT;
