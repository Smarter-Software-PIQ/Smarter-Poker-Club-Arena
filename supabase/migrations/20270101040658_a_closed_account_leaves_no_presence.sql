-- 20270101040658_a_closed_account_leaves_no_presence.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A CLOSED ACCOUNT LEAVES NO PRESENCE.
--
-- WHAT WAS WRONG (measured read-only on production, 2027-01-01 04:05Z).
-- public.ca_presence_location (where an account last was) and
-- public.ca_presence_location_history (its trail) reference nothing, so no
-- delete cascades into them, and neither function that closes an account
-- removed their rows:
--   * cleanup_reserved_certification_account, retired branch: sets
--     profiles.status = 'deleted' and leaves the location row, the trail and
--     is_online = true. 53 location rows, 497 trail rows (17 accounts).
--   * the same function, full removal: deletes the auth user and leaves the
--     rows with no account at all. 193 location rows.
--   * fn_close_account (a person closing their own account): clears
--     is_online but not the two tables. No rows today; the tables are a day old.
-- Every one of the 246 rows belongs to a release-check test account. Nothing
-- shows them: the writer refuses a closed account and every reader skips one.
-- They are a closed account's data at rest, and they grew from 27 to 246 in
-- seven hours because each release check leaves more.
--
-- THE FIX. Both functions are patched in place the way 20261231222712 and
-- 20261211215247 did it: the installed definition is checked by md5, each
-- anchor must be in it exactly once, the new definition is checked by md5.
-- Nothing else in either body changes.
--   * certification cleanup, retired branch: delete both presence rows and
--     set is_online = false in the UPDATE that already sets the status.
--   * certification cleanup, full removal: delete both presence rows beside
--     the other per-account deletes.
--   * fn_close_account: delete both beside the pictures, after every refusal
--     check, counted in the closure summary like its other deletes.
--
-- SETTLED ONCE, here: presence rows whose account is closed or is gone
-- (no profile and no auth user). It refuses above 2,000 location rows or
-- 50,000 trail rows so it can never run wild; the tables hold 354 and 1,981.
-- NOT DONE, on purpose: about 5,940 closed profiles still read
-- is_online = true. profiles is an engine table; rewriting thousands of its
-- rows is outside tonight's risk limits, and no reader believes the flag
-- without a heartbeat under five minutes old.
--
-- LOCKS: row locks on the two presence tables only. No table lock, no DDL on
-- a table. MONEY: none; no balance, journal or ledger row is read for
-- writing or written. ENGINE: calls neither function and reads neither table.
-- INSTALL COST: the settlement reads two small tables (5 and 202 pages) with
-- one primary-key lookup per row into profiles and auth.users; both probes
-- call their function with an id nobody has and return at its first check.
-- periodic-work: none added.
--
-- @replaces-md5: public.cleanup_reserved_certification_account(uuid)=f44d997ddd8b9a49d6938f9b77a65759
-- @replaces-md5: public.fn_close_account(uuid)=1c8f90a42e77d1265fc95d44c95aa086
-- @live-proof: md5(pg_get_functiondef('public.cleanup_reserved_certification_account(uuid)'::regprocedure)) = '465c61a55f05841be27d5ae7a8a0401e' AND md5(pg_get_functiondef('public.fn_close_account(uuid)'::regprocedure)) = '2209e8d64aff6ba4650c9a42ffc7dbd1'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $patch$
DECLARE
  v_cleanup text := pg_get_functiondef('public.cleanup_reserved_certification_account(uuid)'::regprocedure);
  v_close text := pg_get_functiondef('public.fn_close_account(uuid)'::regprocedure);
  -- Certification cleanup, retired branch: the whole statement is replaced.
  c_retired_old constant text := $a1$      UPDATE public.profiles SET status = 'deleted', updated_at = now()
       WHERE id = p_user_id AND status IS DISTINCT FROM 'deleted';
$a1$;
  c_retired_new constant text := $n1$      -- A closed account leaves no presence (20270101040658): where it last
      -- was and its trail go with it, and it is no longer online.
      DELETE FROM public.ca_presence_location WHERE user_id = p_user_id;
      DELETE FROM public.ca_presence_location_history WHERE user_id = p_user_id;
      UPDATE public.profiles SET status = 'deleted', is_online = false, updated_at = now()
       WHERE id = p_user_id AND status IS DISTINCT FROM 'deleted';
$n1$;
  -- Certification cleanup, full removal: added after this line.
  c_removed_after constant text := $a2$  DELETE FROM public.rate_limits WHERE user_id = p_user_id;
$a2$;
  c_removed_add constant text := $n2$  -- Neither presence table references the account, so nothing cascades.
  DELETE FROM public.ca_presence_location WHERE user_id = p_user_id;
  DELETE FROM public.ca_presence_location_history WHERE user_id = p_user_id;
$n2$;
  -- Close Account: added after the pictures.
  c_close_after constant text := $a3$  DELETE FROM public.user_albums al WHERE al.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('user_albums', v_n);
