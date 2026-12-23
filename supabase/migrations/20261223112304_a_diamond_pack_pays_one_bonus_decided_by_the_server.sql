-- 20261223112304_a_diamond_pack_pays_one_bonus_decided_by_the_server.sql
--
-- A DIAMOND PACK PAYS ONE BONUS, DECIDED BY THE SERVER
--
-- WHAT WAS WRONG. The bonus was eight numbers typed into diamond_packages.bonus_diamonds, copied into
-- the store code, and none below $100. It could not depend on who was buying. Settlement credited the
-- number on the purchase row and refused a paid purchase (DR8, in refuse mode) when the row was not
-- one single pack: a cart such as "Medium x2" matched no package name, so a member who paid for two
-- packs would have been credited nothing. None has completed one yet.
--
-- WHAT THIS DOES (owner-approved 2026-12-22, the VIP and diamond rewards plan).
--   everyone    5 percent from $25, 10 percent from $50, by the price of the pack
--   VIP         10 percent on every pack; the better of the two, never both added
--   first card  the base diamonds doubled up to 2,500 extra, once per person, or the percentage when
--   purchase    that is more; never both. An app store purchase settles through the same function and
--               counts the same way
-- The rules are one row of smarter_private.diamond_pack_bonus_terms. diamond_packages.bonus_diamonds is
-- worked out from it by trigger, and is what a visitor sees.
--
-- WHEN IT IS DECIDED. When the checkout is created, because the member must see it before paying:
-- fn_diamond_pack_freeze writes the bonus, the VIP status and the terms version on the pending row, and
-- a membership that lapses before the payment lands does not lower it. Settlement recomputes the bonus
-- from that quote, under the member's profile lock, and credits it in the same transaction. The one
-- thing it asks again is the double: of two open checkouts both quoted the double, the first to settle
-- gets it and the other gets its percentage. A purchase with no quote (an app store purchase, or a
-- checkout opened before this file) is decided at settlement and is never worth less than its row.
--
-- REPLAY. A completed purchase is answered from its row, as before. REFUND AND DISPUTE. Not changed:
-- they take back diamonds_amount + bonus_diamonds in proportion, and settlement writes the bonus it
-- credited into bonus_diamonds. A refunded first purchase does not give the double back.
--
-- THE 100-DIAMOND FIRST PURCHASE REWARD (20261223065439) is separate and is paid as well: a first $1
-- pack is 100 + 100 doubled + 100 reward. A member who bought before that reward existed still gets it
-- on their next purchase, but not the double.
--
-- Installs after 20261223065439, whose post-image of the card settlement it pins.
--
-- @replaces-md5: public.settle_diamond_card_purchase_atomic(uuid,text,text)=a097d6e4aa74faabf8a8fb54fc378284
-- @probe-exempt: public.settle_diamond_card_purchase_atomic moves money. The PostgreSQL contract settles every tier through it.
-- @probe-exempt: public.fn_diamond_pack_freeze writes to a pending purchase. The PostgreSQL contract freezes and settles through it.
-- @probe-exempt: public.fn_diamond_pack_offers is a read. The PostgreSQL contract compares every offer with what settlement credits.
-- @probe-exempt: smarter_private.diamond_pack_bonus is arithmetic over the terms row. The live proofs below run it.
-- @probe-exempt: smarter_private.diamond_pack_first_bonus is arithmetic over the terms row. The live proofs below run it.
-- @probe-exempt: smarter_private.diamond_pack_first_open is a read of one member. The PostgreSQL contract runs it through settlement.
-- @probe-exempt: smarter_private.diamond_pack_decide is a read of one purchase. The PostgreSQL contract runs it through settlement.
-- @probe-exempt: smarter_private.diamond_pack_terms_guard is the terms table trigger. The PostgreSQL contract writes through it.
-- @probe-exempt: smarter_private.diamond_pack_terms_reach_packages is the terms table trigger. The PostgreSQL contract writes through it.
-- @probe-exempt: smarter_private.diamond_package_carries_the_ladder is the package table trigger. The PostgreSQL contract writes through it.
-- @live-proof: (SELECT count(*) = 1 FROM smarter_private.diamond_pack_bonus_terms WHERE version = 1 AND step_one_from_usd = 25 AND step_one_percent = 5 AND step_two_from_usd = 50 AND step_two_percent = 10 AND vip_percent = 10 AND first_purchase_percent = 100 AND first_purchase_max_bonus = 2500)
-- @live-proof: (SELECT bool_and(bonus_diamonds = floor(diamonds::numeric * CASE WHEN price_usd >= 50 THEN 10 WHEN price_usd >= 25 THEN 5 ELSE 0 END / 100)) FROM public.diamond_packages)
-- @live-proof: smarter_private.diamond_pack_bonus(100,1,true,1) = 10 AND smarter_private.diamond_pack_bonus(5000,50,true,1) = 500 AND smarter_private.diamond_pack_first_bonus(100,1) = 100 AND smarter_private.diamond_pack_first_bonus(5000,1) = 2500
-- @live-proof: position('smarter_private.diamond_pack_decide(v_purchase.id, false)' in pg_get_functiondef('public.settle_diamond_card_purchase_atomic(uuid,text,text)'::regprocedure)) > 0
-- @live-proof: NOT has_function_privilege('authenticated','public.fn_diamond_pack_offers(uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_diamond_pack_freeze(uuid,uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_diamond_pack_freeze(uuid,uuid)','EXECUTE') AND NOT has_table_privilege('service_role','smarter_private.diamond_pack_bonus_terms','INSERT')
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- ---------------------------------------------------------------------------------------------
-- 1. THE RULES: ONE VERSIONED ROW
-- ---------------------------------------------------------------------------------------------
CREATE TABLE smarter_private.diamond_pack_bonus_terms (
 version integer PRIMARY KEY CHECK (version > 0),
 step_one_from_usd numeric NOT NULL CHECK (step_one_from_usd > 0),
 step_one_percent integer NOT NULL CHECK (step_one_percent BETWEEN 0 AND 100),
 step_two_from_usd numeric NOT NULL CHECK (step_two_from_usd >= step_one_from_usd),
 step_two_percent integer NOT NULL CHECK (step_two_percent BETWEEN step_one_percent AND 100),
 vip_percent integer NOT NULL CHECK (vip_percent BETWEEN 0 AND 100),
 first_purchase_percent integer NOT NULL CHECK (first_purchase_percent BETWEEN 0 AND 100),
 first_purchase_max_bonus integer NOT NULL CHECK (first_purchase_max_bonus >= 0),
 ruling text NOT NULL CHECK (length(btrim(ruling)) > 0),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE smarter_private.diamond_pack_bonus_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.diamond_pack_bonus_terms FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE smarter_private.diamond_pack_bonus_terms IS
 'The only place the diamond pack bonus is written down. The highest version is in force. A checkout keeps the version it was quoted under, so a version is never edited or deleted: a change is a new row.';
INSERT INTO smarter_private.diamond_pack_bonus_terms
 (version, step_one_from_usd, step_one_percent, step_two_from_usd, step_two_percent, vip_percent, first_purchase_percent, first_purchase_max_bonus, ruling)
VALUES (1, 25, 5, 50, 10, 10, 100, 2500,
 'Owner-approved 2026-12-22: 5 percent from $25 and 10 percent from $50 for everyone, 10 percent on every pack for a VIP, the better of the two and never both; the first card purchase doubles the base diamonds once per person. Decided 2026-12-23: at most 2,500 extra, or the percentage when that is more.');

CREATE FUNCTION smarter_private.diamond_pack_terms_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $terms_guard$
BEGIN
 IF TG_OP <> 'INSERT' THEN
  RAISE EXCEPTION 'Pack Bonus Terms Are Never Rewritten. Add A New Version.';
 END IF;
 IF NEW.version <> (SELECT coalesce(max(t.version),0) + 1 FROM smarter_private.diamond_pack_bonus_terms t) THEN
  RAISE EXCEPTION 'A Pack Bonus Version Takes The Next Number.';
 END IF;
 RETURN NEW;
END $terms_guard$;
CREATE TRIGGER pack_terms_are_versioned BEFORE INSERT OR UPDATE OR DELETE ON smarter_private.diamond_pack_bonus_terms
 FOR EACH ROW EXECUTE FUNCTION smarter_private.diamond_pack_terms_guard();

-- The percentage bonus on one pack: the better of the ladder and the VIP rate.
CREATE FUNCTION smarter_private.diamond_pack_bonus(base integer, price_usd numeric, vip boolean, v integer)
RETURNS integer LANGUAGE sql STABLE SET search_path='' AS $bonus$
 SELECT floor(base::numeric * greatest(
   CASE WHEN price_usd >= t.step_two_from_usd THEN t.step_two_percent
        WHEN price_usd >= t.step_one_from_usd THEN t.step_one_percent ELSE 0 END,
   CASE WHEN vip THEN t.vip_percent ELSE 0 END) / 100)::integer
 FROM smarter_private.diamond_pack_bonus_terms t WHERE t.version = v;
$bonus$;

-- The bonus on a whole first card purchase: its base doubled, up to the maximum. The callers pay this
-- or the percentage, whichever is more, never both.
CREATE FUNCTION smarter_private.diamond_pack_first_bonus(base bigint, v integer)
RETURNS integer LANGUAGE sql STABLE SET search_path='' AS $first_bonus$
 SELECT least(floor(base::numeric * t.first_purchase_percent / 100), t.first_purchase_max_bonus)::integer
 FROM smarter_private.diamond_pack_bonus_terms t WHERE t.version = v;
$first_bonus$;

-- diamond_packages.bonus_diamonds is what a reader without an account sees. It is worked out from the
-- terms on every write, so it cannot be typed in and cannot disagree. Named to fire after
-- marketplace_whole_dollar_price, which settles price_usd first.
CREATE FUNCTION smarter_private.diamond_package_carries_the_ladder() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $ladder$
BEGIN
 NEW.bonus_diamonds := smarter_private.diamond_pack_bonus(NEW.diamonds, NEW.price_usd, false,
   (SELECT max(t.version) FROM smarter_private.diamond_pack_bonus_terms t));
 RETURN NEW;
END $ladder$;
CREATE TRIGGER pack_bonus_follows_the_terms BEFORE INSERT OR UPDATE ON public.diamond_packages
 FOR EACH ROW EXECUTE FUNCTION smarter_private.diamond_package_carries_the_ladder();
UPDATE public.diamond_packages SET updated_at = now() WHERE package_key IS NOT NULL;

CREATE FUNCTION smarter_private.diamond_pack_terms_reach_packages() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $reach$
BEGIN
 UPDATE public.diamond_packages SET updated_at = now() WHERE package_key IS NOT NULL;
 RETURN NULL;
END $reach$;
CREATE TRIGGER pack_terms_reach_packages AFTER INSERT ON smarter_private.diamond_pack_bonus_terms
 FOR EACH ROW EXECUTE FUNCTION smarter_private.diamond_pack_terms_reach_packages();

-- ---------------------------------------------------------------------------------------------
-- 2. ONE PURCHASE, PRICED
-- ---------------------------------------------------------------------------------------------
-- One double per person, whatever a later writer does. Written only by the card settlement, in the
-- transaction that credits it. No foreign key: profiles is a hot table.
CREATE TABLE smarter_private.diamond_first_pack_doubles (
 user_id uuid PRIMARY KEY,
 purchase_id uuid NOT NULL UNIQUE,
 bonus integer NOT NULL CHECK (bonus > 0),
 credited_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE smarter_private.diamond_first_pack_doubles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.diamond_first_pack_doubles FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE smarter_private.diamond_first_pack_doubles IS
 'Who has had their first card purchase doubled, and which purchase it was. One row per person, never given back by a refund.';

-- No other pack was ever paid for and credited. A purchase refunded later still counts: the double is
-- once per person, not once per kept purchase. One refunded before it settled credited nothing.
CREATE FUNCTION smarter_private.diamond_pack_first_open(u uuid, except_purchase uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $first_open$
 SELECT u IS NOT NULL AND NOT EXISTS (SELECT FROM public.diamond_purchases d
  WHERE d.user_id = u AND d.completed_at IS NOT NULL AND d.id IS DISTINCT FROM except_purchase)
  AND NOT EXISTS (SELECT FROM smarter_private.diamond_first_pack_doubles f WHERE f.user_id = u);
$first_open$;

-- What a purchase pays. fresh: decide from the member as they are now (a quote). Otherwise the VIP
-- status and the terms version frozen in metadata.pack_quote are kept, and only the double is asked
-- again, because another purchase can have used it. A purchase nobody quoted (an app store purchase, or
-- a checkout opened before this file) is decided here. 'mismatch' names a row that disagrees with the
-- package table; the caller decides what that means.
CREATE FUNCTION smarter_private.diamond_pack_decide(p_purchase_id uuid, fresh boolean) RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $decide$
DECLARE
 r public.diamond_purchases%ROWTYPE;
 quote jsonb;
 cart jsonb;
 terms_version integer;
 vip boolean;
 first_purchase boolean;
 line record;
 shown integer;
 bonus integer;
 mismatch text;
BEGIN
 SELECT * INTO r FROM public.diamond_purchases d WHERE d.id = p_purchase_id;
 IF NOT FOUND THEN RETURN jsonb_build_object('mismatch','purchase_not_found'); END IF;
 IF NOT fresh AND jsonb_typeof(r.metadata -> 'pack_quote') = 'object' THEN quote := r.metadata -> 'pack_quote'; END IF;
 terms_version := coalesce((SELECT t.version FROM smarter_private.diamond_pack_bonus_terms t WHERE t.version = (quote ->> 'version')::integer),
  (SELECT max(t.version) FROM smarter_private.diamond_pack_bonus_terms t));
 vip := coalesce((quote ->> 'vip')::boolean, smarter_private.daily_v1_is_vip(r.user_id));
 first_purchase := smarter_private.diamond_pack_first_open(r.user_id, r.id);

 -- The cart the server wrote, or for a purchase without one, the single pack it is named after.
 IF jsonb_typeof(r.metadata -> 'cart_snapshot') = 'array' AND jsonb_array_length(r.metadata -> 'cart_snapshot') > 0 THEN
  cart := r.metadata -> 'cart_snapshot';
 ELSE
  SELECT jsonb_build_array(jsonb_build_object('id', k.package_key, 'quantity', 1)) INTO cart
  FROM public.diamond_packages k
  WHERE k.package_key = lower(r.package_name) OR lower(k.display_name) = lower(r.package_name)
  ORDER BY k.sort LIMIT 1;
 END IF;
 SELECT count(*) AS lines, count(k.package_key) AS known,
   sum(k.diamonds::bigint * l.quantity) AS diamonds, sum(k.price_usd * l.quantity) AS price_usd,
   sum(smarter_private.diamond_pack_bonus(k.diamonds, k.price_usd, vip, terms_version)::bigint * l.quantity) AS percent_bonus
  INTO line
  FROM jsonb_to_recordset(coalesce(cart,'[]'::jsonb)) AS l(id text, quantity integer)
  LEFT JOIN public.diamond_packages k ON k.package_key = l.id AND l.quantity > 0;

 shown := coalesce(r.bonus_diamonds, 0);
 bonus := line.percent_bonus;
 -- From here on first_purchase means "this purchase is paid the double": only when that is the more.
 first_purchase := first_purchase AND coalesce(smarter_private.diamond_pack_first_bonus(line.diamonds::bigint, terms_version) > bonus, false);
 IF first_purchase THEN bonus := smarter_private.diamond_pack_first_bonus(line.diamonds::bigint, terms_version); END IF;
 mismatch := CASE
  WHEN line.lines = 0 OR line.known <> line.lines THEN 'unknown_package'
  WHEN coalesce(r.diamonds_amount, -1) <> line.diamonds OR coalesce(r.price_usd, -1) <> line.price_usd THEN 'value_mismatch'
  WHEN fresh THEN NULL
  -- A quote is on the row twice, and both must say the same.
  WHEN quote IS NOT NULL AND shown IS DISTINCT FROM (quote ->> 'bonus')::integer THEN 'value_mismatch'
  WHEN quote IS NULL AND shown > line.percent_bonus THEN 'value_mismatch' END;
 RETURN jsonb_strip_nulls(jsonb_build_object(
  'version', terms_version, 'vip', vip, 'bonus', bonus, 'percent_bonus', line.percent_bonus, 'mismatch', mismatch,
  'kind', CASE WHEN mismatch IS NOT NULL THEN NULL WHEN first_purchase THEN 'first_purchase'
    WHEN coalesce(bonus,0) = 0 THEN 'none' WHEN vip THEN 'vip' ELSE 'ladder' END,
  'quoted_bonus', (quote ->> 'bonus')::integer,
  'double_already_used', CASE WHEN quote ->> 'kind' = 'first_purchase' AND NOT first_purchase THEN true END,
  'package', CASE WHEN mismatch IS NOT NULL THEN jsonb_build_object('diamonds', line.diamonds, 'price_usd', line.price_usd, 'percent_bonus', line.percent_bonus) END));
END $decide$;

-- ---------------------------------------------------------------------------------------------
-- 3. WHAT A MEMBER IS SHOWN, AND THE FREEZE
-- ---------------------------------------------------------------------------------------------
-- The bonus on every active pack bought alone, for this person, or for a visitor when p_user_id is
-- null. percent_bonus is what each pack is sure to pay inside a cart: the double is for the whole cart.
CREATE FUNCTION public.fn_diamond_pack_offers(p_user_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $offers$
 WITH who AS (
  SELECT coalesce(smarter_private.daily_v1_is_vip(p_user_id), false) AS vip,
         smarter_private.diamond_pack_first_open(p_user_id, NULL) AS first_purchase,
         t.version, t.vip_percent
  FROM smarter_private.diamond_pack_bonus_terms t ORDER BY t.version DESC LIMIT 1)
 SELECT jsonb_build_object('version', who.version, 'vip', who.vip, 'first_purchase', who.first_purchase, 'vip_percent', who.vip_percent,
  'packages', (SELECT coalesce(jsonb_object_agg(k.package_key, jsonb_build_object('diamonds', k.diamonds,
     'percent_bonus', b.percent_bonus, 'bonus', greatest(b.percent_bonus, b.first_bonus),
     'first_purchase', b.first_bonus > b.percent_bonus)),'{}'::jsonb)
   FROM public.diamond_packages k CROSS JOIN LATERAL (SELECT
     smarter_private.diamond_pack_bonus(k.diamonds, k.price_usd, who.vip, who.version) AS percent_bonus,
     CASE WHEN who.first_purchase THEN smarter_private.diamond_pack_first_bonus(k.diamonds, who.version) ELSE 0 END AS first_bonus) b
   WHERE k.active))
 FROM who;
$offers$;

-- Freeze what a pending checkout pays, at the moment the member confirms it. Also run when an open
-- checkout is handed back, so it always pays what the member was last shown.
CREATE FUNCTION public.fn_diamond_pack_freeze(p_purchase_id uuid, p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $freeze$
DECLARE d jsonb; found_id uuid;
BEGIN
 PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;
 SELECT x.id INTO found_id FROM public.diamond_purchases x
  WHERE x.id = p_purchase_id AND x.user_id = p_user_id AND x.status = 'pending' FOR UPDATE;
 IF found_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'purchase_not_pending'); END IF;
 d := smarter_private.diamond_pack_decide(p_purchase_id, true);
 IF d ? 'mismatch' THEN RETURN jsonb_build_object('success', false, 'error', d ->> 'mismatch'); END IF;
 UPDATE public.diamond_purchases
    SET bonus_diamonds = (d ->> 'bonus')::integer,
        metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('pack_quote', d || jsonb_build_object('frozen_at', now())),
        updated_at = now()
  WHERE id = p_purchase_id;
 RETURN jsonb_build_object('success', true) || d;
END $freeze$;

REVOKE ALL ON FUNCTION smarter_private.diamond_pack_terms_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_pack_bonus(integer,numeric,boolean,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_pack_first_bonus(bigint,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_package_carries_the_ladder() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_pack_terms_reach_packages() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_pack_first_open(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_pack_decide(uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_diamond_pack_offers(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_diamond_pack_freeze(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_pack_offers(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_diamond_pack_freeze(uuid,uuid) TO service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. SETTLEMENT CREDITS WHAT THE RULES SAY, IN THE SAME TRANSACTION
-- ---------------------------------------------------------------------------------------------
-- Edited in place over the body 20261223065439 leaves. The refund and dispute functions are not
-- changed: they already take back diamonds_amount + bonus_diamonds, and settlement now writes the
-- bonus it credited into that column.
DO $in_place$
DECLARE
 target constant regprocedure := 'public.settle_diamond_card_purchase_atomic(uuid,text,text)'::regprocedure;
 definition text := pg_get_functiondef(target);
 edited text := definition;
 prior_acl aclitem[]; prior_config text[]; prior_definer boolean;
 e record;
BEGIN
 IF md5(definition) <> 'a097d6e4aa74faabf8a8fb54fc378284' THEN
  RAISE EXCEPTION 'Review the installed card settlement before changing the pack bonus';
 END IF;
 SELECT p.proacl,p.proconfig,p.prosecdef INTO prior_acl,prior_config,prior_definer FROM pg_proc p WHERE p.oid=target;
 FOR e IN SELECT * FROM (VALUES
  (1,
   $before$  v_pkg public.diamond_packages%ROWTYPE;
  v_pkg_found boolean := false;
$before$,
   $after$  v_pack jsonb;
$after$),
  (2,
   $before$  BEGIN
    SELECT * INTO v_pkg FROM public.diamond_packages
     WHERE package_key = lower(COALESCE(v_purchase.package_name, ''))
        OR lower(display_name) = lower(COALESCE(v_purchase.package_name, ''))
     ORDER BY sort LIMIT 1;
    v_pkg_found := FOUND;

    IF NOT v_pkg_found THEN
      IF public.fn_ca_diamond_rule_mode('DR8:purchase_price_disagrees_with_package') = 'refuse' THEN
        v_refuse := COALESCE(v_refuse, 'DR8:purchase_price_disagrees_with_package');
      END IF;
      PERFORM public.fn_ca_diamond_incident(
        'DR8:purchase_price_disagrees_with_package', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'reason', 'unknown_package',
          'package_name', v_purchase.package_name,
          'row', jsonb_build_object('diamonds', v_purchase.diamonds_amount,
            'bonus', v_purchase.bonus_diamonds, 'price_usd', v_purchase.price_usd)));
    ELSIF COALESCE(v_purchase.diamonds_amount, -1) <> v_pkg.diamonds
       OR COALESCE(v_purchase.bonus_diamonds, -1) <> v_pkg.bonus_diamonds
       OR COALESCE(v_purchase.price_usd, -1) <> v_pkg.price_usd THEN
      IF public.fn_ca_diamond_rule_mode('DR8:purchase_price_disagrees_with_package') = 'refuse' THEN
        v_refuse := COALESCE(v_refuse, 'DR8:purchase_price_disagrees_with_package');
      END IF;
      PERFORM public.fn_ca_diamond_incident(
        'DR8:purchase_price_disagrees_with_package', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'reason', 'value_mismatch',
          'package_key', v_pkg.package_key,
          'row', jsonb_build_object('diamonds', v_purchase.diamonds_amount,
            'bonus', v_purchase.bonus_diamonds, 'price_usd', v_purchase.price_usd),
          'package', jsonb_build_object('diamonds', v_pkg.diamonds,
            'bonus', v_pkg.bonus_diamonds, 'price_usd', v_pkg.price_usd)));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
  END;
$before$,
   $after$  -- PACK BONUS (2026-12-23). One place prices a purchase: smarter_private.diamond_pack_decide. The
  -- profile lock taken above makes "first purchase" true for one settlement only.
  v_pack := smarter_private.diamond_pack_decide(v_purchase.id, false);
  IF v_pack ->> 'mismatch' IS NULL THEN
    v_purchase.bonus_diamonds := (v_pack ->> 'bonus')::integer;
    v_total := COALESCE(v_purchase.diamonds_amount, 0) + v_purchase.bonus_diamonds;
  ELSE
    BEGIN
      IF public.fn_ca_diamond_rule_mode('DR8:purchase_price_disagrees_with_package') = 'refuse' THEN
        v_refuse := COALESCE(v_refuse, 'DR8:purchase_price_disagrees_with_package');
      END IF;
      PERFORM public.fn_ca_diamond_incident(
        'DR8:purchase_price_disagrees_with_package', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'reason', v_pack ->> 'mismatch',
          'package_name', v_purchase.package_name,
          'row', jsonb_build_object('diamonds', v_purchase.diamonds_amount,
            'bonus', v_purchase.bonus_diamonds, 'price_usd', v_purchase.price_usd),
          'package', v_pack -> 'package'));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
  END IF;
$after$),
  (3,
   $before$     SET status = 'completed', stripe_checkout_session_id = p_session_id,
$before$,
   $after$     SET status = 'completed', stripe_checkout_session_id = p_session_id,
         bonus_diamonds = v_purchase.bonus_diamonds,
$after$),
  (4,
   $before$         metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
           'redemption_status', CASE$before$,
   $after$         metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
           'pack_bonus', v_pack,
           'redemption_status', CASE$after$),
  (5,
   $before$  v_credit := public.add_diamonds_to_balance(v_purchase.user_id, v_total, 'purchase',
$before$,
   $after$  IF v_pack ->> 'kind' = 'first_purchase' THEN
    INSERT INTO smarter_private.diamond_first_pack_doubles (user_id, purchase_id, bonus)
    VALUES (v_purchase.user_id, v_purchase.id, v_purchase.bonus_diamonds);
  END IF;

  v_credit := public.add_diamonds_to_balance(v_purchase.user_id, v_total, 'purchase',
$after$)
 ) AS edits(step,before_text,after_text) ORDER BY step LOOP
  IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
   RAISE EXCEPTION 'Anchor % of the card settlement was not found exactly once',e.step;
  END IF;
  edited:=replace(edited,e.before_text,e.after_text);
 END LOOP;
 EXECUTE edited;
 IF pg_get_functiondef(target) IS DISTINCT FROM edited OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=target
    AND p.proacl IS NOT DISTINCT FROM prior_acl AND p.proconfig IS NOT DISTINCT FROM prior_config AND p.prosecdef=prior_definer) THEN
  RAISE EXCEPTION 'Unrelated source, identity, grants or configuration changed for the card settlement';
 END IF;
END $in_place$;

-- What this file leaves installed.
DO $post$
BEGIN
 IF md5(pg_get_functiondef('public.settle_diamond_card_purchase_atomic(uuid,text,text)'::regprocedure)) IS DISTINCT FROM '720a8c066a998864bca8de4fa7b3f4fc' THEN
  RAISE EXCEPTION 'The card settlement is not the reviewed post-image: %', md5(pg_get_functiondef('public.settle_diamond_card_purchase_atomic(uuid,text,text)'::regprocedure));
 END IF;
END $post$;

COMMIT;
