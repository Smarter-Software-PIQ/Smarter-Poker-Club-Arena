-- @live-proof: (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_signature_shop(uuid,uuid,jsonb,text)'::regprocedure) = '2d687bfb0003d91941d4185864a658d7'
-- @live-proof: has_function_privilege('service_role','public.fn_signature_shop(uuid,uuid,jsonb,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_signature_shop(uuid,uuid,jsonb,text)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_signature_shop(uuid,uuid,jsonb,text)','EXECUTE')
-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='public.signature_shop_orders'::regclass) AND NOT has_table_privilege('authenticated','public.signature_shop_orders','SELECT,INSERT')
-- TIER: 3. AUTHOR: Club Shop. AFFECTS: new Signature avatar receipts and cart only.
-- WHY: Personalized artwork is exclusive to Club Shop, including a recorded zero-cost
-- checkout for Lifetime VIPs. The server, not a cart total, decides this benefit.
-- HOW: Serialize on the buyer, compare the full quote and debit once, then grant
-- every design in that same transaction. Never discard a paid receipt on rollback.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
DO $pre$
BEGIN
  IF to_regclass('public.signature_shop_orders') IS NOT NULL
    OR to_regprocedure('public.fn_signature_shop(uuid,uuid,jsonb,text)') IS NOT NULL
    OR to_regprocedure('public.deduct_diamonds(uuid,integer,text,text,text,jsonb,text,integer)') IS NULL
    OR to_regprocedure('public.fn_vip_entitlement(uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Unexpected Signature Shop dependencies';
  END IF;
END $pre$;

CREATE TABLE public.signature_shop_orders (
  -- Keep the receipt when a profile is deleted. The transaction verifies the buyer
  -- and locks that profile before recording any order.
  account_id uuid NOT NULL,
  sku text NOT NULL CHECK (sku IN ('high-roller','royal-crest','ace-of-ice')),
  request_id uuid NOT NULL,
  engraving text NOT NULL CHECK (engraving ~ '^[A-Z0-9]{1,4}$'),
  diamonds integer NOT NULL CHECK (diamonds >= 0),
  lifetime boolean NOT NULL CHECK (lifetime = (diamonds = 0)),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id,sku)
);
ALTER TABLE public.signature_shop_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.signature_shop_orders FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.signature_shop_orders TO service_role;
CREATE POLICY signature_shop_service_only ON public.signature_shop_orders
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE FUNCTION public.fn_signature_shop(
  p_account uuid, p_request uuid, p_cart jsonb, p_engraving text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public, extensions
AS $shop$
DECLARE
  prices constant jsonb := '{"high-roller":150,"royal-crest":250,"ace-of-ice":200}';
  quoted jsonb; prior jsonb; previous_text text; owned jsonb;
  is_lifetime boolean; available bigint; due integer; debit jsonb; ref text;
BEGIN
  IF p_account IS NULL THEN RAISE EXCEPTION 'Missing buyer'; END IF;
  IF p_request IS NULL THEN
    IF p_cart IS NOT NULL OR p_engraving IS NOT NULL THEN RAISE EXCEPTION 'Missing request'; END IF;
    SELECT diamonds INTO STRICT available FROM public.profiles WHERE id=p_account;
  ELSE
    IF jsonb_typeof(p_cart) IS DISTINCT FROM 'object' OR p_cart = '{}'::jsonb
      OR p_engraving IS NULL OR p_engraving !~ '^[A-Z0-9]{1,4}$' THEN
      RAISE EXCEPTION 'Invalid Signature Shop order';
    END IF;
    SELECT diamonds INTO STRICT available FROM public.profiles WHERE id=p_account FOR NO KEY UPDATE;
    SELECT jsonb_object_agg(sku,diamonds),min(engraving) INTO prior,previous_text
    FROM public.signature_shop_orders WHERE account_id=p_account AND request_id=p_request;
    IF prior IS NOT NULL AND (prior IS DISTINCT FROM p_cart OR previous_text IS DISTINCT FROM p_engraving) THEN
      RETURN jsonb_build_object('refusal','request_changed');
    END IF;
  END IF;

  SELECT state='lifetime' INTO STRICT is_lifetime FROM public.fn_vip_entitlement(p_account);
  IF is_lifetime IS NULL OR available IS NULL THEN RAISE EXCEPTION 'Membership or balance unavailable'; END IF;
  SELECT jsonb_object_agg(key,CASE WHEN is_lifetime THEN 0 ELSE value::integer END)
    INTO quoted FROM jsonb_each_text(prices);

  IF p_request IS NOT NULL AND prior IS NULL THEN
    IF NOT (quoted @> p_cart) OR EXISTS (SELECT 1 FROM jsonb_each(p_cart) WHERE jsonb_typeof(value) <> 'number' OR value::text !~ '^[0-9]+$') THEN RETURN jsonb_build_object('refusal','quote_changed'); END IF;
    IF EXISTS (SELECT 1 FROM public.signature_shop_orders WHERE account_id=p_account AND p_cart ? sku) THEN
      RETURN jsonb_build_object('refusal','already_owned');
    END IF;
    SELECT sum(value::integer) INTO STRICT due FROM jsonb_each_text(p_cart);
    IF due > available THEN RETURN jsonb_build_object('refusal','insufficient'); END IF;
    IF due > 0 THEN
      ref := 'signature_' || p_account::text || '_' || p_request::text;
      debit := public.deduct_diamonds(p_user_id=>p_account,p_amount=>due,
        p_description=>'Club Shop Signature Avatars',p_transaction_type=>'feature_purchase',
        p_source=>'feature_purchase',p_metadata=>jsonb_build_object('feature','signature_avatar',
          'consumption_class','durable','items',p_cart),
        p_reference_id=>ref);
      IF debit->>'success' IS DISTINCT FROM 'true' OR debit->>'idempotent' IS DISTINCT FROM 'false'
        OR (debit->>'charged')::integer IS DISTINCT FROM due
        OR (debit->>'balance')::bigint IS DISTINCT FROM available-due
        OR debit->>'reference_id' IS DISTINCT FROM ref THEN
        RAISE EXCEPTION 'Unconfirmed Signature debit';
      END IF;
      available := available-due;
    END IF;
    INSERT INTO public.signature_shop_orders(account_id,sku,request_id,engraving,diamonds,lifetime)
      SELECT p_account,key,p_request,p_engraving,value::integer,is_lifetime FROM jsonb_each_text(p_cart);
  END IF;

  SELECT coalesce(jsonb_object_agg(sku,jsonb_build_object(
    'requestId',request_id,'engraving',engraving,'paid',diamonds,'createdAt',created_at)), '{}'::jsonb)
    INTO owned FROM public.signature_shop_orders WHERE account_id=p_account;
  RETURN jsonb_build_object('account',p_account,'prices',quoted,'balance',available,'lifetime',is_lifetime,
    'owned',owned,'requestId',p_request,'replayed',prior IS NOT NULL);
END
$shop$;
REVOKE ALL ON FUNCTION public.fn_signature_shop(uuid,uuid,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_signature_shop(uuid,uuid,jsonb,text) TO service_role;

-- @probe-for: public.fn_signature_shop
DO $probe$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.signature_shop_orders'::regclass)
    OR has_table_privilege('authenticated','public.signature_shop_orders','INSERT,SELECT')
    OR has_table_privilege('anon','public.signature_shop_orders','INSERT,SELECT')
    OR has_function_privilege('authenticated','public.fn_signature_shop(uuid,uuid,jsonb,text)','EXECUTE')
    OR has_function_privilege('anon','public.fn_signature_shop(uuid,uuid,jsonb,text)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.fn_signature_shop(uuid,uuid,jsonb,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Invalid Signature Shop access';
  END IF;
  BEGIN
    PERFORM public.fn_signature_shop(gen_random_uuid(),null,null,null);
    RAISE EXCEPTION 'Missing buyer accepted';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ROLLBACK: remove the purchase door while preserving the buyers and audit history.
-- BEGIN;
-- DROP FUNCTION public.fn_signature_shop(uuid,uuid,jsonb,text);
-- REVOKE INSERT ON public.signature_shop_orders FROM service_role;
-- COMMIT;
COMMIT;
