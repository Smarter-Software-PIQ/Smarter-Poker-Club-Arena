-- 20270101101947_knockout_evidence_is_read_before_the_finish_takes_its_locks.sql
--
-- KNOCKOUT EVIDENCE IS READ BEFORE THE FINISH TAKES ITS LOCKS (2027-01-01, alert 467018)
--
-- WHY. When a mystery bounty event finishes, fn_bounty_candidate_completion_status_v1 proves every
-- knockout from before the bounties opened, from the stored hand of each. Those hands are hours old
-- and come from disk. The finish does this while it holds rows in clubs, player_stats, profiles and
-- tournament_bounty_awards: on January 1 at 05:25Z a player's bounty pick and a reveal waited on
-- them until they failed at their 8 second limit.
--
-- MEASURED on production on January 1, read only, first read and then again:
--   Prime Time Free Buy       1,266 knockouts, 1,148 of them before the bounties   4,220 ms    587 ms
--   100 Chip Mystery Bounty     372 knockouts,   337 of them before the bounties   1,086 ms    182 ms
--   10 Chip Mystery Bounty      231 knockouts,   212 of them before the bounties     620 ms    105 ms
--   Midnight Free Buy (a knockout event, every one already recorded)                  30 ms      6 ms
--
-- WHAT. fn_prepare_tournament_terminal_request is the call the engine makes immediately before the
-- finish, in a transaction of its own. It now asks the same question first, before it takes the
-- lease row, the settlement lane or any request row, so the slow first read holds nobody up. Its
-- answer is not used: fn_mystery_bounty_settle and fn_finalize_bounty_pool still ask again under
-- their own locks and still refuse on their own. No proof is skipped, kept or weakened. An event
-- without bounties answers at once.
--
-- No row is written by this file.
-- Proof on PostgreSQL: tests/knockout-evidence-is-read-before-the-locks.pg.law.test.ts
--
-- @replaces-md5: public.fn_prepare_tournament_terminal_request(uuid,jsonb,uuid)=0a6e96cd882dabb2f100a999cd8ced8b
-- @live-proof: md5(pg_get_functiondef('public.fn_prepare_tournament_terminal_request(uuid,jsonb,uuid)'::regprocedure)) = '31abca1a8ec94821496657c7c0c597ea'
-- @live-proof: NOT has_function_privilege('anon','public.fn_prepare_tournament_terminal_request(uuid,jsonb,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_prepare_tournament_terminal_request(uuid,jsonb,uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_prepare_tournament_terminal_request(uuid,jsonb,uuid)','EXECUTE')
-- @probe-exempt: public.fn_prepare_tournament_terminal_request writes a live event's finish request; executed before and after in tests/knockout-evidence-is-read-before-the-locks.pg.law.test.ts
BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_prepare_tournament_terminal_request(uuid,jsonb,uuid)'::regprocedure);
  c_old constant text := $t$  v_event:=(p_request->>'tournamentId')::uuid;
  PERFORM smarter_private.assert_terminal_request_generation(v_event,p_generation);
$t$;
  c_new constant text := $t$  v_event:=(p_request->>'tournamentId')::uuid;
  -- A mystery event's finish proves every knockout from before its bounties opened. Read that
  -- evidence here first, while nothing is held: from disk it takes seconds. The finish still
  -- proves it itself, under its own locks. An event without bounties answers at once.
  PERFORM public.fn_bounty_candidate_completion_status_v1(v_event);
  PERFORM smarter_private.assert_terminal_request_generation(v_event,p_generation);
$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '0a6e96cd882dabb2f100a999cd8ced8b' THEN
    RAISE EXCEPTION 'KNOCKOUT_EVIDENCE_PREIMAGE_MISMATCH: fn_prepare_tournament_terminal_request';
  END IF;
  v_def := replace(v_def, c_old, c_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.fn_prepare_tournament_terminal_request(uuid,jsonb,uuid)'::regprocedure))
     IS DISTINCT FROM '31abca1a8ec94821496657c7c0c597ea' THEN
    RAISE EXCEPTION 'KNOCKOUT_EVIDENCE_POSTIMAGE_MISMATCH: fn_prepare_tournament_terminal_request';
  END IF;
END
$edit$;

COMMIT;
