-- 20261211150000_a_versioned_app_rpc_is_a_door_not_an_unrun_check
--
-- A VERSIONED APP RPC IS A DOOR, NOT AN UNRUN CHECK (2026-12-11)
--
-- Why it broke
-- On 2026-12-09 World Hub shipped reward_integrity_snapshot_v1 (migrations
-- 20261209173053 reward_integrity_snapshot and 20261209174204
-- reward_integrity_bounded_receipt_plan). It is the Rewards admin API reader:
-- src/lib/rewards/financialIntegrity.mjs calls it with the streak and mission
-- hashes it wants checked, it is SECURITY DEFINER and service_role only, and
-- it is not a Club Arena chip-ledger sweep. Its name contains "integrity", so
-- fn_ca_orphaned_checks listed it and fn_ca_orphaned_checks_watch opened drift
-- incident orphaned-checks:2026-12-10 at 06:18 UTC and, after that one aged
-- out unverified, orphaned-checks:2026-12-11 (e1bedf07), whose 20 minute
-- deadline put it on the daily digest as "1 drift incidents are open past
-- their deadline".
--
-- Why it keeps coming back
-- The detector picks candidates by name and then excludes other products by a
-- hand-kept prefix list ('^(trivia_|pnm_)', added 2026-11-25 after
-- trivia_integrity_review_queue_v1 and trivia_record_integrity_signal_v1 did
-- exactly the same thing). Every new World Hub product with a new prefix and
-- a word like integrity or audit in one function name reopens the same false
-- incident, and each time someone adds one more prefix or one more exemption.
--
-- What changes
-- The rule is now structural. World Hub's app RPCs are versioned API
-- contracts: their names end in _v<digits> (trivia_*_v1, reward_*_v1). No
-- Club Arena sweep check is versioned that way, and Club Arena checks carry
-- the fn_ prefix. So a candidate whose name ends in _v<digits> and does NOT
-- start with fn_ is an app door and is not a candidate. A Club Arena fn_
-- check stays monitored even if someone versions it. The prefix list and the
-- argument-name door test are kept unchanged, and the reward RPC also gets an
-- explicit exemption row with its reason, so the audit trail names it.
--
-- Law: tests/a-versioned-app-rpc-is-a-door-not-an-unrun-check.law.test.ts

-- @replaces-md5: public.fn_ca_orphaned_checks()=3d338bd281c8521fbf546f897e1716bd
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure)) = 'b1b9c861edafb4fcede097c9f00738e7'
-- @live-proof: EXISTS (SELECT 1 FROM public.ca_check_sweep_exemptions WHERE proname = 'reward_integrity_snapshot_v1')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure)) <> '3d338bd281c8521fbf546f897e1716bd' THEN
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
       /* A VERSIONED APP RPC IS A DOOR (2026-12-11). A name ending in
          _v<digits> is a World Hub API contract the app calls
          (reward_integrity_snapshot_v1 opened drift e1bedf07). Club Arena
          checks carry fn_, so an fn_ check stays monitored even if versioned. */
       AND (p.proname LIKE 'fn\_%' OR p.proname !~ '_v[0-9]+$')
       /* A DOOR IS NOT A CHECK. A function taking an actor, an op id, a
          case id, a request id, a supplied value or a session id is an
          app-called RPC or helper, not a fleet-wide scheduled sweep. */
       AND pg_get_function_identity_arguments(p.oid) !~ '(p_actor|p_op_id|p_case_id|p_request_id|p_value|p_session_id)'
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
VALUES ('reward_integrity_snapshot_v1',
        'World Hub Rewards admin API reader (src/lib/rewards/financialIntegrity.mjs), service_role only, called with the hashes to check; an app door, not a Club Arena chip-ledger sweep check')
ON CONFLICT (proname) DO NOTHING;

REVOKE ALL ON FUNCTION public.fn_ca_orphaned_checks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_orphaned_checks() TO service_role;

COMMIT;