$a3$;
  c_close_add constant text := $n3$  -- Where they last were, and the trail of where they had been.
  DELETE FROM public.ca_presence_location pl WHERE pl.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('ca_presence_location', v_n);
  DELETE FROM public.ca_presence_location_history ph WHERE ph.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('ca_presence_location_history', v_n);
$n3$;
  v_anchor text;
BEGIN
  IF to_regclass('public.ca_presence_location') IS NULL
     OR to_regclass('public.ca_presence_location_history') IS NULL THEN
    RAISE EXCEPTION 'CLOSED_ACCOUNT_PRESENCE_PRECONDITION: the presence tables of 20261231232220 are not installed';
  END IF;
  IF md5(v_cleanup) <> 'f44d997ddd8b9a49d6938f9b77a65759' THEN
    RAISE EXCEPTION 'CLOSED_ACCOUNT_PRESENCE_CLEANUP_PREIMAGE_MISMATCH: %', md5(v_cleanup);
  END IF;
  IF md5(v_close) <> '1c8f90a42e77d1265fc95d44c95aa086' THEN
    RAISE EXCEPTION 'CLOSED_ACCOUNT_PRESENCE_CLOSE_PREIMAGE_MISMATCH: %', md5(v_close);
  END IF;
  FOREACH v_anchor IN ARRAY ARRAY[c_retired_old, c_removed_after] LOOP
    IF (length(v_cleanup) - length(replace(v_cleanup, v_anchor, ''))) <> length(v_anchor) THEN
      RAISE EXCEPTION 'CLOSED_ACCOUNT_PRESENCE_CLEANUP_ANCHOR: not in the certification cleanup exactly once: %', v_anchor;
    END IF;
  END LOOP;
  IF (length(v_close) - length(replace(v_close, c_close_after, ''))) <> length(c_close_after) THEN
    RAISE EXCEPTION 'CLOSED_ACCOUNT_PRESENCE_CLOSE_ANCHOR: the album delete is not in fn_close_account exactly once';
  END IF;

  EXECUTE replace(replace(v_cleanup, c_retired_old, c_retired_new),
                  c_removed_after, c_removed_after || c_removed_add);
  EXECUTE replace(v_close, c_close_after, c_close_after || c_close_add);

  IF md5(pg_get_functiondef('public.cleanup_reserved_certification_account(uuid)'::regprocedure))
     <> '465c61a55f05841be27d5ae7a8a0401e' THEN
    RAISE EXCEPTION 'CLOSED_ACCOUNT_PRESENCE_CLEANUP_POSTIMAGE_MISMATCH';
  END IF;
  IF md5(pg_get_functiondef('public.fn_close_account(uuid)'::regprocedure))
     <> '2209e8d64aff6ba4650c9a42ffc7dbd1' THEN
    RAISE EXCEPTION 'CLOSED_ACCOUNT_PRESENCE_CLOSE_POSTIMAGE_MISMATCH';
  END IF;
END $patch$;

-- Settled once: the rows the two functions left behind before this file.
DO $settle$
DECLARE
  v_locations integer;
  v_trail integer;
BEGIN
  DELETE FROM public.ca_presence_location l
   WHERE EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = l.user_id AND p.status = 'deleted')
      OR (NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = l.user_id)
          AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = l.user_id));
  GET DIAGNOSTICS v_locations = ROW_COUNT;
  DELETE FROM public.ca_presence_location_history h
   WHERE EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = h.user_id AND p.status = 'deleted')
      OR (NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = h.user_id)
          AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = h.user_id));
  GET DIAGNOSTICS v_trail = ROW_COUNT;
  IF v_locations > 2000 OR v_trail > 50000 THEN
    RAISE EXCEPTION 'CLOSED_ACCOUNT_PRESENCE_SETTLEMENT_TOO_LARGE: % location rows, % trail rows', v_locations, v_trail;
  END IF;
  RAISE NOTICE 'closed-account presence settled: % location rows, % trail rows', v_locations, v_trail;
END $settle$;

-- @probe-for: public.cleanup_reserved_certification_account
-- @probe-for: public.fn_close_account
DO $probe$
DECLARE
  v_nobody constant uuid := gen_random_uuid();
BEGIN
  -- An id nobody has: each body compiles and answers at its first check. The
  -- closure paths are proven on a throwaway cluster by
  -- scripts/ci/test-a-closed-account-leaves-no-presence-postgres.py, because
  -- closing a real account here would write profiles and auth rows.
  IF (public.cleanup_reserved_certification_account(v_nobody)->>'already_removed') IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'CLOSED_ACCOUNT_PRESENCE_PROBE: unexpected certification cleanup answer';
  END IF;
  IF (public.fn_close_account(v_nobody)->>'reason') IS DISTINCT FROM 'profile_not_found' THEN
    RAISE EXCEPTION 'CLOSED_ACCOUNT_PRESENCE_PROBE: unexpected close account answer';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
