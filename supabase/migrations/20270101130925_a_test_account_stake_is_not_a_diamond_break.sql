-- A test account's stake is not a Diamond break.
--
-- WHY. On 2027-01-01 at 12:35Z the owner was told that one Diamond account did not reconcile.
-- No Diamond was missing: players, house and register each read 0 apart. The trial balance's
-- total row leaves the test accounts out of the player balances, and then counted their
-- stakes in the arena. At 12:27Z a certification account had put 2 Diamonds into an open
-- spins day, so the total read 2 apart until the next hourly snapshot (:10) stored them.
-- WHAT. Where the player row leaves the test accounts out, the total leaves their arena
-- stakes out too, with the same figures the player row already uses. A snapshot that does not
-- hold the split keeps the old sum. No other row, threshold, alert or balance changes, and a
-- real break in players or house still moves the total by its full amount.
-- Proof on PostgreSQL: tests/unit/aTestAccountStakeIsNotADiamondBreak.pg.test.ts
-- @replaces-md5: public.fn_ca_diamond_trial_balance(timestamp with time zone)=2171444b882302c41666eb00bad0682a
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_trial_balance(timestamp with time zone)'::regprocedure)) = 'c6a2a21cc4760e56278acc314b83c510'
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_diamond_trial_balance(timestamp with time zone)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_diamond_trial_balance(timestamp with time zone)','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_diamond_trial_balance(timestamp with time zone)','EXECUTE')
-- @probe-exempt: public.fn_ca_diamond_trial_balance adds up the whole Diamond register, longer than an install may take; executed in tests/unit/aTestAccountStakeIsNotADiamondBreak.pg.test.ts and every hour at :32 and :35
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_diamond_trial_balance(timestamp with time zone)'::regprocedure);
  c_old constant text := $t$  v_tot_now := v_tot_now + v_arena; v_tot_delta := v_tot_delta + COALESCE(v_delta, 0);
$t$;
  c_new constant text := $t$  -- THE TOTAL COUNTS THE SAME PEOPLE ALL THE WAY DOWN (2027-01-01). The player row leaves the
  -- test accounts out, so their stakes in the arena are left out of the total too. On 2027-01-01
  -- a test account had 2 Diamonds in an open spins day and the total read 2 apart.
  IF s0.id IS NOT NULL AND s0.register_supply IS NOT NULL AND s0.fixture_diamonds IS NOT NULL THEN
    v_tot_now := v_tot_now + v_arena - v_arena_fix;
    v_tot_delta := v_tot_delta + COALESCE(v_delta - v_arena_fix + COALESCE(s0.arena_fixture_diamonds, 0), 0);
  ELSE
    v_tot_now := v_tot_now + v_arena; v_tot_delta := v_tot_delta + COALESCE(v_delta, 0);
  END IF;
$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '2171444b882302c41666eb00bad0682a' THEN
    RAISE EXCEPTION 'DIAMOND_TRIAL_BALANCE_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef('public.fn_ca_diamond_trial_balance(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'c6a2a21cc4760e56278acc314b83c510' THEN
    RAISE EXCEPTION 'DIAMOND_TRIAL_BALANCE_POSTIMAGE_MISMATCH';
  END IF;
END
$edit$;

COMMIT;
