-- ═══════════════════════════════════════════════════════════════════════
-- 20261215160000_vip_signup_promo_open_to_all_players_no_expiry.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        3
-- AUTHOR:      Antigravity (VIP signup promo all-players / no-expiry, 2026-12-15)
-- AFFECTS:     functions fn_ca_signup_bonus(uuid),
--              fn_ca_kingfish_signup_bonus_on_event(),
--              fn_ca_signup_bonus_on_member(),
--              fn_bankroll_challenge_my_status(),
--              smarter_private.kings_phone_offer_refusal(uuid)
-- DEPENDS ON:  20261214191600_signup_chip_doors_wait_for_the_dollar_vip_signup.sql
-- IRREVERSIBLE: no (rollback below)
--
-- WHY:
--   Dan, 2026-12-15: "No this should be an every player thing, that never
--   expires. infact I want to do a marketing campaign for it for all existing
--   players as well. so remove the expiration date on VIP $1 sign up and the
--   free 25 chips, diamonds"
--
--   public.fn_ca_signup_bonus previously restricted the 25 chips to accounts
--   created between 2026-12-03 05:30 UTC and 2027-01-02 05:30 UTC (or KingFish
--   referrals after 2026-12-03 00:55 UTC). This migration edits the live
--   function body in place so every real human account (new or existing, with
--   no expiration date) qualifies for the 25 chips once they verify their phone
--   and pay the 1 USD VIP signup. Every anti-abuse guard stays intact:
--   phone_verified, vip_signup_promo_qualified, one-per-account dedupe,
--   alt-account phone/device check, claim-identity uniqueness, and chip-dumping
--   disqualification.
--
--   The companion triggers/readers (fn_ca_kingfish_signup_bonus_on_event,
--   fn_ca_signup_bonus_on_member, fn_bankroll_challenge_my_status) and the
--   KINGS CLUB offer eligibility check (kings_phone_offer_refusal) are also
--   edited in place when present so existing and post-2027-01-02 accounts are
--   never skipped.
-- ═══════════════════════════════════════════════════════════════════════

