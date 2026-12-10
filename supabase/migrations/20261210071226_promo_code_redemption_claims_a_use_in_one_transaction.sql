-- @live-proof: (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('fn_promo_code_claim', 'fn_promo_code_release') AND p.prosecdef AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) = 2
--
-- 20261210071226_promo_code_redemption_claims_a_use_in_one_transaction.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A PROMO CODE REDEMPTION CLAIMS ITS USE IN ONE TRANSACTION (2026-12-10).
-- Continuation of the 2026-12-08 security review, World Hub route audit WH-D4.
-- Tables, constraints, policies and grants read from production's catalog on
-- 2026-12-10 (no user rows): promo_codes (8 rows), promo_code_redemptions
-- (2 rows), UNIQUE (promo_code_id, user_id), UNIQUE (code).
--
-- WHAT WAS WRONG:
--   The World Hub routes pages/api/promo/redeem.js and redeem-promo-code.js
--   redeem in separate requests to the database: read the code, read the
--   caller's redemption, INSERT the redemption row, then move times_used with
--   a conditional UPDATE (src/lib/promo/promoRedemption.js), then grant. The
--   conditional UPDATE keeps the counter under max_uses, but the row and the
--   counter are two transactions: a route that stops between them (a timeout,
--   a deploy, a lost connection) leaves a redemption row that no use was taken
--   for, which blocks that account from the code for ever and leaves the
--   counter one short; a failed give-back leaves the reverse. The helper's own
--   header says there is no database function for this.
--
-- WHAT THIS CHANGES:
--   fn_promo_code_claim(code, account): one transaction locks the code row,
--   refuses an inactive, expired or used-up code and an account that already
--   redeemed it, inserts the redemption row and increments times_used. Either
--   both happen or neither does, and the counter can never pass max_uses. It
--   returns a verdict; a refusal writes nothing.
--   fn_promo_code_release(code id, account): the undo the routes already
--   perform when the reward cannot be applied, as one transaction: it removes
--   that account's redemption row only while no reward is recorded on it and
--   gives the use back.
--   Neither function grants anything: diamonds and VIP stay in the route's
--   existing award path. Both are SECURITY DEFINER and executable by
--   service_role only; the routes call them with the service role and pass the
--   account id they verified from the session.
--
-- CALLERS TRACED (World Hub main, 2026-12-10): the two redeem routes are the
-- only writers of promo_code_redemptions and of promo_codes.times_used.
-- admin-promo-codes.js, seed-premade.js, validate-promo-code.js, the campaign
-- and newsletter engines read or administer codes and are not touched. No
-- Club Arena, Commander or worker code reads either table.
--
-- WHY NOT THE WINDOW: two new functions. No table is altered and no policy
-- changes; promo_codes and promo_code_redemptions are not tables play holds.
-- Nothing here writes a row that outlives its probe. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.fn_promo_code_claim(p_code text, p_account_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_promo public.promo_codes%ROWTYPE;
  v_redemption uuid;
  v_used integer;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_promo_code_claim is called by the server only' USING ERRCODE = '42501';
  END IF;
  IF p_account_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'account_required');
  END IF;
  IF v_code = '' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  -- The row lock is the whole point: every claim of this code waits here, and
  -- reads the counter the claim before it committed.
  SELECT * INTO v_promo FROM public.promo_codes WHERE code = v_code FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF v_promo.is_active IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'inactive', 'promo_code_id', v_promo.id);
  END IF;
  IF v_promo.expires_at IS NOT NULL AND v_promo.expires_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'expired', 'promo_code_id', v_promo.id);
  END IF;
  IF EXISTS (SELECT 1 FROM public.promo_code_redemptions r
              WHERE r.promo_code_id = v_promo.id AND r.user_id = p_account_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_redeemed', 'promo_code_id', v_promo.id);
  END IF;
  IF v_promo.max_uses IS NOT NULL AND v_promo.times_used >= v_promo.max_uses THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'cap_reached', 'promo_code_id', v_promo.id,
                              'times_used', v_promo.times_used, 'max_uses', v_promo.max_uses);
  END IF;

  BEGIN
    INSERT INTO public.promo_code_redemptions (promo_code_id, user_id)
    VALUES (v_promo.id, p_account_id)
    RETURNING id INTO v_redemption;
  EXCEPTION
    WHEN unique_violation THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'already_redeemed', 'promo_code_id', v_promo.id);
    WHEN foreign_key_violation THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'account_not_found');
  END;

  UPDATE public.promo_codes SET times_used = times_used + 1
   WHERE id = v_promo.id
   RETURNING times_used INTO v_used;

  RETURN jsonb_build_object(
    'ok', true,
    'redemption_id', v_redemption,
    'promo_code_id', v_promo.id,
    'code', v_promo.code,
    'description', v_promo.description,
    'reward_type', v_promo.reward_type,
    'reward_value', v_promo.reward_value,
    'times_used', v_used,
    'max_uses', v_promo.max_uses);
