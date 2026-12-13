-- @live-proof: strpos(pg_get_functiondef('public.fn_close_account(uuid)'::regprocedure), 'DELETE FROM public.account_sign_in_devices sd WHERE sd.user_id = p_user_id;') > 0 AND md5((SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_close_account(uuid)'::regprocedure)) = 'e912e68ca2182dc46685c263ba8b44a3'
--
-- 20261211215247_closing_an_account_forgets_its_sign_in_devices.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- CLOSING AN ACCOUNT FORGETS THE BROWSERS IT SIGNED IN FROM (security review
-- 2026-12-11).
--
-- DEPENDS ON 20261211200557_a_player_is_told_when_a_new_device_signs_in_and_can_sign_out
-- (Club Arena #13211, lane account-security), which creates
-- public.account_sign_in_devices: one row per (account, browser) with the
-- browser's label and when it last signed in. This file REFUSES to install
-- until that table exists, so it cannot land ahead of it.
--
-- WHAT WAS WRONG: public.fn_close_account removes the closed person's
-- non-financial rows (friendships, sessions, two-factor factors, push
-- subscriptions, notification settings, notifications, avatar and media), but
-- it predates account_sign_in_devices and left those rows behind: a closed
-- account kept a list of the devices it used.
--
-- THE FIX, the repo's way for this function (as 20261011051132 did): check
-- the INSTALLED body by md5(prosrc), replace one anchor in it, install the
-- result, check the new md5. One DELETE is added, beside the two-factor
-- factors and after every refusal check, so the law in
-- tests/an-account-closes-without-touching-the-books.law.test.ts still holds:
-- it refuses before it writes, touches no balance, journal or journal-anchor
-- row, and its grants (service_role only) and money-registry entry ('system')
-- are unchanged. The count lands in the closure summary under
-- 'account_sign_in_devices'.
--
-- fn_close_account has no owning lane in ops/ownership.json (main, and
-- #13211's head); the table it now clears belongs to lane account-security.
--
-- WHAT A USER OR ROOM WILL NOTICE: nothing. A closed account's device list is
-- gone. No chip, balance or journal moves.
-- Proof: scripts/dev/probe-close-account-forgets-sign-in-devices-pg17.py.
-- periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $preimage$
BEGIN
  IF to_regclass('public.account_sign_in_devices') IS NULL THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT_DEVICES_PRECONDITION: public.account_sign_in_devices does not exist; install 20261211200557 (Club Arena #13211) first';
  END IF;
  IF md5((SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_close_account(uuid)'::regprocedure))
       IS DISTINCT FROM '9074d13b81c1bb07c01826cd2155846e' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT_DEVICES_PREIMAGE: fn_close_account is not the body this file was written against';
  END IF;
END
$preimage$;

DO $close$
DECLARE
  v_definition text := pg_get_functiondef('public.fn_close_account(uuid)'::regprocedure);
  v_anchor constant text := $a$  DELETE FROM public.user_mfa_factors m WHERE m.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('user_mfa_factors', v_n);
$a$;
  v_added constant text := $b$  DELETE FROM public.account_sign_in_devices sd WHERE sd.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('account_sign_in_devices', v_n);
$b$;
BEGIN
  IF (length(v_definition) - length(replace(v_definition, v_anchor, ''))) <> length(v_anchor) THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT_DEVICES_ANCHOR: the two-factor delete is not in fn_close_account exactly once';
  END IF;
  EXECUTE replace(v_definition, v_anchor, v_anchor || v_added);
  IF md5((SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_close_account(uuid)'::regprocedure))
       IS DISTINCT FROM 'e912e68ca2182dc46685c263ba8b44a3' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT_DEVICES_POSTIMAGE: fn_close_account did not install as written';
  END IF;
END
$close$;

-- @probe-for: public.fn_close_account
DO $probe$
DECLARE v_result jsonb;
BEGIN
  -- An id with no profile: the body compiles and runs its first statements;
  -- the closure path itself is proven by the PG17 probe named above, because
  -- closing a real fixture account here would write profiles and auth rows.
  v_result := public.fn_close_account(gen_random_uuid());
  IF v_result ->> 'reason' IS DISTINCT FROM 'profile_not_found' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT_DEVICES_PROBE: unexpected answer %', v_result;
  END IF;
  PERFORM 1 FROM public.account_sign_in_devices sd WHERE sd.user_id = gen_random_uuid();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
