-- 20261209054006_a_recovery_is_not_a_verified_fix.sql
--
-- WHAT THIS CHANGES, AND WHY (owner delegated the ruling 2026-12-08 23:23
-- Chicago: "THIS IS YOUR CALL, YOU MAKE ANY AND ALL DECISIONS"):
--
-- public.fn_sp_original_alert_proof answered verified=true, reviewed=true for
-- three kinds of evidence that only show the SYMPTOM cleared:
--   * alertmanager_resolved        Prometheus sent the resolved twin;
--   * local_runtime_resolved       a Mac scraper's next run succeeded;
--   * engine_crash_alarm_resolved  the engine came back up.
-- The digest then filed those alerts under "fixed". Measured before this file:
-- 337 Alertmanager firings in 14 days were "verified fixed" on nothing but the
-- alert clearing, and 47 reliability incidents closed after recurring three or
-- more times (one 95 times). A recovery says the symptom stopped; it says
-- nothing about the cause (CLAUDE.md 10.11 and 10.12).
--
-- The ruling: a recovery is never a verified fix. Those three kinds now answer
-- recovered=true with a "cause not yet verified fixed" recovery line and no
-- kind, the 20261208224511 recovered shape, so the digest shows them as
-- Recovered. A real fix still verifies: investigation_status='verified_fixed'
-- (kind verified_fixed) or a reviewed finding is unchanged.
--
-- Deliberately unchanged:
--   * openclaw_recovery_twin stays verified: it is the recovery notice of an
--     OpenClaw alert a person already marked verified_fixed, so the fix it
--     cites WAS verified.
--   * Queue closure: a recovered Alertmanager firing still leaves the work
--     queue as informational (alert-quality-rule-2026-10-31), and a
--     reliability incident still closes after 24 quiet hours with the reason
--     "24 hours without recurrence". Neither claims a fix.
--   * smarter_private.reliability_proved_source_resolution still lists
--     local_runtime_resolved and engine_crash_alarm_resolved; those kinds are
--     no longer produced, so a stale_unverified incident from those sources
--     reaches verifying only on a verified_fixed proof.
--
-- @live-proof: (SELECT md5(prosrc) = '6edac103fee701360b3dd5041483dfa4' FROM pg_proc WHERE oid = 'public.fn_sp_original_alert_proof(bigint)'::regprocedure) AND COALESCE((public.fn_sp_original_alert_proof(455090)->>'recovered')::boolean, false) AND NOT COALESCE((public.fn_sp_original_alert_proof(455090)->>'verified')::boolean, true) AND NOT COALESCE((public.fn_sp_original_alert_proof(455090)->>'reviewed')::boolean, true) AND COALESCE((public.fn_sp_original_alert_proof(451429)->>'recovered')::boolean, false) AND NOT COALESCE((public.fn_sp_original_alert_proof(451429)->>'verified')::boolean, true) AND public.fn_sp_original_alert_proof(448530)->>'kind' = 'openclaw_recovery_twin' AND COALESCE((public.fn_sp_original_alert_proof(448530)->>'verified')::boolean, false)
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
     IS DISTINCT FROM 'eb7f9e9337fb207f3c615a9b14f69fc8' THEN
    RAISE EXCEPTION 'RECOVERY_NOT_FIX_PREIMAGE_DRIFT: fn_sp_original_alert_proof changed since this file was written';
  END IF;
  c_old := ARRAY[
 $o$    SELECT closed.id::text INTO witness FROM public.operational_alert_events closed
    WHERE closed.source='alertmanager' AND closed.status='resolved'$o$,
 $o$    IF FOUND THEN kind:='alertmanager_resolved'; reference:='Matching resolved Alertmanager event '||witness; END IF;$o$,
 $o$    SELECT closed.id::text INTO witness FROM public.operational_alert_events closed
    WHERE closed.source=original.source AND closed.status='resolved'$o$,
 $o$    IF FOUND THEN kind:='local_runtime_resolved'; reference:='Matching resolved local runtime event '||witness; END IF;$o$,
 $o$    SELECT closed.id::text INTO witness FROM public.operational_alert_events closed
    WHERE closed.source='engine-crash-alarm' AND closed.status='resolved'$o$,
 $o$    IF FOUND THEN kind:='engine_crash_alarm_resolved'; reference:='Matching resolved engine-crash-alarm event '||witness; END IF;$o$,
 $o$  IF NOT verified AND NOT reviewed THEN
    IF original.status='resolved'$o$];
  c_new := ARRAY[
 $n$    SELECT closed.id::text, (closed.payload#>>'{alert,endsAt}')::timestamptz INTO witness, v_recovered_at FROM public.operational_alert_events closed
    WHERE closed.source='alertmanager' AND closed.status='resolved'$n$,
 $n$    -- a_recovery_is_not_a_verified_fix (2026-12-09): a matching resolved event
    -- says the alert cleared, not that its cause was fixed. RECOVERED, never verified.
    IF FOUND THEN v_recovery:='Recovered at '||to_char(v_recovered_at AT TIME ZONE 'America/Chicago','Mon DD HH12:MI AM')||' Chicago (matching resolved Alertmanager event '||witness||'); cause not yet verified fixed'; END IF;$n$,
 $n$    SELECT closed.id::text, (closed.payload->>'resolved_at')::timestamptz INTO witness, v_recovered_at FROM public.operational_alert_events closed
    WHERE closed.source=original.source AND closed.status='resolved'$n$,
 $n$    -- a_recovery_is_not_a_verified_fix (2026-12-09): the next clean run is a recovery, not a fix.
    IF FOUND THEN v_recovery:='Recovered at '||to_char(v_recovered_at AT TIME ZONE 'America/Chicago','Mon DD HH12:MI AM')||' Chicago (matching resolved local runtime event '||witness||'); cause not yet verified fixed'; END IF;$n$,
 $n$    SELECT closed.id::text, (closed.payload->>'resolved_at')::timestamptz INTO witness, v_recovered_at FROM public.operational_alert_events closed
    WHERE closed.source='engine-crash-alarm' AND closed.status='resolved'$n$,
 $n$    -- a_recovery_is_not_a_verified_fix (2026-12-09): an engine that came back is a recovery, not a fix.
    IF FOUND THEN v_recovery:='Recovered at '||to_char(v_recovered_at AT TIME ZONE 'America/Chicago','Mon DD HH12:MI AM')||' Chicago (matching resolved engine-crash-alarm event '||witness||'); cause not yet verified fixed'; END IF;$n$,
 $n$  IF NOT verified AND NOT reviewed AND v_recovered_at IS NULL THEN
    IF original.status='resolved'$n$];
  FOR i IN 1..array_length(c_old, 1) LOOP
    IF (length(v_p) - length(replace(v_p, c_old[i], ''))) / length(c_old[i]) <> 1 THEN
      RAISE EXCEPTION 'RECOVERY_NOT_FIX_ANCHOR_%: anchor did not match exactly once', i;
    END IF;
    v_p := replace(v_p, c_old[i], c_new[i]);
  END LOOP;
  EXECUTE v_p;
END
$edit$;

REVOKE ALL ON FUNCTION public.fn_sp_original_alert_proof(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_original_alert_proof(bigint) TO service_role;

-- @probe-for: public.fn_sp_original_alert_proof
-- The proof is probed on an id no alert can have, so the install reads no
-- production row: it must answer the not-found shape, and the new body must
-- compile without producing any of the three retired kinds.
DO $probe_recovery_not_fix$
DECLARE
  v jsonb;
  v_src text := (SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_sp_original_alert_proof(bigint)'::regprocedure);
BEGIN
  v := public.fn_sp_original_alert_proof(-1);
  IF v IS NULL OR (v->>'verified')::boolean IS DISTINCT FROM false OR (v->>'reviewed')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'RECOVERY_NOT_FIX_PROBE: a missing alert must be neither verified nor reviewed: %', v;
  END IF;
  IF strpos(v_src, 'kind:=''alertmanager_resolved''') > 0
     OR strpos(v_src, 'kind:=''local_runtime_resolved''') > 0
     OR strpos(v_src, 'kind:=''engine_crash_alarm_resolved''') > 0 THEN
    RAISE EXCEPTION 'RECOVERY_NOT_FIX_PROBE: a recovery kind still verifies';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_recovery_not_fix$;

DO $post$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_sp_original_alert_proof(bigint)'::regprocedure)
     IS DISTINCT FROM '6edac103fee701360b3dd5041483dfa4' THEN
    RAISE EXCEPTION 'RECOVERY_NOT_FIX_POSTIMAGE_MISMATCH fn_sp_original_alert_proof(bigint)';
  END IF;
END $post$;

COMMIT;