END;
$function$;

COMMENT ON FUNCTION public.fn_promo_code_claim(text, uuid) IS
  'One transaction: locks the promo code row, refuses an inactive, expired, used-up or already redeemed code, inserts the redemption row and increments times_used. Returns {ok, reason | redemption_id, promo_code_id, reward_type, reward_value, times_used}. Grants no reward. Server only: the caller passes the account id it verified.';

CREATE OR REPLACE FUNCTION public.fn_promo_code_release(p_promo_code_id uuid, p_account_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_used integer;
  v_reward jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_promo_code_release is called by the server only' USING ERRCODE = '42501';
  END IF;
  IF p_promo_code_id IS NULL OR p_account_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'code_and_account_required');
  END IF;

  -- Same lock, same order as the claim: the code row first.
  SELECT times_used INTO v_used FROM public.promo_codes WHERE id = p_promo_code_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  SELECT r.reward_applied INTO v_reward FROM public.promo_code_redemptions r
   WHERE r.promo_code_id = p_promo_code_id AND r.user_id = p_account_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_redeemed');
  END IF;
  -- A redemption whose reward is on record was paid: it is never given back.
  IF COALESCE(v_reward, '{}'::jsonb) <> '{}'::jsonb THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'reward_already_recorded');
  END IF;

  DELETE FROM public.promo_code_redemptions
   WHERE promo_code_id = p_promo_code_id AND user_id = p_account_id;
  UPDATE public.promo_codes SET times_used = GREATEST(times_used - 1, 0)
   WHERE id = p_promo_code_id
   RETURNING times_used INTO v_used;

  RETURN jsonb_build_object('ok', true, 'promo_code_id', p_promo_code_id, 'times_used', v_used);
END;
$function$;

COMMENT ON FUNCTION public.fn_promo_code_release(uuid, uuid) IS
  'The undo of fn_promo_code_claim when the reward could not be applied: one transaction removes that account''s redemption row (only while no reward is recorded on it) and gives the use back. Server only.';

REVOKE ALL ON FUNCTION public.fn_promo_code_claim(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_promo_code_release(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_promo_code_claim(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_promo_code_release(uuid, uuid) TO service_role;

-- Probes (scripts/ci/templates/function-probe.sql): each body runs once before
-- COMMIT inside a subtransaction that is always undone, with arguments that
-- reach the changed code; anything but the expected answer rolls the whole
-- migration back.

-- @probe-for: public.fn_promo_code_claim
DO $probe$
DECLARE v jsonb;
BEGIN
  -- A used-up code: the claim locks the row, reads the counter and refuses
  -- without writing. The fixture row is undone with the block.
  INSERT INTO public.promo_codes (code, reward_type, reward_value, max_uses, times_used, is_active)
  VALUES ('__CA_DB2_PROBE__', 'diamonds', 0, 0, 0, true);
  v := public.fn_promo_code_claim('__ca_db2_probe__', gen_random_uuid());
  IF v->>'reason' IS DISTINCT FROM 'cap_reached' THEN
    RAISE EXCEPTION 'fn_promo_code_claim probe answered %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_promo_code_release
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_promo_code_release(gen_random_uuid(), gen_random_uuid());
  IF v->>'reason' IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'fn_promo_code_release probe answered %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
