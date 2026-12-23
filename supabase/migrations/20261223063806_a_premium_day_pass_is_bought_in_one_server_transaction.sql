-- 20261223063806_a_premium_day_pass_is_bought_in_one_server_transaction.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Nobody can buy a World Hub premium pass. The purchase ran in the browser:
-- premiumFeatureGate.js called deduct_diamonds with a price the browser chose,
-- then inserted the premium_feature_access row itself. EXECUTE on
-- deduct_diamonds was taken away from browser roles on 2026-08-03, and
-- authenticated holds no INSERT on premium_feature_access, so since then every
-- purchase has been refused. Both refusals are right and both stay: a browser
-- that can name its own price or write its own pass does not buy anything. The
-- purchase was simply never moved to the server. One pass has ever been sold
-- (2026-03-01).
--
-- This file adds the server side of it:
--
--   public.fn_premium_pass_catalog()   what each pass costs and how long it
--     lasts. The only place the numbers are written. Prices are unchanged:
--     25 for a single feature, 100 for the Personal Assistant, 150 for the
--     Daily All-Access Pass, 24 hours each.
--   public.fn_purchase_premium_pass(user, feature key, request id)   one
--     transaction: the request receipt, the VIP and active-pass refusals, the
--     debit through deduct_diamonds and the pass row. All of it happens or none
--     of it does, so there is no refund path to get wrong.
--
-- It is modelled on fn_purchase_feature_v2 and shares its receipt table, so
-- digital_purchase_receipts accepts one more kind, 'premium_pass'. The pass keys
-- are deliberately NOT rows of feature_pricing: authenticated can call
-- fn_purchase_feature_v2, which would charge for such a row and grant no pass.
--
-- Both functions are service_role only. World Hub's POST /api/gates/purchase-pass
-- names the buyer from the session. No right is granted to a browser role here.
--
-- LEDGER: deduct_diamonds writes the one journal row, transaction_type and source
-- 'feature_unlock', issuance_class 'spend', counterparty 'revenue:feature_unlock'.
-- fn_ca_diamond_journal_origin reads that as 'spend' (the Mint retires it) and
-- fn_diamond_kind_bucket already files 'feature_unlock' under Store Items And
-- Perks. The function refuses to commit if the receipt says anything else.
--
-- LOCKS: ACCESS EXCLUSIVE on digital_purchase_receipts (12,113 rows, 5 MB, read
-- 2026-12-23) for one CHECK constraint swap, with a short lock_timeout. No table
-- row is locked by the new function itself; deduct_diamonds locks the profile.
-- MONEY: installing this moves nothing. The probe's purchase is always undone.
-- ROLLBACK: a new migration that drops the two functions. Leave the CHECK wide:
--   receipts of the new kind may exist.
--
-- @live-proof: COALESCE(has_function_privilege('service_role', to_regprocedure('public.fn_purchase_premium_pass(uuid,text,uuid)'), 'EXECUTE') AND NOT has_function_privilege('authenticated', to_regprocedure('public.fn_purchase_premium_pass(uuid,text,uuid)'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.fn_purchase_premium_pass(uuid,text,uuid)'), 'EXECUTE'), false)
-- @live-proof: COALESCE(has_function_privilege('service_role', to_regprocedure('public.fn_premium_pass_catalog()'), 'EXECUTE') AND NOT has_function_privilege('authenticated', to_regprocedure('public.fn_premium_pass_catalog()'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.fn_premium_pass_catalog()'), 'EXECUTE'), false)
-- @live-proof: EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.digital_purchase_receipts'::regclass AND conname = 'digital_purchase_receipts_purchase_kind_check' AND convalidated AND pg_get_constraintdef(oid) LIKE '%premium_pass%')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_premium_pass_catalog()') IS NOT NULL
     OR to_regprocedure('public.fn_purchase_premium_pass(uuid,text,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'premium-pass-20261223: the pass purchase is already installed';
  END IF;
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
       WHERE c.conrelid = 'public.digital_purchase_receipts'::regclass
         AND c.conname = 'digital_purchase_receipts_purchase_kind_check')
     IS DISTINCT FROM
     'CHECK ((purchase_kind = ANY (ARRAY[''rabbit_hunt''::text, ''time_bank''::text, ''feature''::text])))' THEN
    RAISE EXCEPTION 'premium-pass-20261223: pre-image drift on digital_purchase_receipts_purchase_kind_check';
  END IF;
END $preimage$;

ALTER TABLE public.digital_purchase_receipts
  DROP CONSTRAINT digital_purchase_receipts_purchase_kind_check,
  ADD CONSTRAINT digital_purchase_receipts_purchase_kind_check
    CHECK (purchase_kind = ANY (ARRAY['rabbit_hunt'::text, 'time_bank'::text, 'feature'::text, 'premium_pass'::text])) NOT VALID;
ALTER TABLE public.digital_purchase_receipts
  VALIDATE CONSTRAINT digital_purchase_receipts_purchase_kind_check;

-- ---------------------------------------------------------------------------
-- 1. The passes, written once.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_premium_pass_catalog()
 RETURNS TABLE(feature_key text, label text, diamond_cost integer, duration_hours integer)
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT * FROM (VALUES
    ('bankroll_pro',       'Bankroll Manager Pro',  25,  24),
    ('poker_near_me',      'Poker Near Me Pro',     25,  24),
    ('lives',              'Go Live And Live Chat', 25,  24),
    ('gto_training',       'GTO Training',          25,  24),
    ('trivia_pvp',         'PvP Trivia Battles',    25,  24),
    ('custom_avatar',      'Custom Avatar Builder', 25,  24),
    ('personal_assistant', 'Personal Assistant',    100, 24),
    ('daily_unlock_all',   'Daily All-Access Pass', 150, 24)
  ) AS passes(feature_key, label, diamond_cost, duration_hours)
$function$;

COMMENT ON FUNCTION public.fn_premium_pass_catalog() IS
  'Every World Hub premium pass: key, label, Diamond price and hours. The only place these numbers are written. fn_purchase_premium_pass charges from it and World Hub shows prices from it; no browser holds a copy. To change a price, redefine this function in a new migration.';

-- ---------------------------------------------------------------------------
-- 2. The purchase, in one transaction.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_purchase_premium_pass(p_user_id uuid, p_feature_key text, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_payload  jsonb := jsonb_build_object('feature_key', p_feature_key);
  v_receipt  record;
  v_pass     record;
  v_profile  record;
  v_active   record;
  v_answers  regproc;
  v_state    text;
  v_deduct   jsonb;
  v_expires  timestamptz;
  v_result   jsonb;
BEGIN
  IF p_user_id IS NULL OR p_feature_key IS NULL OR p_request_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_REQUEST',
      'error', 'Secure Request Id Required');
  END IF;

  -- The same request lock every digital purchase takes, then one lock per
  -- buyer: two different requests by one player are decided one after the other.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'digital_purchase_request:' || p_user_id::text || ':' || p_request_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'fn_purchase_premium_pass:' || p_user_id::text, 0));

  SELECT r.purchase_kind, r.request_payload, r.result
    INTO v_receipt
    FROM public.digital_purchase_receipts r
   WHERE r.user_id = p_user_id AND r.request_id = p_request_id;
  IF FOUND THEN
    IF v_receipt.purchase_kind IS DISTINCT FROM 'premium_pass'
       OR v_receipt.request_payload IS DISTINCT FROM v_payload THEN
      RETURN jsonb_build_object('success', false, 'code', 'REQUEST_ID_REUSED',
        'error', 'Request Id Already Used For Another Purchase');
    END IF;
    -- A retry gets its first receipt, word for word. Nothing moves.
    RETURN v_receipt.result;
  END IF;

  SELECT c.label, c.diamond_cost, c.duration_hours
    INTO v_pass
    FROM public.fn_premium_pass_catalog() c
   WHERE c.feature_key = p_feature_key;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'UNKNOWN_PASS',
      'error', 'This Pass Is Not For Sale');
  END IF;

  -- Read without a row lock. deduct_diamonds takes the profile lock, once and at
  -- its own strength; taking a weaker one here first would be a lock upgrade on a
  -- hot row. What could change in between is settled after the debit, below.
  SELECT p.is_vip, p.vip_tier, p.vip_expires_at, COALESCE(p.diamonds, 0) AS diamonds
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'USER_NOT_FOUND',
      'error', 'Player Not Found');
  END IF;

  -- Whoever already has the features is never sold them. fn_vip_entitlement
  -- (20261223065216) is the one answer to who that is and also knows the free first
  -- week. It installs separately, in either order, so it is looked up
  -- in the catalog; until then the profile answers.
  v_answers := to_regprocedure('public.fn_vip_entitlement(uuid,timestamptz)')::regproc;
  IF v_answers IS NOT NULL THEN
    EXECUTE format('SELECT e.state FROM %s($1, now()) e', v_answers) INTO v_state USING p_user_id;
  END IF;
  IF v_state IN ('lifetime', 'vip')
     OR (v_profile.is_vip IS TRUE
         AND (v_profile.vip_tier IS NOT DISTINCT FROM 'lifetime'
              OR v_profile.vip_expires_at IS NULL OR v_profile.vip_expires_at > now())) THEN
    RETURN jsonb_build_object('success', false, 'code', 'VIP_INCLUDED',
      'error', 'Your VIP Membership Already Includes This');
  END IF;
  IF v_state = 'trial' THEN
    RETURN jsonb_build_object('success', false, 'code', 'FREE_WEEK_ACTIVE',
      'error', 'You Do Not Need A Pass During Your Free Week');
  END IF;

  SELECT a.feature_key, a.expires_at
    INTO v_active
    FROM public.premium_feature_access a
   WHERE a.user_id = p_user_id
     AND a.feature_key IN (p_feature_key, 'daily_unlock_all')
     AND a.expires_at > now()
   ORDER BY a.expires_at DESC
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'PASS_ACTIVE',
      'error', 'You Already Have This Pass',
      'active_feature_key', v_active.feature_key,
      'expires_at', v_active.expires_at,
      'balance', v_profile.diamonds);
  END IF;

  IF v_profile.diamonds < v_pass.diamond_cost THEN
    RETURN jsonb_build_object('success', false, 'code', 'INSUFFICIENT_DIAMONDS',
      'error', 'Insufficient Diamonds',
      'required', v_pass.diamond_cost,
      'balance', v_profile.diamonds);
  END IF;

  v_deduct := public.deduct_diamonds(
    p_user_id          := p_user_id,
    p_amount           := v_pass.diamond_cost,
    p_description      := v_pass.label || ' - ' || v_pass.duration_hours::text || ' Hour Access',
    p_transaction_type := 'feature_unlock',
    p_source           := 'feature_unlock',
    p_metadata         := jsonb_build_object(
      'feature_key', p_feature_key, 'duration_hours', v_pass.duration_hours),
    p_reference_id     := 'premium_pass:' || p_user_id::text || ':' || p_request_id::text
  );
  IF v_deduct->>'error' = 'Insufficient diamonds' THEN
    RETURN jsonb_build_object('success', false, 'code', 'INSUFFICIENT_DIAMONDS',
      'error', 'Insufficient Diamonds',
      'required', v_pass.diamond_cost,
      'balance', (v_deduct->>'balance')::bigint);
  END IF;
  IF COALESCE((v_deduct->>'success')::boolean, false) IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'code', 'CHARGE_FAILED',
      'error', 'Diamond Charge Failed', 'reason', v_deduct->>'error');
  END IF;
  -- One new debit, of the listed price, booked as a spend. Anything else undoes
  -- the whole purchase.
  IF (v_deduct->>'charged')::bigint IS DISTINCT FROM v_pass.diamond_cost::bigint
     OR (v_deduct->>'idempotent')::boolean IS DISTINCT FROM false
     OR v_deduct->>'issuance_class' IS DISTINCT FROM 'spend'
     OR v_deduct->>'counterparty' IS DISTINCT FROM 'revenue:feature_unlock' THEN
    RAISE EXCEPTION 'premium pass debit receipt is not a new spend of % diamonds: %',
      v_pass.diamond_cost, v_deduct;
  END IF;

  -- The profile row is locked now. A membership that arrived while the debit
  -- waited for it undoes the purchase; the retry is told VIP_INCLUDED.
  PERFORM 1 FROM public.profiles p
   WHERE p.id = p_user_id AND p.is_vip IS TRUE
     AND (p.vip_tier IS NOT DISTINCT FROM 'lifetime'
          OR p.vip_expires_at IS NULL OR p.vip_expires_at > now());
  IF FOUND THEN
    RAISE EXCEPTION 'the player became a VIP during a premium pass purchase';
  END IF;

  v_expires := now() + make_interval(hours => v_pass.duration_hours);
  INSERT INTO public.premium_feature_access (user_id, feature_key, expires_at, diamonds_spent)
  VALUES (p_user_id, p_feature_key, v_expires, v_pass.diamond_cost);

  v_result := jsonb_build_object(
    'success', true,
    'feature_key', p_feature_key,
    'label', v_pass.label,
    'cost', v_pass.diamond_cost,
    'duration_hours', v_pass.duration_hours,
    'expires_at', v_expires,
    'balance', (v_deduct->>'balance')::bigint);
  INSERT INTO public.digital_purchase_receipts
    (user_id, request_id, purchase_kind, request_payload, result)
  VALUES
    (p_user_id, p_request_id, 'premium_pass', v_payload, v_result);
  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.fn_purchase_premium_pass(uuid, text, uuid) IS
  'Buys one World Hub premium pass in one transaction: price from fn_premium_pass_catalog, debit through deduct_diamonds as a spend, the premium_feature_access row and the receipt. A repeated request id gets its first receipt. Refuses a VIP, a player on the free first week, an unexpired pass and a short balance. service_role only: the API names the buyer from the session.';

