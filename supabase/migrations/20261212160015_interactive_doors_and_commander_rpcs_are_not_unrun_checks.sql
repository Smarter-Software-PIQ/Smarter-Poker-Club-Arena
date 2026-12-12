-- 20261212160015_interactive_doors_and_commander_rpcs_are_not_unrun_checks.sql
--
-- AN INTERACTIVE DOOR OR COMMANDER RPC IS NOT AN UNRUN CHECK (2026-12-12)
--
-- Why it broke (drift 5725b8a4-1376-4f5c-8f1b-692c28bf294d, 2026-12-12 06:18 UTC)
-- On 2026-12-11:
--   1. Club Commander installed `commander_floor_sandbox_audit(p_venue integer)`
--      (20261211203500_commander_floor_sandbox_flag.sql), the service_role-only
--      sandbox verification RPC behind `GET /api/commander/floor/sandbox-status`.
--   2. Club Arena installed operator UI doors `fn_ca_integrity_review_queue`
--      and `fn_ca_integrity_escalate_pair` (20261211150730 + 20261211232145),
--      both authenticated-executable doors gated on `public.fn_caller_session_is_live()`
--      and `fn_ca_can_review_club_integrity_queue(p_club_id)`.
-- None of the three is a Club Arena fleet-wide sweep check, yet
-- `fn_ca_orphaned_checks()` listed all three at 06:18 UTC, opening drift
-- incident `5725b8a4` past its 20-minute deadline on the morning digest.
--
-- Why it keeps coming back
--   1. `public` is shared across products. `fn_ca_orphaned_checks()` excluded
--      `trivia_` and `pnm_` prefixes and non-`fn_` `_v<digits>` World Hub RPCs,
--      but omitted the `commander_` product prefix (Club Commander).
--   2. Every browser/operator-callable money, role, and review RPC door now
--      grants EXECUTE to `authenticated` and invokes `public.fn_caller_session_is_live()`
--      (20261211015845 / 20261211232145). Zero of 145 live-session doors are
--      scheduled sweeps; they are interactive caller-scoped doors by construction.
--      Requiring `has_function_privilege('authenticated', p.oid, 'EXECUTE')`
--      alongside `p.prosrc ~ 'fn_caller_session_is_live\s*\('` keeps any
--      service_role-only security-posture audit that inspects `fn_caller_session_is_live`
--      fully monitored.
--   3. No build-time CI law checked new migration functions against
--      `fn_ca_orphaned_checks()` before merge.
--
-- What changes
--   1. `fn_ca_orphaned_checks()` structurally excludes `^commander_` product
--      RPCs and `authenticated`-executable RPCs invoking `fn_caller_session_is_live()`,
--      while keeping every older rule verbatim and monitoring all real Club Arena checks.
--   2. Explicit audit-trail rows are inserted idempotently into
--      `public.ca_check_sweep_exemptions` for all three functions.
--   3. Build-time CI law `tests/an-interactive-door-or-commander-rpc-is-not-an-unrun-check.law.test.ts`
--      and native PG17 proof `scripts/ci/test-orphaned-checks-and-sms-registry-scrub-postgres.py`
--      block unscheduled/unexempted check functions before merge.

