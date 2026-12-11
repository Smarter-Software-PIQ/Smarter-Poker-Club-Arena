-- @live-proof: (SELECT prosrc LIKE '%ca_referral_reward_identity_claims%' AND prosrc LIKE '%FOR UPDATE%' FROM pg_proc WHERE oid = 'public.redeem_referral_code(uuid,text)'::regprocedure)
--
-- 20261211034146_a_referral_reward_is_paid_once_per_verified_phone_and_device.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A REFERRAL REWARD IS PAID ONCE PER VERIFIED PHONE AND DEVICE
-- (2026-12-10, security lane W3-C). The definition replaced below was read
-- from production's catalog on 2026-12-10 and its md5(pg_get_functiondef) is
-- pinned: if it has changed since, nothing here installs.
--
-- WHAT WAS WRONG:
--   redeem_referral_code (executable by every signed-in account) pays 100
--   diamonds to the new account and 100 to the code's owner. The only limit
--   was one redemption per ACCOUNT, so one person with one phone could open
--   any number of accounts and pay a code (their own, held on another
--   account) 100 diamonds per account, plus 100 to each new account. And
--   max_uses was read from a row that was never locked: two concurrent
--   redemptions of a code one use from its cap both read "not full" and both
--   paid, leaving uses above max_uses.
--
-- WHAT THIS CHANGES (the signup promo's identity rule, reused):
--   1. The code row is read FOR UPDATE before max_uses is checked, so
--      concurrent redemptions of one code queue and the cap holds.
--   2. The redeeming account must have a verified phone
--      (ca_signup_promo_verified_phones, the same receipt the signup promo
--      reads) and at least one known device (anti_cheat_device_sightings,
--      the same uuid-shaped device ids, hashed the same way). Over 100
--      devices is refused for review, as the signup promo does.
--   3. A code cannot be redeemed from the phone or a device of the code's own
--      owner (self-referral through a second account).
--   4. Each verified phone and each device can carry ONE referral reward:
--      ca_referral_reward_identity_claims holds one row per (kind, hash),
--      claimed in deterministic order inside a subtransaction, so a duplicate
--      on any key undoes this attempt's other claims and pays nothing.
--   Amounts, the diamond credits, their idempotency keys and the response
--   shape on success are unchanged. Horses are players: no rule here reads
--   is_horse (a horse that holds a verified phone and a device sighting is
--   treated exactly as a human).
--
-- PAST REDEMPTIONS: referral_redemptions held 0 rows on 2026-12-10, so there
-- is nothing to recognize or settle.
--
-- PROOF: tests/sql/referral-identity-2026-12-10/run.sh runs production's
-- function before and after this file against a real PostgreSQL: a second
-- account on the same phone, a second account on the same device, the code
-- owner's own phone, a code at its cap redeemed twice at once.
--
-- LOCKS: a new table, one function body, a row lock on one referral_codes
-- row per call. No hot table is touched. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('public.redeem_referral_code(uuid,text)'::regprocedure))
     IS DISTINCT FROM '48be3e8a30cca1531b162b2da6fdb463' THEN
    RAISE EXCEPTION 'REFERRAL_IDENTITY_PREIMAGE_CHANGED: redeem_referral_code is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
END
$pin$;

CREATE TABLE IF NOT EXISTS public.ca_referral_reward_identity_claims (
  identity_kind  text        NOT NULL CHECK (identity_kind IN ('phone', 'device')),
  identity_hash  text        NOT NULL CHECK (length(identity_hash) = 64),
  user_id        uuid        NOT NULL,
  code_id        uuid        NOT NULL,
  claimed_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (identity_kind, identity_hash)
);
COMMENT ON TABLE public.ca_referral_reward_identity_claims IS
  'One referral reward per verified phone and per device (2026-12-10). Written only by redeem_referral_code.';
ALTER TABLE public.ca_referral_reward_identity_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_referral_reward_identity_claims FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_referral_reward_identity_claims TO service_role;

