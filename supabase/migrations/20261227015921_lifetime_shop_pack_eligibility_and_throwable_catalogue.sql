-- A charge replay resolves before availability. New Diamond purchases and card
-- checkout both check availability before spending. Lifetime players never draw
-- down these two pack balances. Leave every existing receipt and grant intact.
-- @replaces-md5: public.fn_shop_item_availability(uuid,uuid,uuid)=0b47c1abbb46b81c6ad2b6de8c822471
-- @replaces-md5: public.fn_seed_all_throwables_shop_item()=ca6d801c9dd31aba1affac90c5b35150
-- @live-proof: md5(pg_get_functiondef('public.fn_shop_item_availability(uuid,uuid,uuid)'::regprocedure)) = '931ac537d49ca391b2b8aee61fd76148'
-- @live-proof: md5(pg_get_functiondef('public.fn_seed_all_throwables_shop_item()'::regprocedure)) = '02939c57616e6a714ef5f52492d35afe'
-- @live-proof: NOT EXISTS (SELECT FROM public.club_shop_items WHERE is_active AND item_type='throwable' AND description NOT LIKE '%All 79 Table Throwables%')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $install$
DECLARE
  avail text := pg_get_functiondef('public.fn_shop_item_availability(uuid,uuid,uuid)'::regprocedure);
  seed text := pg_get_functiondef('public.fn_seed_all_throwables_shop_item()'::regprocedure);
BEGIN
  IF md5(avail) IS DISTINCT FROM '0b47c1abbb46b81c6ad2b6de8c822471'
     OR md5(seed) IS DISTINCT FROM 'ca6d801c9dd31aba1affac90c5b35150' THEN
    RAISE EXCEPTION 'Review changed shop availability or starter inventory before install';
  END IF;
  EXECUTE replace(avail,$old$  IF v_type = 'table_skin' THEN$old$,$new$  IF v_type IN ('throwable', 'time_bank') AND public.sp_is_lifetime_vip(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lifetime_included');
  END IF;
  IF v_type = 'table_skin' THEN$new$);
  EXECUTE replace(seed,'All 49 Table','All 79 Table');
END $install$;

-- Replace the exact-copy invariant under one transaction. The original unique
-- index and all other product, stock, price and image rules remain in force.
ALTER TABLE public.club_shop_items DROP CONSTRAINT club_shop_active_throwable_is_all_access;
UPDATE public.club_shop_items SET description = replace(description,'All 49 Table','All 79 Table')
 WHERE is_active AND item_type='throwable' AND description LIKE '%All 49 Table Throwables%';
ALTER TABLE public.club_shop_items
  ADD CONSTRAINT club_shop_active_throwable_is_all_access CHECK (
    NOT (
      COALESCE(is_active, false)
      AND (
        category = 'Throwables'
        OR COALESCE(grant_spec->>'type', '') = 'throwable'
      )
    )
    OR (
      name IS NOT DISTINCT FROM 'All Throwables Pack (10)'
      AND description IS NOT DISTINCT FROM
        'Ten Uses Across All 79 Table Throwables, Including Boxing Gloves, Water Guns, Eggs, Tomatoes, Snowballs, And More.'
      AND category IS NOT DISTINCT FROM 'Throwables'
      AND item_type IS NOT DISTINCT FROM 'throwable'
      AND image_url IS NOT DISTINCT FROM
        '/hub/club-arena/images/marketplace/throwables/all-throwables-access-v1.png'
      AND grant_spec IS NOT DISTINCT FROM jsonb_build_object('type', 'throwable', 'qty', 10)
      AND COALESCE(stackable, false)
      AND per_user_limit IS NULL
    )
  ) NOT VALID;
ALTER TABLE public.club_shop_items VALIDATE CONSTRAINT club_shop_active_throwable_is_all_access;

-- @probe-exempt: public.fn_seed_all_throwables_shop_item A club insert is not a migration probe. Verify the exact trigger body instead.
-- @probe-for: public.fn_shop_item_availability
DO $probe$
DECLARE
  buyer uuid;
  pack record;
BEGIN
  IF md5(pg_get_functiondef('public.fn_shop_item_availability(uuid,uuid,uuid)'::regprocedure)) IS DISTINCT FROM '931ac537d49ca391b2b8aee61fd76148'
     OR md5(pg_get_functiondef('public.fn_seed_all_throwables_shop_item()'::regprocedure)) IS DISTINCT FROM '02939c57616e6a714ef5f52492d35afe' THEN
    RAISE EXCEPTION 'Shop replacement body mismatch';
  END IF;
  SELECT id INTO buyer FROM public.profiles WHERE is_vip AND vip_tier='lifetime' LIMIT 1;
  IF buyer IS NOT NULL THEN
    FOR pack IN SELECT DISTINCT ON (item_type) club_id,id FROM public.club_shop_items
      WHERE is_active AND item_type IN ('throwable','time_bank') AND stock IS NULL
        AND available_from IS NULL AND available_until IS NULL
    LOOP
      IF public.fn_shop_item_availability(pack.club_id,buyer,pack.id)->>'reason' IS DISTINCT FROM 'lifetime_included' THEN
        RAISE EXCEPTION 'Unlimited pack was offered for sale';
      END IF;
    END LOOP;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Rollback requires a reviewed forward migration with the pinned old bodies.
-- Restore the previous description constraint, active copy and seed together.
-- Never unwind grants, inventory or purchase history.
COMMIT;
