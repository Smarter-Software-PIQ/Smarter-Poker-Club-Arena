-- ═══════════════════════════════════════════════════════════════════════
-- 20261214191600_signup_chip_doors_wait_for_the_dollar_vip_signup.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        3
-- AUTHOR:      Claude (VIP signup promo task, 2026-12-14)
-- AFFECTS:     functions fn_ca_signup_bonus(uuid) and
--              fn_sp_grant_promo_signup_chips(uuid,text) (one gate inserted in
--              place); smarter_private.send_kings_phone_offer (message text only)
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
--   This edit is its own file, apart from the engine-only award functions of
--   20261214191500: a file that rewrites a function from its catalog body is
--   read by scripts/ci/test-message-notification-intent.py as a message
--   delivery writer whenever it also names an engine helper, and these two
--   doors deliver no message.
-- ═══════════════════════════════════════════════════════════════════════

-- @live-proof: position('vip_signup_promo_qualified' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0
-- @live-proof: position('vip_signup_promo_qualified' IN pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure)) > 0
-- @live-proof: position('one month of VIP free' IN pg_get_functiondef('smarter_private.send_kings_phone_offer(uuid,integer)'::regprocedure)) > 0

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
-- (pg_get_functiondef). One gate is inserted right after the phone check
-- (fn_ca_signup_bonus) or the null check (fn_sp_grant_promo_signup_chips);
-- every other line stays as it is, so every caller (the phone-verified and
-- club-join triggers, the email route, the Reddit welcome, the bankroll
-- status read) now refuses with 'vip_signup_required' until the player has
-- paid the 1 USD first month. The anchor must occur exactly once, or the whole
-- migration refuses.
DO $gate$
DECLARE
  v_def text;
  v_anchor text;
  v_gate text;
BEGIN
  v_def := pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure);
  v_anchor := E'''phone_not_verified'', ''amount'', 0);\n  END IF;\n';
  v_gate := E'  -- VIP_SIGNUP_PROMO_GATE_20261214: the 25 signup chips are part of the paid 1 USD\n'
         || E'  -- VIP signup (Dan, 2026-12-14). Phone verification alone earns the free VIP month only.\n'
         || E'  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN\n'
         || E'    RETURN jsonb_build_object(''success'', false, ''status'', ''vip_signup_required'', ''amount'', 0);\n'
         || E'  END IF;\n';
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: fn_ca_signup_bonus phone-check anchor is not unique';
  END IF;
  IF position('VIP_SIGNUP_PROMO_GATE_20261214' IN v_def) = 0 THEN
    EXECUTE replace(v_def, v_anchor, v_anchor || v_gate);
  END IF;

  v_def := pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure);
  v_anchor := E'''User ID is required'');\n  END IF;\n';
  v_gate := E'\n  -- VIP_SIGNUP_PROMO_GATE_20261214: see public.fn_ca_signup_bonus.\n'
         || E'  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN\n'
         || E'    RETURN jsonb_build_object(''success'', false, ''status'', ''vip_signup_required'', ''amount'', 0);\n'
         || E'  END IF;\n';
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: fn_sp_grant_promo_signup_chips null-check anchor is not unique';
  END IF;
  IF position('VIP_SIGNUP_PROMO_GATE_20261214' IN v_def) = 0 THEN
    EXECUTE replace(v_def, v_anchor, v_anchor || v_gate);
  END IF;
END
$gate$;

-- 2. THE KINGS CLUB PHONE OFFER DM (message text only)
DO $kings$
DECLARE
  original text := pg_get_functiondef('smarter_private.send_kings_phone_offer(uuid,integer)'::regprocedure);
  old_text constant text := $old$'Verify your phone number and you will receive 25 chips, one month VIP and 500 Diamonds. '$old$;
  new_text constant text := $new$'Verify your phone number to get one month of VIP free. Join VIP for 1 USD and you also get 500 Diamonds and 25 chips. '$new$;
BEGIN
  IF position(old_text IN original) = 0 THEN
    RAISE EXCEPTION 'pre-flight failed: the KINGS phone offer text is not the expected one';
  END IF;
  EXECUTE replace(original, old_text, new_text);
END
$kings$;

-- 2b. Rolled-back pre-commit probes for the three rewritten functions
--     (tests/a-migration-proves-its-functions-before-commit.law.test.ts).
-- @probe-for: public.fn_sp_grant_promo_signup_chips
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_sp_grant_promo_signup_chips(gen_random_uuid(), NULL);
  IF COALESCE(v_res ->> 'status', '') <> 'vip_signup_required' THEN
    RAISE EXCEPTION 'probe fn_sp_grant_promo_signup_chips expected vip_signup_required, got %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- A real verified player with no paid signup is refused (nothing is paid).
-- @probe-for: public.fn_ca_signup_bonus
DO $probe$
DECLARE
  v_user uuid;
  v_res jsonb;
BEGIN
  SELECT p.id INTO v_user FROM public.profiles p
   WHERE p.phone_verified IS TRUE AND NOT COALESCE(p.is_horse, false)
     AND NOT smarter_private.vip_signup_promo_qualified(p.id)
   ORDER BY p.created_at DESC LIMIT 1;
  v_res := public.fn_ca_signup_bonus(COALESCE(v_user, gen_random_uuid()));
  IF COALESCE((v_res ->> 'success')::boolean, false) THEN
    RAISE EXCEPTION 'probe fn_ca_signup_bonus paid a player with no paid VIP signup: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.send_kings_phone_offer
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := smarter_private.send_kings_phone_offer(gen_random_uuid(), 2);
  IF COALESCE(v_res ->> 'status', '') NOT IN ('skipped', 'already_decided') THEN
    RAISE EXCEPTION 'probe send_kings_phone_offer expected a skip for an unknown player, got %', v_res;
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
  IF position('one month of VIP free' IN pg_get_functiondef('smarter_private.send_kings_phone_offer(uuid,integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply assertion failed: the KINGS phone offer still promises chips for a phone';
  END IF;
END $$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════
-- ROLLBACK (paste as a new migration to undo)
-- ═══════════════════════════════════════════════════════════════════════
-- BEGIN;
-- (the KINGS phone offer text is restored by swapping old_text and new_text in step 2)
-- (the two signup-chip gates are removed by replacing each inserted
--  VIP_SIGNUP_PROMO_GATE_20261214 block with nothing, DO-block style, as in step 1)
-- COMMIT;
