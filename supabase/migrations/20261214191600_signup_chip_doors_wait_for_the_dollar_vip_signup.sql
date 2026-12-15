-- ═══════════════════════════════════════════════════════════════════════
-- 20261214191600_signup_chip_doors_wait_for_the_dollar_vip_signup.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        3
-- AUTHOR:      Claude (VIP signup promo task, 2026-12-14)
-- AFFECTS:     functions fn_ca_signup_bonus(uuid) and
--              fn_sp_grant_promo_signup_chips(uuid,text) (one gate inserted in
--              place, nothing else changes)
-- DEPENDS ON:  20261214191500_vip_signup_promo_is_earned_by_the_dollar_signup.sql
--              (smarter_private.vip_signup_promo_qualified)
-- IRREVERSIBLE: no (rollback below)
--
-- WHY:
--   Dan, 2026-12-14: "they need to actually sign up for vip, with a credit
--   card and 1 USD cost to get this promo." and "if they verify there phone
--   number they will still get 1 month vip, but only vip. no diamonds, no 25
--   chips."
--
--   The 25 signup chips were paid by public.fn_ca_signup_bonus (phone verify,
--   club join and KingFish triggers, the email-verify route and the Reddit
--   welcome) and by public.fn_sp_grant_promo_signup_chips (verify-otp). Both
--   now pay only to a player with a paid 1 USD VIP signup on record. Every
--   existing law inside them is unchanged: each body is edited in place from
--   its live definition with one gate inserted.
--
--   The gate sits right before each door's claim identity (the v_op line),
--   after the KINGS CLUB placement. A phone-only player is still placed into
--   KINGS CLUB, and the referrer still hears about the join, exactly as before;
--   only the 25 chips wait. When the 1 USD first month is paid, the Stripe
--   webhook calls fn_sp_vip_signup_promo_claim_chips, which asks the same door
--   again and pays.
--
--   This edit is its own file, apart from the engine-only award functions of
--   20261214191500 and the KINGS DM text of 20261214191700. Both doors write
--   club-join notices, so scripts/ci/test-recorded-referral-placement.py runs
--   this file in its executable chain (VIP_SIGNUP_SUCCESSORS).
-- ═══════════════════════════════════════════════════════════════════════

-- @live-proof: position('vip_signup_promo_qualified' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0
-- @live-proof: position('vip_signup_promo_qualified' IN pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure)) > 0


-- ═══════════════════════════════════════════════════════════════════════
-- ROLLBACK (write a new migration, in its own BEGIN and COMMIT, that does this)
-- ═══════════════════════════════════════════════════════════════════════
-- (the two signup-chip gates are removed by replacing each inserted
--  VIP_SIGNUP_PROMO_GATE_20261214 block with nothing, DO-block style, as in step 1)

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $$
BEGIN
  IF to_regprocedure('smarter_private.vip_signup_promo_qualified(uuid)') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: 20261214191500 is not installed';
  END IF;
END $$;

-- 1. THE 25 SIGNUP CHIPS NEED THE PAID 1 USD SIGNUP
-- Both chip doors are edited in place from their CURRENT production body
-- (pg_get_functiondef). One gate is inserted right before the claim identity
-- line (v_op := md5(...)), after every eligibility law and after the KINGS
-- CLUB placement; every other line stays as it is. Every caller (the
-- phone-verified and club-join triggers, the email route, the Reddit welcome,
-- the bankroll status read) still places the player and notifies the referrer,
-- and now refuses the chips with 'vip_signup_required' until the player has
-- paid the 1 USD first month. Nothing is written for a refused player, so the
-- paid signup can claim the chips later. The anchor must occur exactly once,
-- or the whole migration refuses.
DO $gate$
DECLARE
  v_def text;
  v_anchor text;
  v_gate text;
BEGIN
  v_def := pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure);
  v_anchor := E'  v_op := md5(''kingfish-signup-bonus:'' || p_user_id::text)::uuid;\n';
  v_gate := E'  -- VIP_SIGNUP_PROMO_GATE_20261214: the 25 signup chips are part of the paid 1 USD\n'
         || E'  -- VIP signup (Dan, 2026-12-14). Phone verification alone earns the free VIP month only.\n'
         || E'  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN\n'
         || E'    RETURN jsonb_build_object(''success'', false, ''status'', ''vip_signup_required'', ''amount'', 0);\n'
         || E'  END IF;\n\n';
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: fn_ca_signup_bonus claim anchor is not unique';
  END IF;
  IF position('VIP_SIGNUP_PROMO_GATE_20261214' IN v_def) = 0 THEN
    EXECUTE replace(v_def, v_anchor, v_gate || v_anchor);
  END IF;

  v_def := pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure);
  v_anchor := E'  v_op := md5(''signup-welcome-back:'' || p_user_id::text)::uuid;\n';
  v_gate := E'  -- VIP_SIGNUP_PROMO_GATE_20261214: see public.fn_ca_signup_bonus.\n'
         || E'  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN\n'
         || E'    RETURN jsonb_build_object(''success'', false, ''status'', ''vip_signup_required'', ''amount'', 0);\n'
         || E'  END IF;\n\n';
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: fn_sp_grant_promo_signup_chips claim anchor is not unique';
  END IF;
  IF position('VIP_SIGNUP_PROMO_GATE_20261214' IN v_def) = 0 THEN
    EXECUTE replace(v_def, v_anchor, v_gate || v_anchor);
  END IF;
END
$gate$;

-- 2b. Rolled-back pre-commit probes for the two rewritten functions
--     (tests/a-migration-proves-its-functions-before-commit.law.test.ts).
-- @probe-for: public.fn_sp_grant_promo_signup_chips
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_sp_grant_promo_signup_chips(gen_random_uuid(), NULL);
  IF COALESCE((v_res ->> 'success')::boolean, false) THEN
    RAISE EXCEPTION 'probe fn_sp_grant_promo_signup_chips paid an unknown player: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- An unknown player is refused before any write (the paid path is proved in
-- scripts/ci/test-recorded-referral-placement.py, which places a verified
-- player, refuses the chips, then pays them once after the 1 USD signup).
-- @probe-for: public.fn_ca_signup_bonus
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_ca_signup_bonus(gen_random_uuid());
  IF COALESCE((v_res ->> 'success')::boolean, false) THEN
    RAISE EXCEPTION 'probe fn_ca_signup_bonus paid an unknown player: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 3. POST-APPLY ASSERTIONS
DO $$
BEGIN
  IF position('vip_signup_promo_qualified' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) = 0
     OR position('vip_signup_promo_qualified' IN pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply assertion failed: the signup chips are not gated';
  END IF;
  IF position('fn_promo_disburse' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply assertion failed: the signup bonus lost its body';
  END IF;
  IF has_function_privilege('authenticated', 'public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_sp_vip_signup_promo_claim_chips(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply assertion failed: a browser can reach a promo award';
  END IF;
  IF position('VIP_SIGNUP_PROMO_GATE_20261214' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure))
     > position('v_op := md5(''kingfish-signup-bonus:''' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure))
     OR position('VIP_SIGNUP_PROMO_GATE_20261214' IN pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure))
     > position('v_op := md5(''signup-welcome-back:''' IN pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure)) THEN
    RAISE EXCEPTION 'post-apply assertion failed: a signup-chip gate is not before the claim';
  END IF;
END $$;

COMMIT;
