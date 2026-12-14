-- ═══════════════════════════════════════════════════════════════════════
-- 20261214191700_the_kings_phone_offer_names_the_dollar_vip_signup.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        2
-- AUTHOR:      Claude (VIP signup promo task, 2026-12-14)
-- AFFECTS:     smarter_private.send_kings_phone_offer (message text only)
-- DEPENDS ON:  20261214191600_signup_chip_doors_wait_for_the_dollar_vip_signup.sql
-- IRREVERSIBLE: no (rollback below)
--
-- WHY:
--   Dan, 2026-12-14: "if they verify there phone number they will still get 1
--   month vip, but only vip. no diamonds, no 25 chips." The KINGS CLUB
--   second-login DM promised 25 chips, one month VIP and 500 Diamonds for a
--   verified phone. It now offers the free VIP month for the phone, and the
--   chips and Diamonds for the 1 USD VIP signup. Club Arena shows no dollar
--   sign, so the price is written 1 USD. Only the message text changes.
-- ═══════════════════════════════════════════════════════════════════════

-- @live-proof: position('one month of VIP free' IN pg_get_functiondef('smarter_private.send_kings_phone_offer(uuid,integer)'::regprocedure)) > 0


-- ═══════════════════════════════════════════════════════════════════════
-- ROLLBACK (write a new migration, in its own BEGIN and COMMIT, that does this)
-- ═══════════════════════════════════════════════════════════════════════
-- (the KINGS phone offer text is restored by swapping old_text and new_text in step 1)

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $$
BEGIN
  IF to_regprocedure('smarter_private.vip_signup_promo_qualified(uuid)') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: 20261214191500 is not installed';
  END IF;
END $$;

-- 1. THE KINGS CLUB PHONE OFFER DM (message text only)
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

-- 1b. Rolled-back pre-commit probe for the rewritten function
--     (tests/a-migration-proves-its-functions-before-commit.law.test.ts).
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

-- 2. POST-APPLY ASSERTIONS
DO $$
BEGIN
  IF position('one month of VIP free' IN pg_get_functiondef('smarter_private.send_kings_phone_offer(uuid,integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply assertion failed: the KINGS phone offer still promises chips for a phone';
  END IF;
END $$;

COMMIT;
