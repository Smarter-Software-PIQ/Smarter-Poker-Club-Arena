-- 20261231222712_certification_cleanup_locks_every_club_before_it_writes.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A TEST ACCOUNT'S CLEANUP LOCKS EVERY CLUB BEFORE IT WRITES (alert 466773).
--
-- On 2026-12-31 at 21:50:44Z the release check failed with "deadlock detected".
-- cleanup_reserved_certification_account removes the account's row in club
-- 2a1132b9 and then its other rows. The first delete locks that club's member
-- list and, through the member-count triggers, its union's row. The second
-- then waits for club a41434bb's member list. A player joining a41434bb held
-- that list and was waiting for the same union row. Both clubs are in union
-- fade0000. The joiner lost.
--
-- The cleanup now takes the member-list lock of every club the account is in,
-- in club order, before it writes anything. A joiner holds one such lock, so
-- the two can wait for each other no longer.
--
-- LOCKS: none on tables. MONEY: none. ENGINE: does not call this function.
-- @replaces-md5: public.cleanup_reserved_certification_account(uuid)=0a79a763ca0587592923b37d90a55b3e
-- @live-proof: md5(pg_get_functiondef('public.cleanup_reserved_certification_account(uuid)'::regprocedure)) = 'f44d997ddd8b9a49d6938f9b77a65759'

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $patch$
DECLARE
  c_after constant text := E'  PERFORM public.fn_club_membership_lock(p_user_id);\n';
  c_locks constant text := $locks$  -- Every club this identity is in, before any row is written: a delete locks
  -- its club, then its union row, so a second club's lock came after the union
  -- row and deadlocked with a player joining that club (2026-12-31).
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || m.club, 0))
    FROM (SELECT DISTINCT club_id::text AS club FROM public.club_members
           WHERE user_id = p_user_id ORDER BY 1) m;
$locks$;
  v_def text := pg_get_functiondef('public.cleanup_reserved_certification_account(uuid)'::regprocedure);
BEGIN
  IF md5(v_def) <> '0a79a763ca0587592923b37d90a55b3e' THEN
    RAISE EXCEPTION 'CERTIFICATION_CLEANUP_LOCK_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(v_def, c_after, c_after || c_locks);
  IF md5(pg_get_functiondef('public.cleanup_reserved_certification_account(uuid)'::regprocedure))
     <> 'f44d997ddd8b9a49d6938f9b77a65759' THEN
    RAISE EXCEPTION 'CERTIFICATION_CLEANUP_LOCK_POSTIMAGE_MISMATCH';
  END IF;
END $patch$;

-- @probe-for: public.cleanup_reserved_certification_account
DO $probe$
BEGIN
  IF (public.cleanup_reserved_certification_account(gen_random_uuid())->>'already_removed') IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Unexpected certification probe response';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