-- @replaces-md5: public.fn_ca_orphaned_checks()=b1b9c861edafb4fcede097c9f00738e7
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure)) = '017f27b1667e17a378553ff7cc7b5b98' AND (SELECT count(*) = 3 FROM public.ca_check_sweep_exemptions WHERE proname IN ('commander_floor_sandbox_audit', 'fn_ca_integrity_review_queue', 'fn_ca_integrity_escalate_pair')) AND NOT EXISTS (SELECT 1 FROM public.fn_ca_orphaned_checks())

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure)) <> 'b1b9c861edafb4fcede097c9f00738e7' THEN
    RAISE EXCEPTION 'fn_ca_orphaned_checks pre-image drifted; merge the newer body before replacing it';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_orphaned_checks()
 RETURNS TABLE(proname text, args text, why text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH sweep AS (
    SELECT COALESCE(
      (SELECT pg_get_functiondef(p.oid)
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname='public' AND p.proname='fn_ca_conservation_sweep'
        LIMIT 1), '') AS body
  ),
  candidates AS (
    SELECT p.oid AS oid, p.proname::text AS pn,
           pg_get_function_identity_arguments(p.oid) AS ar
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.prokind = 'f'
       AND p.prorettype <> 'trigger'::regtype
       AND p.proname ~ '(conservation|_check$|_audit$|_watch$|integrity)'
       AND p.proname NOT LIKE '%selftest%'
       /* Non-Club-Arena product RPC prefixes (World Hub Trivia, Poker Near Me)
          share the public schema but are not Club Arena chip-ledger sweeps
          (2026-11-25: trivia_integrity_review_queue_v1 and
          trivia_record_integrity_signal_v1 falsely opened drift a1fb53c2). */
       AND p.proname !~ '^(trivia_|pnm_)'
       /* Club Commander product RPCs share the public schema (like trivia_ and
          pnm_) for live brick-and-mortar room operations, not Club Arena
          chip-ledger sweeps (2026-12-12: commander_floor_sandbox_audit opened
          drift 5725b8a4). */
       AND p.proname !~ '^commander_'
       /* A VERSIONED APP RPC IS A DOOR (2026-12-11). A name ending in
          _v<digits> is a World Hub API contract the app calls
          (reward_integrity_snapshot_v1 opened drift e1bedf07). Club Arena
          checks carry fn_, so an fn_ check stays monitored even if versioned. */
       AND (p.proname LIKE 'fn\_%' OR p.proname !~ '_v[0-9]+$')
       /* A DOOR IS NOT A CHECK. A function taking an actor, an op id, a
          case id, a request id, a supplied value or a session id is an
          app-called RPC or helper, not a fleet-wide scheduled sweep. */
       AND pg_get_function_identity_arguments(p.oid) !~ '(p_actor|p_op_id|p_case_id|p_request_id|p_value|p_session_id)'
       /* AN INTERACTIVE SESSION-GATED RPC IS A DOOR, NOT A SWEEP (2026-12-12).
          An authenticated-executable RPC that invokes fn_caller_session_is_live()
          is a browser/operator door requiring a live caller session (20261211015845),
          not a service_role scheduled sweep (fn_ca_integrity_review_queue and
          fn_ca_integrity_escalate_pair opened drift 5725b8a4). Requiring
          authenticated EXECUTE keeps service_role posture audits monitored. */
       AND NOT (
         has_function_privilege('authenticated', p.oid, 'EXECUTE')
         AND p.prosrc ~ 'fn_caller_session_is_live\s*\('
       )
  )
  SELECT c.pn, c.ar,
         'exists but nothing runs it: no cron entry, not called by fn_ca_conservation_sweep, and no exemption reason'
    FROM candidates c, sweep s
   WHERE NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.command LIKE '%' || c.pn || '%')
     /* A CHECK ANOTHER FUNCTION CALLS IS RUN. The weekly cascade calls
        fn_union_settlement_conservation_assert between its rounds; nothing
        in cron names it, and it is not orphaned. */
     AND NOT EXISTS (SELECT 1 FROM pg_proc q JOIN pg_namespace qn ON qn.oid = q.pronamespace
                      WHERE qn.nspname = 'public' AND q.oid <> c.oid
                        AND q.prosrc LIKE '%' || c.pn || '%')
     AND position(c.pn IN s.body) = 0
     AND NOT EXISTS (SELECT 1 FROM public.ca_check_sweep_exemptions e WHERE e.proname = c.pn)
   ORDER BY 1;
$function$;

INSERT INTO public.ca_check_sweep_exemptions (proname, reason)
VALUES
  ('commander_floor_sandbox_audit',
   'Club Commander floor sandbox verification RPC (pages/api/floor/sandbox-status.js, service_role only, takes p_venue); live room sandbox guard, not a Club Arena chip-ledger sweep check'),
  ('fn_ca_integrity_review_queue',
   'Club Arena operator UI reader door (20261211150730/20261211232145, authenticated-executable, gated on fn_caller_session_is_live() and p_club_id); answers an interactive operator review request, not a scheduled sweep'),
  ('fn_ca_integrity_escalate_pair',
   'Club Arena operator UI decision door (20261211150730/20261211232145, authenticated-executable, gated on fn_caller_session_is_live() and p_club_id); opens anti_cheat_flags rows on operator action, not a scheduled sweep')
ON CONFLICT (proname) DO NOTHING;

REVOKE ALL ON FUNCTION public.fn_ca_orphaned_checks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_orphaned_checks() TO service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure)) <> '017f27b1667e17a378553ff7cc7b5b98' THEN
    RAISE EXCEPTION 'fn_ca_orphaned_checks post-image mismatch: got %',
      md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure));
  END IF;
END
$post$;

COMMIT;