REVOKE ALL ON FUNCTION public.fn_premium_pass_catalog() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_purchase_premium_pass(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_premium_pass_catalog() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_purchase_premium_pass(uuid, text, uuid) TO service_role;

-- Runs the refusals, then a whole purchase and its retry where a player who
-- could buy exists (a schema-only copy has none), and undoes all of it.
-- @probe-for: public.fn_purchase_premium_pass
DO $probe$
DECLARE
  v_user    uuid;
  v_request uuid := gen_random_uuid();
  v_first   jsonb;
  v_again   jsonb;
  v_row     record;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  v_first := public.fn_purchase_premium_pass(gen_random_uuid(), 'bankroll_pro', gen_random_uuid());
  IF v_first->>'code' IS DISTINCT FROM 'USER_NOT_FOUND' THEN
    RAISE EXCEPTION 'premium pass sold to nobody: %', v_first;
  END IF;
  v_first := public.fn_purchase_premium_pass(gen_random_uuid(), 'not_a_pass', gen_random_uuid());
  IF v_first->>'code' IS DISTINCT FROM 'UNKNOWN_PASS' THEN
    RAISE EXCEPTION 'an unknown pass was priced: %', v_first;
  END IF;

  SELECT p.id INTO v_user
    FROM public.profiles p
   WHERE p.is_vip IS NOT TRUE AND p.diamonds >= 25
     AND NOT EXISTS (SELECT 1 FROM public.premium_feature_access a WHERE a.user_id = p.id)
   LIMIT 1;
  IF v_user IS NOT NULL THEN
    v_first := public.fn_purchase_premium_pass(v_user, 'bankroll_pro', v_request);
    v_again := public.fn_purchase_premium_pass(v_user, 'bankroll_pro', v_request);
    IF (v_first->>'success')::boolean IS NOT TRUE OR v_again IS DISTINCT FROM v_first THEN
      RAISE EXCEPTION 'premium pass purchase or its retry failed: % then %', v_first, v_again;
    END IF;
    IF (SELECT p.diamonds FROM public.profiles p WHERE p.id = v_user) IS DISTINCT FROM (v_first->>'balance')::bigint
       OR (SELECT sum(t.amount) FROM public.diamond_transactions t
            WHERE t.user_id = v_user AND t.reference_id LIKE 'premium_pass:%' || v_request::text) IS DISTINCT FROM -25 THEN
      RAISE EXCEPTION 'premium pass charged something other than 25 once';
    END IF;
    SELECT t.issuance_class, t.counterparty,
           public.fn_ca_diamond_journal_origin(t.type, t.transaction_type, t.source, t.issuance_class, t.amount) AS origin
      INTO v_row
      FROM public.diamond_transactions t
     WHERE t.reference_id = 'premium_pass:' || v_user::text || ':' || v_request::text;
    IF v_row.issuance_class IS DISTINCT FROM 'spend' OR v_row.origin IS DISTINCT FROM 'spend'
       OR v_row.counterparty IS DISTINCT FROM 'revenue:feature_unlock' THEN
      RAISE EXCEPTION 'premium pass debit is not booked as a spend: %', v_row;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY['public.fn_premium_pass_catalog()',
                               'public.fn_purchase_premium_pass(uuid,text,uuid)'] LOOP
    IF has_function_privilege('anon', v_sig, 'EXECUTE')
       OR has_function_privilege('authenticated', v_sig, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'premium-pass-20261223: % is not service_role only', v_sig;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'public.deduct_diamonds(uuid,integer,text,text,text,jsonb,text,integer)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.premium_feature_access', 'INSERT') THEN
    RAISE EXCEPTION 'premium-pass-20261223: a browser role can charge itself or write a pass';
  END IF;
  IF (SELECT count(*) FROM public.fn_premium_pass_catalog() c
       WHERE c.diamond_cost > 0 AND c.duration_hours = 24) <> 8 THEN
    RAISE EXCEPTION 'premium-pass-20261223: the catalog does not hold eight 24 hour passes';
  END IF;
END $postimage$;

COMMIT;