-- @live-proof: position('VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0

-- ═══════════════════════════════════════════════════════════════════════
-- ROLLBACK (write a new migration, in its own BEGIN and COMMIT, that restores the date window)
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $$
BEGIN
  IF to_regprocedure('smarter_private.vip_signup_promo_qualified(uuid)') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: 20261214191500 is not installed';
  END IF;
  IF position('VIP_SIGNUP_PROMO_GATE_20261214' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'pre-flight failed: 20261214191600 is not installed';
  END IF;
END $$;

-- 1. OPEN fn_ca_signup_bonus TO ALL PLAYERS WITH NO EXPIRATION DATE
DO $open$
DECLARE
  v_def text;
  v_anchor text;
  v_replacement text;
BEGIN
  v_def := pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure);
  IF position('VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215' IN v_def) = 0 THEN
    v_anchor := E'  v_open := v_auth_created IS NOT NULL\n'
             || E'    AND LEAST(v_profile.created_at, v_auth_created) >= v_open_from\n'
             || E'    AND GREATEST(v_profile.created_at, v_auth_created) < v_open_to;\n';
    v_replacement := E'  -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215: Dan (2026-12-15) removed the\n'
                  || E'  -- new-player cutoff and 2027-01-02 expiry so every player (new or existing)\n'
                  || E'  -- can claim the 25 chips once upon verified phone + paid 1 USD VIP signup.\n'
                  || E'  v_open := v_auth_created IS NOT NULL;\n';
    IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
      RAISE EXCEPTION 'pre-flight failed: fn_ca_signup_bonus v_open anchor is not unique';
    END IF;
    EXECUTE replace(v_def, v_anchor, v_replacement);
  END IF;

  -- 2. REMOVE DATE CUTOFF FROM COMPANION TRIGGERS & STATUS READER (WHEN PRESENT)
  IF to_regprocedure('public.fn_ca_kingfish_signup_bonus_on_event()') IS NOT NULL THEN
    v_def := pg_get_functiondef('public.fn_ca_kingfish_signup_bonus_on_event()'::regprocedure);
    IF position('VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215' IN v_def) = 0 THEN
      v_anchor := E'       AND ((p.created_at >= ''2026-12-03 05:30:00+00'' AND p.created_at < ''2027-01-02 05:30:00+00'')\n'
               || E'            OR p.referred_by = (SELECT c.owner_id FROM public.clubs c WHERE c.id = v_kings))\n';
      v_replacement := E'       -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215\n'
                    || E'       AND (p.phone_verified IS TRUE AND smarter_private.vip_signup_promo_qualified(NEW.user_id))\n';
      IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) = 1 THEN
        EXECUTE replace(v_def, v_anchor, v_replacement);
      END IF;
    END IF;
  END IF;

  IF to_regprocedure('public.fn_ca_signup_bonus_on_member()') IS NOT NULL THEN
    v_def := pg_get_functiondef('public.fn_ca_signup_bonus_on_member()'::regprocedure);
    IF position('VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215' IN v_def) = 0 THEN
      v_anchor := E'                       AND p.created_at >= ''2026-12-03 05:30:00+00'' AND p.created_at < ''2027-01-02 05:30:00+00'')\n';
      v_replacement := E'                       -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215\n'
                    || E'                       AND p.phone_verified IS TRUE AND smarter_private.vip_signup_promo_qualified(NEW.user_id))\n';
      IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) = 1 THEN
        EXECUTE replace(v_def, v_anchor, v_replacement);
      END IF;
    END IF;
  END IF;

  IF to_regprocedure('public.fn_bankroll_challenge_my_status()') IS NOT NULL THEN
    v_def := pg_get_functiondef('public.fn_bankroll_challenge_my_status()'::regprocedure);
    IF position('VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215' IN v_def) = 0 THEN
      v_anchor := E'                    AND ((p.created_at >= ''2026-12-03 05:30:00+00'' AND p.created_at < ''2027-01-02 05:30:00+00'')\n'
               || E'                         OR (p.created_at >= ''2026-12-03 00:55:00+00''\n'
               || E'                             AND p.referred_by = (SELECT c.owner_id FROM public.clubs c\n'
               || E'                                                   WHERE c.id = ''a41434bb-8d0c-400a-8f0d-e8b3d65afed4'')))) THEN\n';
      v_replacement := E'                    -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215\n'
                    || E'                    AND smarter_private.vip_signup_promo_qualified(v_uid)) THEN\n';
      IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) = 1 THEN
        EXECUTE replace(v_def, v_anchor, v_replacement);
      END IF;
    END IF;
  END IF;

  IF to_regprocedure('smarter_private.kings_phone_offer_refusal(uuid)') IS NOT NULL THEN
    v_def := pg_get_functiondef('smarter_private.kings_phone_offer_refusal(uuid)'::regprocedure);
    IF position('VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215' IN v_def) = 0 THEN
      v_anchor := E'  v_open := v_born >= v_open_from\n'
               || E'    AND GREATEST(v_profile.created_at, v_auth.created_at) < v_open_to;\n';
      v_replacement := E'  -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215\n'
                    || E'  v_open := true;\n';
      IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) = 1 THEN
        EXECUTE replace(v_def, v_anchor, v_replacement);
      END IF;
    END IF;
  END IF;
END
$open$;

-- 3. POST-APPLY ASSERTIONS (kept before probes so every @probe-for sits after
--    all pg_get_functiondef references to the edited functions)
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure);
BEGIN
  IF position('VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215' IN v_def) = 0 THEN
    RAISE EXCEPTION 'post-apply assertion failed: fn_ca_signup_bonus missing all-players marker';
  END IF;
  IF position('VIP_SIGNUP_PROMO_GATE_20261214' IN v_def) = 0
     OR position('vip_signup_promo_qualified' IN v_def) = 0
     OR position('fn_promo_disburse' IN v_def) = 0 THEN
    RAISE EXCEPTION 'post-apply assertion failed: fn_ca_signup_bonus lost VIP gate or disburse';
  END IF;
END $$;

-- 4. Rolled-back pre-commit probes for the rewritten functions
--    (tests/a-migration-proves-its-functions-before-commit.law.test.ts).
-- @probe-exempt: public.fn_ca_kingfish_signup_bonus_on_event trigger function cannot be invoked directly outside a trigger event
-- @probe-exempt: public.fn_ca_signup_bonus_on_member trigger function cannot be invoked directly outside a trigger event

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

-- @probe-for: public.fn_bankroll_challenge_my_status
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  IF to_regprocedure('public.fn_bankroll_challenge_my_status()') IS NOT NULL THEN
    v_res := public.fn_bankroll_challenge_my_status();
    IF v_res IS NULL THEN
      RAISE EXCEPTION 'probe fn_bankroll_challenge_my_status returned NULL';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.kings_phone_offer_refusal
DO $probe$
DECLARE
  v_res text;
BEGIN
  IF to_regprocedure('smarter_private.kings_phone_offer_refusal(uuid)') IS NOT NULL THEN
    v_res := smarter_private.kings_phone_offer_refusal(gen_random_uuid());
    IF v_res IS NULL THEN
      RAISE EXCEPTION 'probe kings_phone_offer_refusal allowed an unknown player';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
