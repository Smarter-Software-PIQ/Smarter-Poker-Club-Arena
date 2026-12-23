-- 20261223023638_promo_cash_contributions_are_already_net_of_returned_uncalle.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: position('-COALESCE((p_facts->''returned_uncalled''' in pg_get_functiondef('public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure)) = 0 AND position('IF investment=0 AND (s->>''stack'')::numeric>base AND base>0 THEN investment:=base;END IF;' in pg_get_functiondef('public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure)) > 0 AND position('-COALESCE((p_facts->''returned_uncalled''' in pg_get_functiondef('public.fn_ca_promo_accept_cash_hand(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure)) = 0 AND position('-COALESCE((p_facts->''returned_uncalled''' in pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure)) = 0
--
-- PROMO CASH WINNINGS LEAKED INTO CASHABLE CHIPS ON UNCALLED-BET WINS
-- (owner report 2026-12-22, player Ciara223, KINGS CLUB #25450).
--
-- WHAT BROKE. Ciara223 started with 100% promotional chips (25.00 Union Promo
-- plus mini-game bonuses, 0.00 real deposits) and had earned only 20.05 / 50.00
-- in promo profit playthrough fees. Yet on cash table b0524fc8, 9 winning hands
-- (including 58df1e02, pot 5.50, rake 0.55; e2784903, pot 10.50, rake 1.05)
-- recorded ca_promo_profit_cash_positions.contribution = 0.00. Those wins were
-- treated as 0% promo-funded and leaked into unrestricted/cashable chips, which
-- then snowballed on subsequent pots to 60.94 cashable chips, allowing a 60.00
-- cashout request before playthrough was met.
--
-- WHY. HandController.returnUncalledBet() already decrements top.p.totalInvested
-- by `uncalled` before building `contributions` (matching weighted-contributed
-- rake in rake_records.player_contributions and rake_attributions.eligible_contribution).
-- For example, on hand 58df1e02, contributions[Ciara223] = 2 (already net of the
-- 5.5 uncalled bet) and returned_uncalled[Ciara223] = 5.5. All three Postgres
-- promo cash-hand functions subtracted returned_uncalled a SECOND time:
--   GREATEST(contributions - returned_uncalled, 0) = GREATEST(2 - 5.5, 0) = 0.
--
-- WHAT THIS CHANGES.
-- 1. Removes the erroneous second subtraction of `returned_uncalled` from
--    `contributions` in fn_ca_promo_profit_capture_cash,
--    fn_ca_promo_accept_cash_hand, and fn_ca_promo_integrity_accept_hand.
-- 2. Defense in depth: in fn_ca_promo_profit_capture_cash, if a player with
--    locked promo chips wins chips (`stack > base`) with `investment = 0`
--    (for example an ante/dead-blind steal), attribute the win proportionally
--    to their stack composition (`investment := base`) so locked promo profit
--    can never leak into cashable chips on a zero-contribution win.
-- All three functions are edited in place from their exact live preimages;
-- owner, security, volatility, grants and config stay unchanged.

BEGIN;

DO $migration$
DECLARE d text;o text;n text;before jsonb;after jsonb;
BEGIN
 -- 1. fn_ca_promo_profit_capture_cash
 d:=pg_get_functiondef('public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure);
 IF md5(d)<>'d11ecd1c50fcb66efc57f1dd0d68ebdf' THEN RAISE EXCEPTION 'promo_uncalled_capture_preimage_refused';END IF;
 SELECT jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proacl::text,p.proconfig) INTO before FROM pg_proc p WHERE p.oid='public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure;
 o:='investment:=GREATEST(COALESCE((p_facts->''contributions''->>(s->>''user_id''))::numeric,0)-COALESCE((p_facts->''returned_uncalled''->>(s->>''user_id''))::numeric,0),0);';
 n:='investment:=GREATEST(COALESCE((p_facts->''contributions''->>(s->>''user_id''))::numeric,0),0);'||E'\n  IF investment=0 AND (s->>''stack'')::numeric>base AND base>0 THEN investment:=base;END IF;';
 IF (length(d)-length(replace(d,o,'')))/length(o)<>1 THEN RAISE EXCEPTION 'promo_uncalled_capture_anchor_refused';END IF;
 d:=replace(d,o,n);
 EXECUTE d;
 SELECT jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proacl::text,p.proconfig) INTO after FROM pg_proc p WHERE p.oid='public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure;
 IF after IS DISTINCT FROM before THEN RAISE EXCEPTION 'promo_uncalled_capture_identity_changed';END IF;
 IF position('-COALESCE((p_facts->''returned_uncalled''' IN pg_get_functiondef('public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure))<>0 THEN RAISE EXCEPTION 'promo_uncalled_capture_not_installed';END IF;

 -- 2. fn_ca_promo_accept_cash_hand
 d:=pg_get_functiondef('public.fn_ca_promo_accept_cash_hand(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure);
 IF md5(d)<>'5897d52cac4892f71e28402dfe0323b1' THEN RAISE EXCEPTION 'promo_uncalled_accept_preimage_refused';END IF;
 SELECT jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proacl::text,p.proconfig) INTO before FROM pg_proc p WHERE p.oid='public.fn_ca_promo_accept_cash_hand(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure;
 o:='investment:=GREATEST(COALESCE((p_facts->''contributions''->>r.user_id::text)::numeric,0)'||E'\n    -COALESCE((p_facts->''returned_uncalled''->>r.user_id::text)::numeric,0),0);';
 n:='investment:=GREATEST(COALESCE((p_facts->''contributions''->>r.user_id::text)::numeric,0),0);';
 IF (length(d)-length(replace(d,o,'')))/length(o)<>1 THEN RAISE EXCEPTION 'promo_uncalled_accept_anchor_refused';END IF;
 d:=replace(d,o,n);
 EXECUTE d;
 SELECT jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proacl::text,p.proconfig) INTO after FROM pg_proc p WHERE p.oid='public.fn_ca_promo_accept_cash_hand(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure;
 IF after IS DISTINCT FROM before THEN RAISE EXCEPTION 'promo_uncalled_accept_identity_changed';END IF;
 IF position('-COALESCE((p_facts->''returned_uncalled''' IN pg_get_functiondef('public.fn_ca_promo_accept_cash_hand(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure))<>0 THEN RAISE EXCEPTION 'promo_uncalled_accept_not_installed';END IF;

 -- 3. fn_ca_promo_integrity_accept_hand
 d:=pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure);
 IF md5(d)<>'7aae434d113124793fd9a88b14918560' THEN RAISE EXCEPTION 'promo_uncalled_integrity_preimage_refused';END IF;
 SELECT jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proacl::text,p.proconfig) INTO before FROM pg_proc p WHERE p.oid='public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure;
 o:='investment:=GREATEST(COALESCE((p_facts->''contributions''->>(r->>''user_id''))::numeric,0)'||E'\n   -COALESCE((p_facts->''returned_uncalled''->>(r->>''user_id''))::numeric,0),0);';
 n:='investment:=GREATEST(COALESCE((p_facts->''contributions''->>(r->>''user_id''))::numeric,0),0);';
 IF (length(d)-length(replace(d,o,'')))/length(o)<>1 THEN RAISE EXCEPTION 'promo_uncalled_integrity_anchor_refused';END IF;
 d:=replace(d,o,n);
 EXECUTE d;
 SELECT jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proacl::text,p.proconfig) INTO after FROM pg_proc p WHERE p.oid='public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure;
 IF after IS DISTINCT FROM before THEN RAISE EXCEPTION 'promo_uncalled_integrity_identity_changed';END IF;
 IF position('-COALESCE((p_facts->''returned_uncalled''' IN pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure))<>0 THEN RAISE EXCEPTION 'promo_uncalled_integrity_not_installed';END IF;
END
$migration$;

-- Run each edited function once before COMMIT and unwind.
-- @probe-for: public.fn_ca_promo_profit_capture_cash
-- @probe-for: public.fn_ca_promo_accept_cash_hand
-- @probe-for: public.fn_ca_promo_integrity_accept_hand
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_profit_capture_cash(gen_random_uuid(), gen_random_uuid(), '[]'::jsonb, '{}'::jsonb, '{}'::jsonb);
    RAISE EXCEPTION 'probe_expected_capture_clock_refusal';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'promo_cash_original_accepted_hand_missing' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.fn_ca_promo_accept_cash_hand(gen_random_uuid(), gen_random_uuid(), '[]'::jsonb, '{}'::jsonb, '{}'::jsonb);
    RAISE EXCEPTION 'probe_expected_accept_clock_refusal';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'promo_cash_original_accepted_hand_missing' THEN RAISE; END IF;
  END;
  PERFORM public.fn_ca_promo_integrity_accept_hand(gen_random_uuid(), gen_random_uuid(), '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
