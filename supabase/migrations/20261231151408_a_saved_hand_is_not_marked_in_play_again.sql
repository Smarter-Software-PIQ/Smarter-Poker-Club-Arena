-- 20261231151408_a_saved_hand_is_not_marked_in_play_again.sql
--
-- A SAVED HAND IS NOT MARKED IN PLAY AGAIN.
--
-- When a hand save's reply is late, the engine sends the same save again. By the
-- time the second copy runs, the hand is saved, but its permit is still 'reserved'
-- until its post-commit work finishes. smarter_private.f06_hand_dispatch_guard
-- rewrote the hand's row in f06_hand_dispatch for that copy too, and the copy
-- then waited for its table row.
--
--   the copy:         f06_hand_dispatch row, then tables row
--   the post-commit:  tables row, then f06_hand_dispatch row
--                     (f06_accept_hand deletes it when the work is recorded)
--
-- PostgreSQL ended one of the two as a deadlock: 14 times from
-- 2026-12-30 20:07Z to 2026-12-31 15:02Z, always this pair of calls. Two of the
-- contexts name the DELETE of the dispatch row, the others the tables row.
-- 20261227033500 put the post-commit's table lock before its receipt; this is
-- the pair that remained.
--
-- FIX. A hand that already has its row in hand_atomic_commits returns before
-- the dispatch row is touched. The mark says "this hand's save is running", and
-- a saved hand has nothing left to run: the save's own core finds the same
-- row and answers with the stored result. The copy cannot arrive before the
-- first save commits, because assert_retained_hand_submission takes the hand's
-- advisory lock just before this guard.
--
-- Unchanged: a hand with no saved row is marked exactly as before, a
-- fenced permit is refused before the new test, and a hand without a permit is
-- refused as before. No row, amount or stack is changed by this file.
--
-- @replaces-md5: smarter_private.f06_hand_dispatch_guard(uuid,bigint)=efdb53d70cf631bd3179354e5caf1ec1
-- @live-proof: position('A_SAVED_HAND_IS_NOT_MARKED_AGAIN_20261231' IN pg_get_functiondef('smarter_private.f06_hand_dispatch_guard(uuid,bigint)'::regprocedure)) > 0 AND NOT has_function_privilege('anon','smarter_private.f06_hand_dispatch_guard(uuid,bigint)','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.f06_hand_dispatch_guard(uuid,bigint)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('smarter_private.f06_hand_dispatch_guard(uuid,bigint)'::regprocedure)) = 'e2d68883ac098e9fecd280e0aaa1d1c5'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE
  v_md5 text := md5(pg_get_functiondef('smarter_private.f06_hand_dispatch_guard(uuid,bigint)'::regprocedure));
BEGIN
  IF v_md5 IS DISTINCT FROM 'efdb53d70cf631bd3179354e5caf1ec1' THEN
    RAISE EXCEPTION 'f06_hand_dispatch_guard_preimage_refused: %', v_md5;
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION smarter_private.f06_hand_dispatch_guard(tid uuid, hn bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE h smarter_private.f06_hand_permits;
BEGIN
 SELECT * INTO h FROM smarter_private.f06_hand_permits WHERE table_id=tid AND hand_number=hn;
 IF FOUND THEN
 IF h.state IN ('never_started','aborted_unsettled') THEN RAISE EXCEPTION 'F06_HAND_PERMIT_FENCED' USING ERRCODE='55000'; END IF;
 IF h.state='reserved' THEN
 /* A_SAVED_HAND_IS_NOT_MARKED_AGAIN_20261231: a second copy of a saved hand
    must not hold the dispatch row while it waits for the table row its own
    post-commit work holds. */
 IF EXISTS(SELECT 1 FROM public.hand_atomic_commits c WHERE c.table_id=tid AND c.hand_number=hn) THEN RETURN; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('f06:hand:'||h.permit_id::text,0)) THEN RAISE EXCEPTION 'F06_HAND_DISPATCH_BUSY' USING ERRCODE='55P03'; END IF;
 INSERT INTO smarter_private.f06_hand_dispatch VALUES(h.permit_id,txid_current()) ON CONFLICT(permit_id) DO UPDATE SET xid=EXCLUDED.xid;
 END IF;
 ELSIF EXISTS(SELECT 1 FROM smarter_private.f06_operations WHERE source_table_id=tid AND state NOT IN ('acknowledged','withdrawn_before_manifest')) THEN
 RAISE EXCEPTION 'F06_UNPERMITTED_HAND' USING ERRCODE='55000';
 END IF;
END $function$;

REVOKE ALL ON FUNCTION smarter_private.f06_hand_dispatch_guard(uuid,bigint) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.f06_hand_dispatch_guard
DO $probe$
BEGIN
  -- No table and no hand: it finds no permit and no operation and answers
  -- nothing. NULL matches no row, so the probe reads neither table.
  PERFORM smarter_private.f06_hand_dispatch_guard(NULL, NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
