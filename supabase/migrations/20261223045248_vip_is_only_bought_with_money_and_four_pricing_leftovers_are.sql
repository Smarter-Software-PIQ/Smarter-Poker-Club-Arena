-- VIP IS ONLY BOUGHT WITH MONEY, AND FOUR PRICING LEFTOVERS ARE CLOSED (2026-12-22).
--
-- Ruling (Dan): VIP is $1 for the first month, then $20 a month, and VIP is
-- only ever bought. A production audit on 2026-12-22 found four places that
-- still disagreed. This file closes all four in the database. It writes no
-- profile, no wallet and no ledger: nobody's VIP, Diamonds, chips or owned
-- items change.
--
-- A. DIAMONDS NO LONGER BUY VIP.
--    Two routes turned Diamonds into VIP status:
--    1. public.purchase_vip_with_diamonds_atomic (reached through _v2 and _v3
--       from World Hub /api/store/purchase-vip-with-diamonds). It debited the
--       wallet and wrote is_vip / vip_tier / vip_expires_at. It is the only
--       function of the three that moves anything, so it is the one replaced:
--       it now refuses and touches nothing. _v2 and _v3 are left byte for byte
--       as they are. _v3 cannot be dropped or reworded: Card checkout's own
--       health answer, marketplace_phase7_vip_acquisition_mutex_version(),
--       reads _v3's text and comment, and a NULL there closes Card checkout.
--       _v3 still replays the one request ever settled (2026-11-02, 2,000
--       Diamonds) from vip_diamond_purchase_requests; a replay grants nothing.
--       settle_diamond_card_purchase_atomic's retired 'vip_daily' branch calls
--       _v2 with a plan the old body already refused; it is refused still.
--    2. public.send_vip_gift_atomic with p_method = 'diamonds': the sender's
--       Diamonds bought a gift the friend redeemed as VIP. No Diamond gift was
--       ever sent (vip_gifts holds one row, paid by card). The function's
--       live text is rewritten in place with one refusal added after the
--       replay of an existing gift. Card gifts are untouched, and so are
--       settle / redeem / return / reverse and Lifetime card settlement, none
--       of which call either function above.
--    public.vip_pricing (monthly 1,999 / yearly 19,999 / lifetime 49,900
--    Diamonds, all active) is read by no function, view, policy or app code.
--    Its rows are kept as the record of the retired prices, switched off, and
--    a constraint keeps any row from being switched on again.
--    public.fn_purchase_vip_card was already a stub that answers
--    'not_implemented' and nothing calls it. It is dropped.
--
-- B. NO STORE PRODUCT SELLS VIP AT A PRICE THE RULING DOES NOT NAME.
--    public.iap_products held VIP at $9.99 monthly and $99.99 yearly, seeded
--    2026-09-08 from placeholder store prices. The native app is not shipped
--    (the client holds NATIVE_MARKETPLACE_PAYMENTS_READY = false) and
--    iap_events is empty, so nothing was ever sold. The two rows are DELETED
--    rather than switched off, because fn_iap_settle_event looks a product up
--    by id and never reads `active`: an inactive row would still settle a
--    store event into VIP. With the rows gone it answers 'unknown_product' and
--    files its own IAP:unknown_product incident. That function is not edited.
--    A constraint then allows a VIP store product only as the ruled monthly
--    $20, so a wrong price cannot be seeded again.
--
-- C. THE EMOJI PACK AND THE TAG PACK COST 200 DIAMONDS.
--    Both were 1 Diamond, permanent: the January seed
--    (202601242300_vip_subscriptions.sql) never repriced. feature_pricing has
--    no price-version table of its own: public.ca_commerce_price_versions
--    covers only the club and union SKUs in ca_commerce_products (neither pack
--    is one), and the DR8 rule guards Diamond card packages. The price of a
--    feature is the row, read server-side by fn_purchase_feature_v2 at the
--    moment of purchase, and every purchase keeps the price it paid in
--    feature_purchases.cost. So the mechanism is this UPDATE. Nobody owned
--    either pack when this was written; anyone who buys one before it installs
--    keeps it (fn_purchase_feature_v2 answers already_owned from
--    feature_purchases, which this file does not touch). Lifetime VIP still
--    includes both. A floor keeps a permanent unlock from being priced like a
--    per-use item again.
--
-- D. TWO DEAD VIP DEFINITIONS.
--    public.is_vip(uuid) read vip_subscriptions only, so it answered false
--    for Lifetime, gifted and promo-era members while every gate reads
--    profiles. No function, policy, view, trigger, default, constraint, cron
--    job or line of either repo calls it, and anon could execute it. Dropped.
--    feature_pricing.vip_tiers_included still listed bronze / silver / gold
--    on three rows. Those tiers were retired on 2026-09-04 (VIP is not a
--    ladder) and nothing reads the column. It is emptied, held empty by a
--    constraint, and its comment says so. The column stays: the schema
--    manifests of two repos name it.
--
-- Locks: brief ACCESS EXCLUSIVE on vip_pricing, iap_products and
-- feature_pricing for the constraints (three small tables; each constraint is
-- added NOT VALID and validated afterwards). No hot table is locked.
--
-- @replaces-md5: public.purchase_vip_with_diamonds_atomic(uuid,integer,integer,text,text,text)=57e4ca202b5679c6ac4d18cf456cc885
-- @replaces-md5: public.send_vip_gift_atomic(uuid,uuid,text,text,text,integer)=2a04057ea939ad8a452c49aee4145d46
-- @n-minus-1-safe: is_vip(uuid) and fn_purchase_vip_card have no caller in server/src, src, World Hub or the database
-- @live-proof: to_regprocedure('public.is_vip(uuid)') IS NULL AND to_regprocedure('public.fn_purchase_vip_card(uuid,text,integer)') IS NULL AND position('vip_is_only_bought_with_money' IN pg_get_functiondef('public.purchase_vip_with_diamonds_atomic(uuid,integer,integer,text,text,text)'::regprocedure)) > 0 AND position('vip_is_only_bought_with_money' IN pg_get_functiondef('public.send_vip_gift_atomic(uuid,uuid,text,text,text,integer)'::regprocedure)) > 0 AND NOT EXISTS (SELECT 1 FROM public.vip_pricing WHERE is_active) AND NOT EXISTS (SELECT 1 FROM public.iap_products WHERE kind = 'vip') AND NOT EXISTS (SELECT 1 FROM public.feature_pricing WHERE feature IN ('emoji_pack','tag_pack') AND diamond_cost IS DISTINCT FROM 200) AND public.marketplace_phase7_vip_acquisition_mutex_version() = 'marketplace_phase7_vip_acquisition_mutex:v1'

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.purchase_vip_with_diamonds_atomic(uuid,integer,integer,text,text,text)'::regprocedure))
     IS DISTINCT FROM '57e4ca202b5679c6ac4d18cf456cc885' THEN
    RAISE EXCEPTION 'vip-money-only-20261222: pre-image drift on purchase_vip_with_diamonds_atomic';
  END IF;
  IF md5(pg_get_functiondef('public.send_vip_gift_atomic(uuid,uuid,text,text,text,integer)'::regprocedure))
     IS DISTINCT FROM '2a04057ea939ad8a452c49aee4145d46' THEN
    RAISE EXCEPTION 'vip-money-only-20261222: pre-image drift on send_vip_gift_atomic';
  END IF;
  -- The two functions that are dropped are not pinned by md5: they leave no
  -- post-image to declare. What matters for a drop is that nothing uses them,
  -- which is checked below against the live catalog. Both must exist, so a
  -- changed signature stops here instead of at the DROP.
  IF to_regprocedure('public.is_vip(uuid)') IS NULL
     OR to_regprocedure('public.fn_purchase_vip_card(uuid,text,integer)') IS NULL THEN
    RAISE EXCEPTION 'vip-money-only-20261222: is_vip(uuid) or fn_purchase_vip_card(uuid,text,integer) is not there to drop';
  END IF;
  IF public.marketplace_phase7_vip_acquisition_mutex_version()
     IS DISTINCT FROM 'marketplace_phase7_vip_acquisition_mutex:v1' THEN
    RAISE EXCEPTION 'vip-money-only-20261222: Card checkout mutex is not healthy before this change';
  END IF;
  -- Nothing may depend on the two functions that are dropped.
  IF EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND p.oid NOT IN ('public.is_vip(uuid)'::regprocedure,
                         'public.fn_purchase_vip_card(uuid,text,integer)'::regprocedure)
       AND p.prokind IN ('f', 'p')
       AND (p.prosrc ~* '(^|[^a-z0-9_.])(public\.)?is_vip\s*\(' OR p.prosrc ~* 'fn_purchase_vip_card\s*\(')
  ) THEN
    RAISE EXCEPTION 'vip-money-only-20261222: a function still calls is_vip() or fn_purchase_vip_card()';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE COALESCE(qual, '') || ' ' || COALESCE(with_check, '') ~* '(^|[^a-z0-9_.])(public\.)?is_vip\s*\(')
     OR EXISTS (SELECT 1 FROM pg_views
                 WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
                   AND definition ~* '(^|[^a-z0-9_.])(public\.)?is_vip\s*\(')
     OR EXISTS (SELECT 1 FROM pg_depend
                 WHERE refobjid IN ('public.is_vip(uuid)'::regprocedure,
                                    'public.fn_purchase_vip_card(uuid,text,integer)'::regprocedure)
                   AND deptype = 'n') THEN
    RAISE EXCEPTION 'vip-money-only-20261222: a policy, view or dependent object still uses is_vip()';
  END IF;
  -- The store never sold VIP. If it has, deleting the product rows is no
  -- longer the right repair and a person must look first.
  IF EXISTS (SELECT 1 FROM public.iap_events WHERE product_id LIKE 'poker.smarter.clubarena.vip.%') THEN
    RAISE EXCEPTION 'vip-money-only-20261222: a store event names a VIP product; review before removing the products';
  END IF;
