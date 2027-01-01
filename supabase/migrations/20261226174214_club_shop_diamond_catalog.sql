-- 20261226174214_club_shop_diamond_catalog.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
-- Tier 3. Club Shop. A five-use time bank cost four times the three-use pack,
-- and ten throws cost 1500 while one cost 1 or 2. Preserve all receipts,
-- inventory, grants, sale windows and custom prices. No wallet is touched.
-- @replaces-md5: public.fn_seed_all_throwables_shop_item()=5de69e125c0bf0ce14e8bd6693adc90c
-- @live-proof: md5(pg_get_functiondef('public.fn_seed_all_throwables_shop_item()'::regprocedure)) = 'ca6d801c9dd31aba1affac90c5b35150'
-- @live-proof: has_function_privilege('service_role','public.fn_diamond_shop_catalog(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_diamond_shop_catalog(uuid)','EXECUTE')
-- @live-proof: has_function_privilege('authenticated','public.fn_diamond_shop_buy(uuid,text,uuid,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_diamond_shop_buy(uuid,text,uuid,integer)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $seed$
DECLARE definition text := pg_get_functiondef('public.fn_seed_all_throwables_shop_item()'::regprocedure);
BEGIN
  IF md5(definition) IS DISTINCT FROM '5de69e125c0bf0ce14e8bd6693adc90c' THEN
    RAISE EXCEPTION 'Review the installed throwables seed before repricing';
  END IF;
  EXECUTE replace(definition,'    1500,','    10,');
END $seed$;

-- @probe-exempt: public.fn_seed_all_throwables_shop_item Trigger requires a new club row. Pinned postimage below, exercised on isolated PostgreSQL.
DO $probe$
BEGIN
  IF md5(pg_get_functiondef('public.fn_seed_all_throwables_shop_item()'::regprocedure))
    IS DISTINCT FROM 'ca6d801c9dd31aba1affac90c5b35150' THEN
    RAISE EXCEPTION 'Only the new-club price should change';
  END IF;
END $probe$;

DO $$
DECLARE n int;
-- Club registration changes the number of packs between qualification and install.
-- Count separately, and fail closed on concurrent catalog changes.
expected int := 6 + (SELECT count(*) FROM public.club_shop_items
 WHERE is_active AND name='All Throwables Pack (10)' AND price=1500
 AND sale_price IS NULL AND stock IS NULL AND available_from IS NULL AND available_until IS NULL);
BEGIN
  IF NOT EXISTS (SELECT FROM public.club_shop_items) THEN RETURN; END IF;
  UPDATE public.club_shop_items i SET price = d.new_price
  FROM (VALUES ('All Throwables Pack (10)',1500,10,'throwable',10),
               ('Time Bank +60s',2000,15,'time_bank',3),
               ('Time Bank Bundle (+100s)',8000,20,'time_bank',5))
       d(title,old_price,new_price,kind,qty)
  WHERE i.name=d.title AND i.price=d.old_price AND i.item_type=d.kind
    AND i.grant_spec=jsonb_build_object('type',d.kind,'qty',d.qty)
    AND (d.kind='throwable' OR i.description LIKE '%[starter]')
    AND i.is_active AND i.stackable AND i.sale_price IS NULL AND i.stock IS NULL
    AND i.available_from IS NULL AND i.available_until IS NULL AND i.per_user_limit IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> expected OR expected < 7 THEN RAISE EXCEPTION 'Recheck defaults before pricing: %',n; END IF;
END $$;

-- Only the authenticated server route supplies the verified account.
CREATE FUNCTION public.fn_diamond_shop_catalog(p_account uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
 WITH entitlement AS MATERIALIZED (SELECT * FROM public.fn_vip_entitlement(p_account)),
 offers AS (
 SELECT f.feature, f.usage_type,
   CASE WHEN f.feature='all_in_squeeze' AND coalesce((e.features->>'all_in_squeeze')::boolean,false) THEN 0
        WHEN e.state='lifetime' AND c.asset_id IS NULL THEN 0
        ELSE public.fn_feature_price(p_account,f.feature) END AS price,
   (f.usage_type <> 'per_use' AND EXISTS (SELECT FROM public.feature_purchases p
       WHERE p.user_id=p_account AND p.feature=f.feature AND (p.expires_at IS NULL OR p.expires_at>now())))
   OR (c.asset_id IS NOT NULL AND (coalesce(e.state,'none') NOT IN ('trial','pass') OR EXISTS
       (SELECT FROM public.theme_asset_unlocks u WHERE u.user_id=p_account AND u.category=c.category AND u.asset_id=c.asset_id))
        AND coalesce(public.sp_theme_asset_is_owned(p_account,c.category,c.asset_id),false)) AS owned
 FROM public.feature_pricing f CROSS JOIN entitlement e
 LEFT JOIN public.cosmetic_catalog c ON f.feature=CASE WHEN c.category='cards_id'
    THEN 'card_back_'||c.asset_id ELSE 'studio:'||c.category||':'||c.asset_id END
 WHERE (c.tier = 'vip' AND f.usage_type='permanent')
 OR f.feature IN ('emoji_pack','tag_pack','rabbit_hunt','throwable','time_bank_seconds','all_in_squeeze'))
 SELECT jsonb_build_object('features',(SELECT jsonb_agg(o ORDER BY feature) FROM offers o),
   'passes',(SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('owned',
     EXISTS (SELECT FROM entitlement WHERE state IN ('vip','trial','lifetime','pass'))
     OR EXISTS (SELECT FROM public.premium_feature_access a WHERE a.user_id=p_account
       AND a.feature_key=p.feature_key AND a.expires_at>now())) ORDER BY diamond_cost,feature_key) FROM public.fn_premium_pass_catalog() p))
$$;
REVOKE ALL ON FUNCTION public.fn_diamond_shop_catalog(uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_shop_catalog(uuid) TO service_role;

-- Abort the entire transaction if eligibility or pricing changed during review.
CREATE FUNCTION public.fn_diamond_shop_buy(p_account uuid,p_key text,p_request uuid,p_expected int)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, extensions AS $$
DECLARE receipt jsonb;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_account OR p_expected IS NULL OR p_expected<=0
  THEN RAISE EXCEPTION 'Invalid buyer or offer'; END IF;
  receipt := public.fn_purchase_feature_v2(p_account,p_key,p_request);
  IF receipt->>'success'='true' AND (receipt->>'cost')::int IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'SHOP_PRICE_CHANGED';
  END IF;
  RETURN receipt;
END $$;
REVOKE ALL ON FUNCTION public.fn_diamond_shop_buy(uuid,text,uuid,int) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.fn_diamond_shop_buy(uuid,text,uuid,int) TO authenticated;

-- @probe-for: public.fn_diamond_shop_catalog
DO $probe$
DECLARE catalog jsonb := public.fn_diamond_shop_catalog(gen_random_uuid());
BEGIN
 IF jsonb_typeof(catalog->'passes') IS DISTINCT FROM 'array'
 OR has_function_privilege('authenticated','public.fn_diamond_shop_catalog(uuid)','EXECUTE')
 THEN RAISE EXCEPTION 'Shop catalog contract changed'; END IF;
END $probe$;
-- @probe-for: public.fn_diamond_shop_buy
DO $probe$
BEGIN
 IF has_function_privilege('anon','public.fn_diamond_shop_buy(uuid,text,uuid,int)','EXECUTE')
 THEN RAISE EXCEPTION 'Shop permissions changed'; END IF;
 BEGIN
   PERFORM public.fn_diamond_shop_buy(gen_random_uuid(),'throwable',gen_random_uuid(),1);
   RAISE EXCEPTION 'Shop accepted a mismatched account';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM <> 'Invalid buyer or offer' THEN RAISE; END IF;
 END;
END $probe$;
COMMIT;
-- Roll back in a new migration only after withdrawing the dependent client
-- and verifying that the six starter prices and platform defaults are unedited.
-- BEGIN;
-- DO $$ BEGIN EXECUTE replace(pg_get_functiondef('public.fn_seed_all_throwables_shop_item()'::regprocedure),'    10,','    1500,'); END $$;
-- DROP FUNCTION public.fn_diamond_shop_buy(uuid,text,uuid,int);
-- DROP FUNCTION public.fn_diamond_shop_catalog(uuid);
-- UPDATE public.club_shop_items SET price=CASE price WHEN 10 THEN 1500 WHEN 15 THEN 2000 ELSE 8000 END
-- WHERE (name,price) IN (('All Throwables Pack (10)',10),('Time Bank +60s',15),('Time Bank Bundle (+100s)',20))
-- AND sale_price IS NULL AND stock IS NULL AND available_from IS NULL AND available_until IS NULL;
-- COMMIT;