CREATE OR REPLACE FUNCTION public.redeem_referral_code(p_referee_id uuid, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller uuid := (SELECT auth.uid());
  v_code record;
  -- DIAMONDS. Dan's to set; the mechanism around them is what this asserts.
  v_award_referrer integer := 100;
  v_award_referee  integer := 100;
  v_credit jsonb;
  v_phone text;
  v_devices text[];
  v_owner_phone text;
  v_claim record;
  v_holder uuid;
BEGIN
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication required');
  END IF;
  IF p_referee_id IS DISTINCT FROM v_caller THEN
    RETURN jsonb_build_object('success', false, 'error', 'can only redeem for your own account');
  END IF;

  -- Locked before max_uses is read: concurrent redemptions of one code queue
  -- here, and the second sees the first one's use.
  SELECT * INTO v_code FROM referral_codes
   WHERE upper(code) = upper(trim(p_code))
   FOR UPDATE;
  IF v_code.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid referral code');
  END IF;
  IF v_code.user_id = p_referee_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'cannot redeem your own code');
  END IF;
  IF v_code.max_uses IS NOT NULL AND v_code.uses >= v_code.max_uses THEN
    RETURN jsonb_build_object('success', false, 'error', 'code has reached its maximum uses');
  END IF;
  IF EXISTS (SELECT 1 FROM referral_redemptions WHERE referee_id = p_referee_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'referral already redeemed for this account');
  END IF;

  -- The signup promo's identity rule: a verified phone and a known device.
  SELECT b.phone_hash INTO v_phone FROM public.ca_signup_promo_verified_phones b
   WHERE b.user_id = p_referee_id;
  IF v_phone IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'referral_phone_required',
      'error', 'confirm your phone before redeeming a referral code');
  END IF;
  SELECT array_agg(encode(extensions.digest('signup-device:' || d.device_id, 'sha256'), 'hex'))
    INTO v_devices FROM (
      SELECT DISTINCT lower(s.device_id) device_id
        FROM public.anti_cheat_device_sightings s
       WHERE s.user_id = p_referee_id
         AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       ORDER BY 1 LIMIT 101
    ) d;
  IF COALESCE(cardinality(v_devices), 0) > 100 THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'referral_device_review',
      'error', 'referral device history needs review');
  END IF;
  IF COALESCE(cardinality(v_devices), 0) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'referral_device_required',
      'error', 'open club arena on your device before redeeming a referral code');
  END IF;

  -- Not from the code owner's own phone or device.
  SELECT b.phone_hash INTO v_owner_phone FROM public.ca_signup_promo_verified_phones b
   WHERE b.user_id = v_code.user_id;
  IF v_owner_phone = v_phone OR EXISTS (
       SELECT 1 FROM public.anti_cheat_device_sightings s
        WHERE s.user_id = v_code.user_id
          AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND encode(extensions.digest('signup-device:' || lower(s.device_id), 'sha256'), 'hex') = ANY (v_devices)) THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'referral_same_identity',
      'error', 'a referral code cannot be redeemed from its owner''s phone or device');
  END IF;

  -- One reward per phone and per device. All keys in one subtransaction, in
  -- deterministic order: a key held by another account undoes this attempt's
  -- other claims, and nothing below runs.
  BEGIN
    FOR v_claim IN
      SELECT kind, identity_hash FROM (
        SELECT 'phone'::text kind, v_phone identity_hash
        UNION ALL SELECT 'device', unnest(v_devices)
      ) k ORDER BY kind, identity_hash
    LOOP
      INSERT INTO public.ca_referral_reward_identity_claims(identity_kind, identity_hash, user_id, code_id)
      VALUES (v_claim.kind, v_claim.identity_hash, p_referee_id, v_code.id)
      ON CONFLICT (identity_kind, identity_hash) DO NOTHING;
      SELECT c.user_id INTO v_holder FROM public.ca_referral_reward_identity_claims c
       WHERE c.identity_kind = v_claim.kind AND c.identity_hash = v_claim.identity_hash;
      IF v_holder IS DISTINCT FROM p_referee_id THEN
        RAISE EXCEPTION 'referral identity already used' USING ERRCODE = 'PRF01';
      END IF;
    END LOOP;
  EXCEPTION WHEN SQLSTATE 'PRF01' THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'referral_identity_used',
      'error', 'a referral reward has already been received on this phone or device');
  END;

  INSERT INTO referral_redemptions
    (code_id, referrer_id, referee_id, diamonds_awarded_referrer, diamonds_awarded_referee)
  VALUES (v_code.id, v_code.user_id, p_referee_id, v_award_referrer, v_award_referee);

  UPDATE referral_codes SET uses = uses + 1 WHERE id = v_code.id;

  -- Diamonds, idempotent on reference_id, audited into diamond_transactions.
  -- A refused credit unwinds the redemption (and the identity claims) rather
  -- than recording a payout that never happened.
  v_credit := public.add_diamonds_to_balance(
    p_referee_id, v_award_referee, 'referral_bonus',
    'Referral signup bonus (code ' || v_code.code || ')',
    'referral_signup:' || p_referee_id::text);
  IF COALESCE((v_credit->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'referral signup bonus could not be credited: %',
      COALESCE(v_credit->>'error', 'unknown');
  END IF;

  v_credit := public.add_diamonds_to_balance(
    v_code.user_id, v_award_referrer, 'referral_bonus',
    'Referral reward (code ' || v_code.code || ')',
    'referral_reward:' || v_code.id::text || ':' || p_referee_id::text);
  IF COALESCE((v_credit->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'referral reward could not be credited: %',
      COALESCE(v_credit->>'error', 'unknown');
  END IF;

  RETURN jsonb_build_object('success', true, 'awarded', v_award_referee, 'currency', 'diamonds');
END;
$function$;

-- The post-image, so a later migration that pins this body is checked against
-- what is really installed.
DO $post_images$
BEGIN
 IF md5(pg_get_functiondef('public.redeem_referral_code(uuid,text)'::regprocedure)) IS DISTINCT FROM '0ba077a1743bbda87ee0bf7adf36d557' THEN
  RAISE EXCEPTION 'Post-image differs for public.redeem_referral_code(uuid,text)'; END IF;
END $post_images$;

-- The probe signs in as a random account and redeems a code that cannot
-- exist: it runs the locked code read and stops at "invalid referral code".
-- No row is read for update, nothing is written. Always undone.
-- @probe-for: public.redeem_referral_code
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', gen_random_uuid()::text, 'role', 'authenticated')::text, true);
  v_res := public.redeem_referral_code((SELECT auth.uid()), 'NO-SUCH-CODE-' || md5(random()::text));
  IF v_res ->> 'error' IS DISTINCT FROM 'invalid referral code' THEN
    RAISE EXCEPTION 'redeem_referral_code probe answered %', v_res USING ERRCODE = 'P0002';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.redeem_referral_code(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_referral_code(uuid, text) TO authenticated, service_role;

COMMIT;