END $preimage$;

-- ─────────────────────────────────────────────────────────────────────────
-- A1. The one function that debited Diamonds and wrote VIP now refuses.
-- ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.purchase_vip_with_diamonds_atomic(p_user_id uuid, p_cost integer, p_days integer, p_plan text, p_reference_id text, p_description text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    /* VIP IS BOUGHT WITH MONEY ONLY (Dan, 2026-12-22).
       This function used to debit the wallet and write the membership. It now
       refuses every call and reads and writes nothing, so no caller - _v2,
       _v3, the retired vip_daily settlement branch, or anything written later
       - can turn Diamonds into VIP through it. Do not restore the old body. */
    RETURN jsonb_build_object(
        'success', false,
        'error', 'vip_is_only_bought_with_money'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.purchase_vip_with_diamonds_atomic(uuid, integer, integer, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_vip_with_diamonds_atomic(uuid, integer, integer, text, text, text)
  TO service_role;

COMMENT ON FUNCTION public.purchase_vip_with_diamonds_atomic(uuid, integer, integer, text, text, text) IS
  'RETIRED 2026-12-22: VIP is bought with money only. Refuses every call with vip_is_only_bought_with_money and touches nothing. Kept because _v2 and _v3 name it and Card checkout''s mutex health answer reads _v3.';

-- ─────────────────────────────────────────────────────────────────────────
-- A2. A VIP gift is paid by card. Production's text, one refusal added.
-- ─────────────────────────────────────────────────────────────────────────
-- The live text is rewritten in place (the anchored-edit pattern), so every
-- other byte of the function is production's own and nothing is retyped here.
-- The refusal is inserted in front of the price check, which stands after the
-- replay of an existing gift and before the friendship rule, the profile
-- locks and the wallet debit.
DO $gift$
DECLARE
  v_fn constant regprocedure :=
    'public.send_vip_gift_atomic(uuid,uuid,text,text,text,integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_anchor constant text :=
    E' IF p_amount IS DISTINCT FROM (CASE p_plan WHEN ''monthly'' THEN 2000 WHEN ''yearly'' THEN 20000 ELSE 50000 END) THEN\n';
  v_refusal constant text :=
       E' -- VIP IS BOUGHT WITH MONEY ONLY (Dan, 2026-12-22). A gift is paid by card.\n'
    || E' -- An existing gift replays above, so nothing already sent is lost; a new\n'
    || E' -- gift paid with Diamonds is refused before any lock, debit or row.\n'
    || E' IF p_method=''diamonds'' THEN\n'
    || E'   RETURN jsonb_build_object(''success'',false,''error'',''vip_is_only_bought_with_money'');\n'
    || E' END IF;\n';
  v_new text;
BEGIN
  IF length(v_def) - length(replace(v_def, v_anchor, '')) <> length(v_anchor) THEN
    RAISE EXCEPTION 'vip-money-only-20261222: the price check in send_vip_gift_atomic was not found exactly once';
  END IF;
  v_new := replace(v_def, v_anchor, v_refusal || v_anchor);
  EXECUTE v_new;
  IF pg_get_functiondef(v_fn) IS DISTINCT FROM v_new THEN
    RAISE EXCEPTION 'vip-money-only-20261222: send_vip_gift_atomic did not install as written';
  END IF;
END $gift$;

REVOKE ALL ON FUNCTION public.send_vip_gift_atomic(uuid, uuid, text, text, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.send_vip_gift_atomic(uuid, uuid, text, text, text, integer)
  TO service_role;

-- ─────────────────────────────────────────────────────────────────────────
-- A3. The Diamond price list for VIP is switched off and cannot come back.
-- ─────────────────────────────────────────────────────────────────────────
UPDATE public.vip_pricing SET is_active = false WHERE is_active IS DISTINCT FROM false;

ALTER TABLE public.vip_pricing
  ADD CONSTRAINT vip_pricing_no_diamond_price_is_active
  CHECK (is_active IS NOT DISTINCT FROM false) NOT VALID;
ALTER TABLE public.vip_pricing VALIDATE CONSTRAINT vip_pricing_no_diamond_price_is_active;

COMMENT ON TABLE public.vip_pricing IS
  'RETIRED 2026-12-22: VIP is bought with money only. These rows are the record of the Diamond prices VIP once carried (2026-09-05). Nothing reads this table and no row may be active.';

-- A4. The dead card stub.
DROP FUNCTION public.fn_purchase_vip_card(uuid, text, integer);

-- ─────────────────────────────────────────────────────────────────────────
-- B. No store product sells VIP at a price the ruling does not name.
-- ─────────────────────────────────────────────────────────────────────────
DELETE FROM public.iap_products WHERE kind = 'vip';

ALTER TABLE public.iap_products
  ADD CONSTRAINT iap_products_vip_is_the_ruled_monthly_price
  CHECK (kind <> 'vip' OR (vip_tier = 'monthly' AND price_usd = 20)) NOT VALID;
ALTER TABLE public.iap_products VALIDATE CONSTRAINT iap_products_vip_is_the_ruled_monthly_price;

-- ─────────────────────────────────────────────────────────────────────────
-- C. The emoji pack and the tag pack cost 200 Diamonds.
-- ─────────────────────────────────────────────────────────────────────────
UPDATE public.feature_pricing
   SET diamond_cost = 200
 WHERE feature IN ('emoji_pack', 'tag_pack')
   AND diamond_cost IS DISTINCT FROM 200;

ALTER TABLE public.feature_pricing
  ADD CONSTRAINT feature_pricing_permanent_unlock_is_not_priced_per_use
  CHECK (usage_type <> 'permanent' OR diamond_cost >= 25) NOT VALID;
ALTER TABLE public.feature_pricing VALIDATE CONSTRAINT feature_pricing_permanent_unlock_is_not_priced_per_use;

-- ─────────────────────────────────────────────────────────────────────────
-- D. Two dead VIP definitions.
-- ─────────────────────────────────────────────────────────────────────────
DROP FUNCTION public.is_vip(uuid);

UPDATE public.feature_pricing
   SET vip_tiers_included = '{}'::text[]
 WHERE vip_tiers_included IS DISTINCT FROM '{}'::text[];

ALTER TABLE public.feature_pricing
  ADD CONSTRAINT feature_pricing_vip_tiers_included_is_retired
  CHECK (vip_tiers_included IS NOT DISTINCT FROM '{}'::text[]) NOT VALID;
ALTER TABLE public.feature_pricing VALIDATE CONSTRAINT feature_pricing_vip_tiers_included_is_retired;

COMMENT ON COLUMN public.feature_pricing.vip_tiers_included IS
  'RETIRED 2026-12-22. Listed bronze / silver / gold, tiers that stopped existing on 2026-09-04 (VIP is not a ladder). Nothing reads it. Always the empty array; what VIP includes is decided by the functions that meter each feature.';

-- ─────────────────────────────────────────────────────────────────────────
-- Probes: each replaced function is run before commit, then undone.
-- ─────────────────────────────────────────────────────────────────────────
-- @probe-for: public.purchase_vip_with_diamonds_atomic
DO $probe$
DECLARE r jsonb;
BEGIN
  r := public.purchase_vip_with_diamonds_atomic(gen_random_uuid(), 2000, 30, 'monthly', 'vip-money-only-probe', NULL);
  IF COALESCE((r ->> 'success')::boolean, true) IS NOT FALSE
     OR r ->> 'error' IS DISTINCT FROM 'vip_is_only_bought_with_money' THEN
    RAISE EXCEPTION 'purchase_vip_with_diamonds_atomic did not refuse: %', r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.send_vip_gift_atomic
DO $probe$
DECLARE r jsonb;
BEGIN
  r := public.send_vip_gift_atomic(gen_random_uuid(), gen_random_uuid(), 'vip-money-only-probe', 'monthly', 'diamonds', 2000);
  IF COALESCE((r ->> 'success')::boolean, true) IS NOT FALSE
     OR r ->> 'error' IS DISTINCT FROM 'vip_is_only_bought_with_money' THEN
    RAISE EXCEPTION 'send_vip_gift_atomic accepted a Diamond-paid gift: %', r;
  END IF;
  -- A card gift between two strangers still reaches the friendship rule, so
  -- the card path was not closed with the Diamond one.
  r := public.send_vip_gift_atomic(gen_random_uuid(), gen_random_uuid(), 'vip-money-only-probe', 'monthly', 'card', 2000);
  IF r ->> 'error' IS DISTINCT FROM 'friends_required' THEN
    RAISE EXCEPTION 'send_vip_gift_atomic no longer reaches the card path: %', r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE
  v_src text;
BEGIN
  -- Post-images of the two functions this file pins and changes.
  IF md5(pg_get_functiondef('public.purchase_vip_with_diamonds_atomic(uuid,integer,integer,text,text,text)'::regprocedure))
     IS DISTINCT FROM 'e9e077df32aad16361295d613a2ed5b8' THEN
    RAISE EXCEPTION 'vip-money-only-20261222: post-image mismatch on purchase_vip_with_diamonds_atomic';
  END IF;
  IF md5(pg_get_functiondef('public.send_vip_gift_atomic(uuid,uuid,text,text,text,integer)'::regprocedure))
     IS DISTINCT FROM 'e7b4e5ea4ede9dfd0e8c65ea27785ce8' THEN
    RAISE EXCEPTION 'vip-money-only-20261222: post-image mismatch on send_vip_gift_atomic';
  END IF;
  SELECT prosrc INTO v_src FROM pg_proc
   WHERE oid = 'public.purchase_vip_with_diamonds_atomic(uuid,integer,integer,text,text,text)'::regprocedure;
  IF v_src !~ 'vip_is_only_bought_with_money'
     OR v_src ~* 'add_diamonds_to_balance|deduct_diamonds|UPDATE\s+public\.profiles|INSERT\s+INTO' THEN
    RAISE EXCEPTION 'vip-money-only-20261222: purchase_vip_with_diamonds_atomic can still move something';
  END IF;
  -- The gift refusal stands before the first lock on a profile and before the debit.
  SELECT prosrc INTO v_src FROM pg_proc
   WHERE oid = 'public.send_vip_gift_atomic(uuid,uuid,text,text,text,integer)'::regprocedure;
  IF position('vip_is_only_bought_with_money' IN v_src) = 0
     OR position('vip_is_only_bought_with_money' IN v_src) > position('public.add_diamonds_to_balance(' IN v_src)
     OR position('vip_is_only_bought_with_money' IN v_src) > position('FROM public.profiles WHERE id IN(p_sender,p_recipient)' IN v_src) THEN
    RAISE EXCEPTION 'vip-money-only-20261222: send_vip_gift_atomic does not refuse a Diamond gift before the wallet';
  END IF;
  -- Card checkout reads _v3 to decide whether it may open. It must still say yes.
  IF public.marketplace_phase7_vip_acquisition_mutex_version()
     IS DISTINCT FROM 'marketplace_phase7_vip_acquisition_mutex:v1' THEN
    RAISE EXCEPTION 'vip-money-only-20261222: Card checkout mutex answer changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.vip_pricing WHERE is_active IS DISTINCT FROM false) THEN
    RAISE EXCEPTION 'vip-money-only-20261222: a Diamond price for VIP is still active';
  END IF;
  IF EXISTS (SELECT 1 FROM public.iap_products WHERE kind = 'vip') THEN
    RAISE EXCEPTION 'vip-money-only-20261222: a VIP store product remains';
  END IF;
  -- Written as "no row at another price", not "two rows at 200": the pull
  -- request's rehearsal installs this file on a copy of production's schema
  -- that holds no rows, and the same sentence has to be true there.
  IF EXISTS (SELECT 1 FROM public.feature_pricing
              WHERE feature IN ('emoji_pack', 'tag_pack') AND diamond_cost IS DISTINCT FROM 200) THEN
    RAISE EXCEPTION 'vip-money-only-20261222: the emoji pack and tag pack are not both 200 Diamonds';
  END IF;
  IF EXISTS (SELECT 1 FROM public.feature_pricing WHERE vip_tiers_included IS DISTINCT FROM '{}'::text[]) THEN
    RAISE EXCEPTION 'vip-money-only-20261222: a retired VIP tier is still listed on a feature';
  END IF;
  IF to_regprocedure('public.is_vip(uuid)') IS NOT NULL
     OR to_regprocedure('public.fn_purchase_vip_card(uuid,text,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'vip-money-only-20261222: a dead VIP function survived';
  END IF;
END $postimage$;

COMMIT;
