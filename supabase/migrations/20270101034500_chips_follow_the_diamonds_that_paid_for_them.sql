-- Chips follow the Diamonds that paid for them (Ruling 27, 2026-12-31).
--
-- Dan, 2026-12-31: "Yes diamons purchased should deliver regular unrestricted chips. but diamonds
-- received in a $1 vip or vip renewal are restricted", and, asked about a spin that mixes the two:
-- "thats on you to decide". This replaces the December 30 rule, under which the larger share decided
-- the whole prize, so 501 bought Diamonds turned 499 free ones into regular chips.
--
-- WHAT CHANGES
--  1. A chip prize is regular in the share purchased Diamonds paid and promo (4x play-through) in the
--     rest. The promo part is rounded up to the cent over the whole prize, or the whole game.
--  2. The promo part is recorded whichever bank paid it. A prize a club, union or platform bank paid
--     used to carry no play-through at all.
--  3. diamond_purchase_lots is the only proof of a purchase, and one function answers how much is left.
--     It leaves out what the arena holds and what a dispute has frozen.
--  4. A returned entry puts its purchased Diamonds back into the purchases they came from, once.
--  5. The Earn Diamonds conversion spends reward Diamonds only.
--  6. The leak check, the Plinko notice and the card refund alert read the split.
--
-- Written for a server that goes live before the page does: payout_unrestricted stays, and is
-- true only when every chip is regular, so an open tab can promise less than it pays and never more.
--
-- No past prize, chip, Diamond or lot is changed. There were 0 mixed spins when this was written.
-- Regression: tests/chips-follow-the-diamonds-that-paid.law.test.ts.
--
-- @replaces-md5: public.deduct_diamonds(uuid,bigint,text,text,text,jsonb,text,integer)=8ecde5af3ca5864ebc619c68aad3fab0
-- @replaces-md5: public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)=8e95f702986fb4f5cf0784b51f301ea3
-- @replaces-md5: public.settle_diamond_card_purchase_atomic(uuid,text,text)=720a8c066a998864bca8de4fa7b3f4fc
-- @replaces-md5: public.fn_diamond_purchase_refund(uuid,integer,integer)=6479190df115aca3e095a71efb6d64d5
-- @replaces-md5: public.fn_micro_task_convert_diamonds(uuid,text,uuid)=42e9aa22cb5334cfea508e9c5688e50b
-- @replaces-md5: public.fn_diamond_game_take_bet(uuid,bigint,boolean,text,text,text,jsonb,uuid,text)=d3eec69e251d148a7de19d05d7ecf9ed
-- @replaces-md5: public.fn_ca_my_diamond_spin_funding_preview(bigint)=f106f3f84c6fffe68751b6da40a720f8
-- @replaces-md5: public.fn_wheel_spin_v7_core(uuid,uuid,text,bigint,text,uuid)=87f9feca9f87a7f520e9f85e1ce255a1
-- @replaces-md5: public.fn_wheel_award_receipt(uuid)=f7b9c56ea697db603424cb74b5a32684
-- @replaces-md5: public.fn_wheel_bonus_public_award(wheel_bonus_awards,boolean)=72c72ffc140425323d5d5a8fb2861f48
-- @replaces-md5: public.fn_diamond_game_pay_chips(text,uuid,text,uuid,uuid,numeric,text,text,jsonb)=7537021cc3a2920469c3067a6ae87cf1
-- @replaces-md5: public.fn_ca_promo_untracked_leak_check(timestamp with time zone)=6192abb8202cb358778bac3817fa1246
-- @replaces-md5: public.fn_ca_promo_plinko_grants(uuid)=4aeb8c2d111957d9e3c01a6ee133460d
-- @replaces-md5: public.fn_ca_promo_plinko_notice(uuid,text)=7079c181994bfeaa8d02b4da1b35f8b3
-- @replaces-md5: public.fn_ca_diamond_lot_refund_unrestricted_guard()=349b1db8c33ff0378772e9669c1b8449
-- @replaces-md5: public.fn_ca_promo_cashout_requests_trigger()=ff59ab4a804fb70d6ecac10d091ba4bc
-- @replaces-md5: public.fn_wheel_purchased_available(uuid)=ba0ea16a410249018d2c89dde665bfdb
-- @replaces-md5: public.fn_wheel_purchased_balance(uuid)=ad83796089cef1d360a396499c9824dc
-- @replaces-md5: public.fn_ca_giftable_balance(uuid)=40eb114558999e2fb7a382af78248d0c
-- @replaces-md5: public.fn_ca_consume_purchase_lots(uuid,bigint)=3d7bf952e4402bc92ec12e999d3403c9
-- @replaces-md5: public.fn_ca_promo_add_daily_prize(uuid)=ea88800e00b2e9f22222c8edca3a2829
-- @replaces-md5: public.fn_ca_promo_play_through_on_ledger()=76132a1886bc95506f3b14a4cba6ea0c
-- @replaces-md5: public.fn_poker_diamond_release(uuid,uuid)=f52d63d2163f3f85dfe1e72a1ef267e7
-- @replaces-md5: public.fn_ca_commerce_refund(uuid,integer,integer,text,text)=6321c124c7112a22ae0552bfa144d5ef
-- @live-proof: md5(pg_get_functiondef('public.deduct_diamonds(uuid,bigint,text,text,text,jsonb,text,integer)'::regprocedure)) = '0d94ecb429f1e5599099758998df684c'
-- @live-proof: md5(pg_get_functiondef('public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)'::regprocedure)) = '496fbd71f517618c72d3a92f963b2cb3'
-- @live-proof: md5(pg_get_functiondef('public.settle_diamond_card_purchase_atomic(uuid,text,text)'::regprocedure)) = '51b7c1910b6319b4b755e8ffcd574890'
-- @live-proof: md5(pg_get_functiondef('public.fn_diamond_purchase_refund(uuid,integer,integer)'::regprocedure)) = '667c25f559959b8eee122b3974a4df12'
-- @live-proof: md5(pg_get_functiondef('public.fn_micro_task_convert_diamonds(uuid,text,uuid)'::regprocedure)) = 'c51d2be64aa7018a34248e8af439eeee'
-- @live-proof: md5(pg_get_functiondef('public.fn_diamond_game_take_bet(uuid,bigint,boolean,text,text,text,jsonb,uuid,text)'::regprocedure)) = '4b4318f08b995860276741d24d6a1d68'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_my_diamond_spin_funding_preview(bigint)'::regprocedure)) = '763778dabab52bd6ff83254b98587227'
-- @live-proof: md5(pg_get_functiondef('public.fn_wheel_spin_v7_core(uuid,uuid,text,bigint,text,uuid)'::regprocedure)) = '2719560f35396a0422d0640434c4f87b'
-- @live-proof: md5(pg_get_functiondef('public.fn_wheel_award_receipt(uuid)'::regprocedure)) = '170f32cff87126022cbfc1d7c67a7f0c'
-- @live-proof: md5(pg_get_functiondef('public.fn_wheel_bonus_public_award(wheel_bonus_awards,boolean)'::regprocedure)) = '13df62f9bc463cc18c5447736852f947'
-- @live-proof: md5(pg_get_functiondef('public.fn_diamond_game_pay_chips(text,uuid,text,uuid,uuid,numeric,text,text,jsonb)'::regprocedure)) = '63eed7ee0051f4908d23c82b1670076a'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_untracked_leak_check(timestamp with time zone)'::regprocedure)) = '690f5c1953434c13ee58b6a2ddeb8acd'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_plinko_grants(uuid)'::regprocedure)) = 'b509cb711732170abcae3a9cd56c0cba'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_plinko_notice(uuid,text)'::regprocedure)) = 'b4f4fef8eaa21b34c0abb870af19487d'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_lot_refund_unrestricted_guard()'::regprocedure)) = '8c4f94efdcb4084387b6f42694642146'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_cashout_requests_trigger()'::regprocedure)) = '54849bf4a13dd7b0c362ee7f2bad7c9b'
-- @live-proof: md5(pg_get_functiondef('public.fn_wheel_purchased_available(uuid)'::regprocedure)) = 'f57cf9dc79c56a11c6fd75b38c57bdad'
-- @live-proof: md5(pg_get_functiondef('public.fn_wheel_purchased_balance(uuid)'::regprocedure)) = 'de9005913e53d29449c94bf3183b780d'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_giftable_balance(uuid)'::regprocedure)) = 'e9e95f04f5983c0f8153130601e32b04'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_consume_purchase_lots(uuid,bigint)'::regprocedure)) = 'fafff56cd63f8d21afde6fe4038cef70'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_add_daily_prize(uuid)'::regprocedure)) = 'a6a8dd9e5144f56773b195db6cedbb0d'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_play_through_on_ledger()'::regprocedure)) = '534fbaaff235a2319810aeb31693aa71'
-- @live-proof: md5(pg_get_functiondef('public.fn_poker_diamond_release(uuid,uuid)'::regprocedure)) = '94fbf9bb4a4467123e8aac02271183e9'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_commerce_refund(uuid,integer,integer,text,text)'::regprocedure)) = 'f619c1dd9d2528b6b36ef5cd3bb276ad'
-- @nullable: diamond_chip_prize_splits.award_id

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.deduct_diamonds(uuid,bigint,text,text,text,jsonb,text,integer)', '8ecde5af3ca5864ebc619c68aad3fab0', '0d94ecb429f1e5599099758998df684c'),
    ('public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)', '8e95f702986fb4f5cf0784b51f301ea3', '496fbd71f517618c72d3a92f963b2cb3'),
    ('public.settle_diamond_card_purchase_atomic(uuid,text,text)', '720a8c066a998864bca8de4fa7b3f4fc', '51b7c1910b6319b4b755e8ffcd574890'),
    ('public.fn_diamond_purchase_refund(uuid,integer,integer)', '6479190df115aca3e095a71efb6d64d5', '667c25f559959b8eee122b3974a4df12'),
    ('public.fn_micro_task_convert_diamonds(uuid,text,uuid)', '42e9aa22cb5334cfea508e9c5688e50b', 'c51d2be64aa7018a34248e8af439eeee'),
    ('public.fn_diamond_game_take_bet(uuid,bigint,boolean,text,text,text,jsonb,uuid,text)', 'd3eec69e251d148a7de19d05d7ecf9ed', '4b4318f08b995860276741d24d6a1d68'),
    ('public.fn_ca_my_diamond_spin_funding_preview(bigint)', 'f106f3f84c6fffe68751b6da40a720f8', '763778dabab52bd6ff83254b98587227'),
    ('public.fn_wheel_spin_v7_core(uuid,uuid,text,bigint,text,uuid)', '87f9feca9f87a7f520e9f85e1ce255a1', '2719560f35396a0422d0640434c4f87b'),
    ('public.fn_wheel_award_receipt(uuid)', 'f7b9c56ea697db603424cb74b5a32684', '170f32cff87126022cbfc1d7c67a7f0c'),
    ('public.fn_wheel_bonus_public_award(wheel_bonus_awards,boolean)', '72c72ffc140425323d5d5a8fb2861f48', '13df62f9bc463cc18c5447736852f947'),
    ('public.fn_diamond_game_pay_chips(text,uuid,text,uuid,uuid,numeric,text,text,jsonb)', '7537021cc3a2920469c3067a6ae87cf1', '63eed7ee0051f4908d23c82b1670076a'),
    ('public.fn_ca_promo_untracked_leak_check(timestamp with time zone)', '6192abb8202cb358778bac3817fa1246', '690f5c1953434c13ee58b6a2ddeb8acd'),
    ('public.fn_ca_promo_plinko_grants(uuid)', '4aeb8c2d111957d9e3c01a6ee133460d', 'b509cb711732170abcae3a9cd56c0cba'),
    ('public.fn_ca_promo_plinko_notice(uuid,text)', '7079c181994bfeaa8d02b4da1b35f8b3', 'b4f4fef8eaa21b34c0abb870af19487d'),
    ('public.fn_ca_diamond_lot_refund_unrestricted_guard()', '349b1db8c33ff0378772e9669c1b8449', '8c4f94efdcb4084387b6f42694642146'),
    ('public.fn_ca_promo_cashout_requests_trigger()', 'ff59ab4a804fb70d6ecac10d091ba4bc', '54849bf4a13dd7b0c362ee7f2bad7c9b'),
    ('public.fn_wheel_purchased_available(uuid)', 'ba0ea16a410249018d2c89dde665bfdb', 'f57cf9dc79c56a11c6fd75b38c57bdad'),
    ('public.fn_wheel_purchased_balance(uuid)', 'ad83796089cef1d360a396499c9824dc', 'de9005913e53d29449c94bf3183b780d'),
    ('public.fn_ca_giftable_balance(uuid)', '40eb114558999e2fb7a382af78248d0c', 'e9e95f04f5983c0f8153130601e32b04'),
    ('public.fn_ca_consume_purchase_lots(uuid,bigint)', '3d7bf952e4402bc92ec12e999d3403c9', 'fafff56cd63f8d21afde6fe4038cef70'),
    ('public.fn_ca_promo_add_daily_prize(uuid)', 'ea88800e00b2e9f22222c8edca3a2829', 'a6a8dd9e5144f56773b195db6cedbb0d'),
    ('public.fn_ca_promo_play_through_on_ledger()', '76132a1886bc95506f3b14a4cba6ea0c', '534fbaaff235a2319810aeb31693aa71'),
    ('public.fn_poker_diamond_release(uuid,uuid)', 'f52d63d2163f3f85dfe1e72a1ef267e7', '94fbf9bb4a4467123e8aac02271183e9'),
    ('public.fn_ca_commerce_refund(uuid,integer,integer,text,text)', '6321c124c7112a22ae0552bfa144d5ef', 'f619c1dd9d2528b6b36ef5cd3bb276ad')
  ) v(sig, pre, post) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION '% is not the definition this was proved against: %', r.sig, md5(pg_get_functiondef(r.sig::regprocedure));
    END IF;
  END LOOP;
END $pre$;

CREATE TABLE public.diamond_chip_prize_splits (
  prize_key text PRIMARY KEY,
  spin_id uuid,
  award_id uuid,
  club_id uuid NOT NULL,
  player_id uuid NOT NULL,
  category text NOT NULL,
  prize numeric NOT NULL CHECK (prize > 0),
  regular numeric NOT NULL CHECK (regular >= 0),
  restricted numeric NOT NULL CHECK (restricted >= 0),
  purchased_used bigint NOT NULL CHECK (purchased_used >= 0),
  reward_used bigint NOT NULL CHECK (reward_used >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT diamond_chip_prize_splits_whole CHECK (regular + restricted = prize),
  CONSTRAINT diamond_chip_prize_splits_regular_was_bought CHECK (regular = 0 OR purchased_used > 0)
);
CREATE INDEX diamond_chip_prize_splits_award ON public.diamond_chip_prize_splits (award_id) WHERE award_id IS NOT NULL;
CREATE INDEX diamond_chip_prize_splits_player ON public.diamond_chip_prize_splits (player_id, created_at);

CREATE TABLE public.diamond_purchase_lot_uses (
  debit_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  user_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  returned bigint NOT NULL DEFAULT 0 CHECK (returned >= 0),
  -- Spent while a card dispute held the purchase: it paid as a reward Diamond, and still comes home to its purchase.
  disputed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (debit_id, lot_id),
  CONSTRAINT diamond_purchase_lot_uses_never_over_returned CHECK (returned <= amount)
);

CREATE TABLE public.diamond_entry_returns (
  refund_id uuid PRIMARY KEY,
  entry_id uuid NOT NULL,
  user_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  purchased bigint NOT NULL CHECK (purchased >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT diamond_entry_returns_within_the_refund CHECK (purchased <= amount)
);
CREATE INDEX diamond_entry_returns_entry ON public.diamond_entry_returns (entry_id);

-- A card refund takes the purchase's whole amount from the wallet, also when some of its Diamonds are spent or at a
-- table. Something else paid for those: another purchase (by_lot), reward Diamonds, or a debt. When they come home,
-- they belong to whoever paid.
CREATE TABLE public.diamond_lot_covers (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  by_lot uuid,
  paid_by text NOT NULL CHECK (paid_by IN ('lot', 'reward', 'debt')),
  amount bigint NOT NULL CHECK (amount > 0),
  returned bigint NOT NULL DEFAULT 0 CHECK (returned >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT diamond_lot_covers_never_over_returned CHECK (returned <= amount),
  CONSTRAINT diamond_lot_covers_names_its_lot CHECK ((by_lot IS NOT NULL) = (paid_by = 'lot'))
);
CREATE INDEX diamond_lot_covers_open ON public.diamond_lot_covers (lot_id, id) WHERE returned < amount;
CREATE INDEX diamond_lot_covers_user ON public.diamond_lot_covers (user_id) WHERE returned < amount;

-- From when every chip prize has a split. A game prize paid later without one is a leak. The minute lets a payment
-- that was already running finish under the functions it began with.
CREATE TABLE public.diamond_chip_prize_split_start (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  started_at timestamptz NOT NULL
);
INSERT INTO public.diamond_chip_prize_split_start (started_at) VALUES (clock_timestamp() + interval '1 minute');

ALTER TABLE public.diamond_chip_prize_splits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diamond_purchase_lot_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diamond_entry_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diamond_lot_covers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diamond_chip_prize_split_start ENABLE ROW LEVEL SECURITY;
-- Only the functions below write these. The server role may read them.
REVOKE ALL ON public.diamond_chip_prize_splits, public.diamond_purchase_lot_uses, public.diamond_entry_returns, public.diamond_lot_covers, public.diamond_chip_prize_split_start
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.diamond_chip_prize_splits, public.diamond_purchase_lot_uses, public.diamond_entry_returns, public.diamond_lot_covers, public.diamond_chip_prize_split_start TO service_role;

-- ── One answer to "how many purchased Diamonds does this player hold" ─────────
CREATE FUNCTION public.fn_ca_purchased_diamonds(p_user uuid, p_with_frozen boolean DEFAULT false)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Diamonds held by the arena are in no wallet, so they are in neither figure.
  SELECT LEAST(
    (SELECT COALESCE(sum(GREATEST(l.issued - l.consumed - l.refunded - l.arena_reserved, 0)), 0)
       FROM public.diamond_purchase_lots l
      WHERE l.user_id = p_user AND (p_with_frozen OR l.frozen_at IS NULL)),
    COALESCE((SELECT GREATEST(p.diamonds, 0) FROM public.profiles p WHERE p.id = p_user), 0))::bigint;
$function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_purchased_available(p_user uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT public.fn_ca_purchased_diamonds(p_user)::integer;
$function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_purchased_balance(p_user uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 SELECT public.fn_ca_purchased_diamonds(p_user)
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_giftable_balance(p_user_id uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Purchased Diamonds are never gifted (rulings 1, 4 and 27), and neither are those a dispute has frozen.
  SELECT GREATEST(
    COALESCE((SELECT p.diamonds FROM public.profiles p WHERE p.id = p_user_id), 0)
      - public.fn_ca_purchased_diamonds(p_user_id, true), 0)::bigint;
$function$;

-- ── Taking purchased Diamonds says which purchase each one came from ──────────
CREATE FUNCTION public.fn_ca_take_purchase_lots(p_user_id uuid, p_amount bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_left bigint := COALESCE(p_amount, 0);
  v_lot record;
  v_take bigint;
  v_taken jsonb := '[]'::jsonb;
  v_held jsonb;
  v_state text;
  v_inner_state text;
BEGIN
  IF v_left <= 0 THEN
    RETURN v_taken;
  END IF;
  BEGIN
    FOR v_lot IN
      SELECT l.id, (l.issued - l.consumed - l.refunded - l.arena_reserved) AS avail
        FROM public.diamond_purchase_lots l
       WHERE l.user_id = p_user_id AND l.frozen_at IS NULL
         AND (l.issued - l.consumed - l.refunded - l.arena_reserved) > 0
       ORDER BY l.created_at, l.id
       FOR UPDATE
    LOOP
      EXIT WHEN v_left <= 0;
      v_take := LEAST(v_lot.avail, v_left);
      UPDATE public.diamond_purchase_lots SET consumed = consumed + v_take WHERE id = v_lot.id;
      v_left := v_left - v_take;
      v_taken := v_taken || jsonb_build_object('lot_id', v_lot.id, 'amount', v_take);
    END LOOP;
    -- A disputed purchase is never spent as purchased. Once its Diamonds are gone its lot says so, or winning the
    -- dispute would turn later reward Diamonds into purchased ones. The debit keeps them, marked, for its return.
    v_held := public.fn_ca_clip_purchase_lots(p_user_id);
    SELECT v_taken || COALESCE(jsonb_agg(h || '{"disputed":true}'::jsonb), '[]'::jsonb) INTO v_taken
      FROM jsonb_array_elements(v_held) h;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    -- Every lot update above was rolled back with this block, so nothing was taken.
    v_taken := '[]'::jsonb;
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR9:purchase_lot_write_failed', 'critical', p_user_id, p_amount,
        'fn_ca_take_purchase_lots', jsonb_build_object('sqlstate', v_state, 'message', SQLERRM));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_inner_state = RETURNED_SQLSTATE;
      IF v_inner_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
  END;
  RETURN v_taken;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_consume_purchase_lots(p_user_id uuid, p_amount bigint)
 RETURNS bigint
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(sum((t ->> 'amount')::bigint), 0)::bigint
    FROM jsonb_array_elements(public.fn_ca_take_purchase_lots(p_user_id, p_amount)) t
   WHERE NOT COALESCE((t ->> 'disputed')::boolean, false);
$function$;

-- One debit's purchased Diamonds, purchase by purchase. Returns how many there were.
CREATE FUNCTION public.fn_ca_record_lot_uses(p_debit uuid, p_user uuid, p_taken jsonb)
 RETURNS bigint
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH used AS (
    INSERT INTO public.diamond_purchase_lot_uses (debit_id, lot_id, user_id, amount, disputed)
    SELECT p_debit, (t ->> 'lot_id')::uuid, p_user, (t ->> 'amount')::bigint, COALESCE((t ->> 'disputed')::boolean, false)
      FROM jsonb_array_elements(COALESCE(p_taken, '[]'::jsonb)) t
    RETURNING amount)
  SELECT COALESCE(sum(amount), 0)::bigint FROM used;
$function$;

-- Lots that count Diamonds the wallet no longer holds are spent for the difference, so the next reward Diamonds the
-- player receives are never read as purchased ones. Returns what each lot gave up.
CREATE FUNCTION public.fn_ca_clip_purchase_lots(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_over bigint; v_lot record; v_take bigint; v_cut jsonb := '[]'::jsonb;
BEGIN
  SELECT COALESCE(sum(GREATEST(l.issued - l.consumed - l.refunded - l.arena_reserved, 0)), 0)
         - COALESCE((SELECT GREATEST(p.diamonds, 0) FROM public.profiles p WHERE p.id = p_user), 0)
    INTO v_over FROM public.diamond_purchase_lots l WHERE l.user_id = p_user;
  IF COALESCE(v_over, 0) <= 0 THEN RETURN v_cut; END IF;
  FOR v_lot IN
    SELECT l.id, (l.issued - l.consumed - l.refunded - l.arena_reserved) AS avail
      FROM public.diamond_purchase_lots l
     WHERE l.user_id = p_user AND (l.issued - l.consumed - l.refunded - l.arena_reserved) > 0
     ORDER BY (l.frozen_at IS NOT NULL), l.created_at, l.id
     FOR UPDATE
  LOOP
    EXIT WHEN v_over <= 0;
    v_take := LEAST(v_lot.avail, v_over);
    UPDATE public.diamond_purchase_lots SET consumed = consumed + v_take WHERE id = v_lot.id;
    v_over := v_over - v_take;
    v_cut := v_cut || jsonb_build_object('lot_id', v_lot.id, 'amount', v_take);
  END LOOP;
  RETURN v_cut;
END
$function$;

-- After a credit: a debt that was paid is no longer a debt. When purchased Diamonds paid it, the cover names their lot.
CREATE FUNCTION public.fn_ca_settle_lot_covers(p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_cut jsonb := public.fn_ca_clip_purchase_lots(p_user); c record; v_paid bigint; v_part bigint; v_lot record;
BEGIN
  FOR v_lot IN
    SELECT k.lot_id, sum(k.amount - k.returned) - COALESCE((
             SELECT sum(d.amount) FROM public.diamond_debts d
              WHERE d.purchase_id = l.purchase_id AND d.user_id = p_user AND d.settled_at IS NULL), 0) AS paid
      FROM public.diamond_lot_covers k JOIN public.diamond_purchase_lots l ON l.id = k.lot_id
     WHERE k.user_id = p_user AND k.paid_by = 'debt' AND k.returned < k.amount
     GROUP BY k.lot_id, l.purchase_id ORDER BY min(k.id)
  LOOP
    v_paid := v_lot.paid;
    FOR c IN SELECT k.id, k.amount - k.returned AS open FROM public.diamond_lot_covers k
              WHERE k.lot_id = v_lot.lot_id AND k.paid_by = 'debt' AND k.returned < k.amount ORDER BY k.id FOR UPDATE
    LOOP
      WHILE v_paid > 0 AND c.open > 0 LOOP
        v_part := LEAST(v_paid, c.open, COALESCE((v_cut -> 0 ->> 'amount')::bigint, v_paid));
        INSERT INTO public.diamond_lot_covers (user_id, lot_id, by_lot, paid_by, amount)
        VALUES (p_user, v_lot.lot_id, (v_cut -> 0 ->> 'lot_id')::uuid,
                CASE WHEN jsonb_array_length(v_cut) > 0 THEN 'lot' ELSE 'reward' END, v_part);
        IF jsonb_array_length(v_cut) > 0 THEN
          v_cut := CASE WHEN (v_cut -> 0 ->> 'amount')::bigint > v_part
                        THEN jsonb_set(v_cut, '{0,amount}', to_jsonb((v_cut -> 0 ->> 'amount')::bigint - v_part))
                        ELSE v_cut - 0 END;
        END IF;
        UPDATE public.diamond_lot_covers SET returned = returned + v_part WHERE id = c.id;
        v_paid := v_paid - v_part; c.open := c.open - v_part;
      END LOOP;
    END LOOP;
  END LOOP;
END
$function$;

-- A card refund of one purchase: what it takes back from its own lot, and who paid for the part that was out.
CREATE FUNCTION public.fn_ca_refund_lot(p_purchase uuid, p_target bigint, p_applied bigint, p_debt bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.diamond_purchase_lots%ROWTYPE; v_out bigint; v_debt bigint; v_cut record; v_part bigint;
BEGIN
  SELECT * INTO l FROM public.diamond_purchase_lots WHERE purchase_id = p_purchase FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  v_out := GREATEST(p_applied + p_debt - GREATEST(l.issued - l.consumed - l.refunded - l.arena_reserved, 0), 0);
  v_debt := LEAST(p_debt, v_out);
  v_out := v_out - v_debt;
  UPDATE public.diamond_purchase_lots SET refunded = LEAST(issued - consumed, GREATEST(refunded, p_target))
   WHERE id = l.id;
  FOR v_cut IN SELECT (x ->> 'lot_id')::uuid AS lot, (x ->> 'amount')::bigint AS amount
                 FROM jsonb_array_elements(public.fn_ca_clip_purchase_lots(l.user_id)) x
  LOOP
    v_part := LEAST(v_cut.amount, v_out);
    EXIT WHEN v_part <= 0;
    INSERT INTO public.diamond_lot_covers (user_id, lot_id, by_lot, paid_by, amount)
    VALUES (l.user_id, l.id, v_cut.lot, 'lot', v_part);
    v_out := v_out - v_part;
  END LOOP;
  INSERT INTO public.diamond_lot_covers (user_id, lot_id, paid_by, amount)
  SELECT l.user_id, l.id, x.paid_by, x.amount FROM (VALUES ('reward', v_out), ('debt', v_debt)) x(paid_by, amount)
   WHERE x.amount > 0;
END
$function$;

-- Diamonds of one purchase are back in the wallet, from an entry that was returned or from the arena.
CREATE FUNCTION public.fn_ca_lot_came_home(p_lot uuid, p_amount bigint, p_from_arena boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE c record; v_left bigint; v_part bigint; v_covered bigint;
BEGIN
  IF COALESCE(p_amount, 0) <= 0 THEN RETURN; END IF;
  SELECT LEAST(p_amount, COALESCE(sum(k.amount - k.returned), 0)) INTO v_covered
    FROM public.diamond_lot_covers k WHERE k.lot_id = p_lot AND k.returned < k.amount;
  IF NOT p_from_arena THEN
    UPDATE public.diamond_purchase_lots l
       SET consumed = GREATEST(l.consumed - p_amount, 0),
           refunded = GREATEST(l.refunded, LEAST(l.issued - GREATEST(l.consumed - p_amount, 0), l.refunded + v_covered,
             COALESCE((SELECT p.refunded_diamonds FROM public.diamond_purchases p WHERE p.id = l.purchase_id), 0)))
     WHERE l.id = p_lot;
  END IF;
  v_left := v_covered;
  FOR c IN SELECT k.id, k.by_lot, k.amount - k.returned AS open FROM public.diamond_lot_covers k
            WHERE k.lot_id = p_lot AND k.returned < k.amount
            ORDER BY (k.paid_by <> 'lot'), k.id FOR UPDATE
  LOOP
    EXIT WHEN v_left <= 0;
    v_part := LEAST(c.open, v_left);
    UPDATE public.diamond_lot_covers SET returned = returned + v_part WHERE id = c.id;
    PERFORM public.fn_ca_lot_came_home(c.by_lot, v_part) WHERE c.by_lot IS NOT NULL;
    v_left := v_left - v_part;
  END LOOP;
END
$function$;

-- ── A returned entry goes back as what it was ─────────────────────────────────
-- The debit a refund gives back. NULL when nothing proves it, and then every Diamond returns as a reward.
CREATE FUNCTION public.fn_ca_refunded_entry(p_user uuid, p_reference text)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(
    (SELECT r.original_debit_id FROM public.ca_emergency_refund_provenance r
      WHERE r.asset = 'diamonds' AND r.refund_key = p_reference AND r.user_id = p_user),
    (SELECT t.id FROM public.diamond_transactions t
      WHERE t.user_id = p_user AND t.amount < 0
        AND t.reference_id = CASE
          WHEN p_reference ~ '^pvp_(tie_)?refund_' THEN regexp_replace(p_reference, '^pvp_(tie_)?refund_', 'pvp_stake_')
          WHEN p_reference ~ '^trivia_(tourn_cancel|nightly_noshow|nightly_make_whole)_'
            THEN regexp_replace(p_reference, '^trivia_(tourn_cancel|nightly_noshow|nightly_make_whole)_', 'trivia_tourn_entry_')
          WHEN p_reference LIKE 'trivia\_entry\_refund\_%' THEN regexp_replace(p_reference, '^trivia_entry_refund_', 'trivia_entry_')
          WHEN p_reference LIKE 'adcamp-refund:%' THEN regexp_replace(p_reference, '^adcamp-refund:', 'adcamp:')
          WHEN p_reference LIKE 'vip-gift-return:%' THEN (
            SELECT 'vip-gift:' || g.sender_id::text || ':' || g.request_id FROM public.vip_gifts g
             WHERE g.id::text = regexp_replace(p_reference, '^vip-gift-return:', ''))
        END));
$function$;

CREATE FUNCTION public.fn_ca_return_entry_lots(p_user uuid, p_refund uuid, p_amount bigint, p_reference text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_entry uuid := public.fn_ca_refunded_entry(p_user, p_reference);
  v_paid bigint; v_used bigint; v_before bigint; v_returned bigint; v_counted bigint; v_due bigint; v_left bigint;
  v_use record; v_take bigint;
BEGIN
  IF v_entry IS NULL OR p_refund IS NULL OR COALESCE(p_amount, 0) <= 0
     -- The club and union Diamond Costs refund puts its own purchased Diamonds back.
     OR p_reference LIKE 'ca-commerce-refund:%' THEN
    RETURN 0;
  END IF;
  SELECT -t.amount INTO v_paid FROM public.diamond_transactions t
   WHERE t.id = v_entry AND t.user_id = p_user AND t.amount < 0;
  SELECT COALESCE(sum(u.amount), 0) INTO v_used FROM public.diamond_purchase_lot_uses u
   WHERE u.debit_id = v_entry AND u.user_id = p_user;
  IF COALESCE(v_paid, 0) <= 0 OR v_used <= 0 THEN RETURN 0; END IF;
  SELECT COALESCE(sum(r.amount), 0), COALESCE(sum(r.purchased), 0) INTO v_before, v_returned
    FROM public.diamond_entry_returns r WHERE r.entry_id = v_entry;
  v_counted := LEAST(p_amount, GREATEST(v_paid - v_before, 0));
  IF v_counted <= 0 THEN RETURN 0; END IF;
  -- A part refund returns purchased Diamonds in the share the entry was paid with. The last one returns the rest.
  v_due := LEAST(v_counted, GREATEST(div((v_before + v_counted)::numeric * v_used, v_paid)::bigint - v_returned, 0));
  INSERT INTO public.diamond_entry_returns (refund_id, entry_id, user_id, amount, purchased)
  VALUES (p_refund, v_entry, p_user, v_counted, v_due);
  v_left := v_due;
  FOR v_use IN
    SELECT u.lot_id, u.amount - u.returned AS owed
      FROM public.diamond_purchase_lot_uses u
      JOIN public.diamond_purchase_lots l ON l.id = u.lot_id
     WHERE u.debit_id = v_entry AND u.user_id = p_user AND u.amount > u.returned
     ORDER BY l.created_at DESC, l.id DESC
     FOR UPDATE OF u, l
  LOOP
    EXIT WHEN v_left <= 0;
    v_take := LEAST(v_use.owed, v_left);
    UPDATE public.diamond_purchase_lot_uses SET returned = returned + v_take
     WHERE debit_id = v_entry AND lot_id = v_use.lot_id;
    PERFORM public.fn_ca_lot_came_home(v_use.lot_id, v_take);
    v_left := v_left - v_take;
  END LOOP;
  RETURN v_due;
END
$function$;

-- ── The split of a chip prize ─────────────────────────────────────────────────
CREATE FUNCTION public.fn_diamond_restricted_chips(p_chips numeric, p_purchased bigint, p_reward bigint)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  -- The reward share of the prize, rounded up to the cent. Without proof of a purchase it is the whole prize.
  SELECT round(CASE WHEN COALESCE(p_purchased, 0) <= 0 OR COALESCE(p_reward, 0) < 0 THEN p_chips
              ELSE LEAST(p_chips, div(ceil(p_chips * 100) * COALESCE(p_reward, 0) + p_purchased + COALESCE(p_reward, 0) - 1,
                                      p_purchased + COALESCE(p_reward, 0)) / 100) END, 2);
$function$;

-- Which spin a chip prize came from, and what paid for that spin. The saved spin is the truth; the payment's
-- own receipt speaks only for a spin whose row is written later in the same transaction.
CREATE FUNCTION public.fn_diamond_prize_entry(p_user uuid, p_key text, p_meta jsonb,
  OUT spin_id uuid, OUT award_id uuid, OUT purchased bigint, OUT reward bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s public.wheel_spins%ROWTYPE; v_round uuid := NULLIF(p_meta ->> 'round_id', '')::uuid;
BEGIN
  purchased := 0; reward := 0;
  award_id := COALESCE(NULLIF(p_meta ->> 'award_id', '')::uuid,
    CASE WHEN split_part(p_key, ':', 1) = 'plinko-drop' THEN split_part(p_key, ':', 2)::uuid END,
    CASE WHEN v_round IS NOT NULL THEN (
      SELECT a.id FROM public.wheel_bonus_awards a
       WHERE a.commit_id = COALESCE((SELECT r.commit_id FROM public.crash_rounds r WHERE r.id = v_round),
                                    (SELECT c.commit_id FROM public.diamond_choice_rounds c WHERE c.id = v_round))) END,
    (SELECT e.wheel_award_id FROM public.diamond_bonus_entries e WHERE e.id = NULLIF(p_meta ->> 'bonus_id', '')::uuid));
  spin_id := COALESCE((SELECT a.spin_id FROM public.wheel_bonus_awards a WHERE a.id = award_id),
                      NULLIF(p_meta ->> 'spin_id', '')::uuid);
  IF spin_id IS NULL THEN RETURN; END IF;
  SELECT * INTO s FROM public.wheel_spins w WHERE w.id = spin_id;
  IF FOUND THEN
    IF s.user_id = p_user AND NOT COALESCE(s.is_welcome, false) AND s.bonus_ticket_id IS NULL THEN
      purchased := COALESCE(s.purchased_diamonds_used, 0); reward := COALESCE(s.free_diamonds_used, 0);
      -- A spin won before this ruling was told its prizes are regular chips. What it still pays keeps that promise.
      -- A spin won since is marked so only when purchased Diamonds paid all of it.
      IF s.payout_unrestricted THEN purchased := GREATEST(purchased + reward, 1); reward := 0; END IF;
    ELSE
      reward := COALESCE(NULLIF(s.free_diamonds_used, 0), 100);
    END IF;
  ELSIF award_id IS NULL AND NOT COALESCE((p_meta ->> 'welcome')::boolean, false)
        AND NULLIF(p_meta ->> 'bonus_ticket_id', '') IS NULL THEN
    purchased := COALESCE((p_meta ->> 'purchased_diamonds_used')::bigint, 0);
    reward := COALESCE((p_meta ->> 'free_diamonds_used')::bigint, 0);
  ELSE
    reward := COALESCE((p_meta ->> 'free_diamonds_used')::bigint, 0);
  END IF;
END
$function$;

-- Writes the split of one payment. A game pays in parts, so its parts are rounded as one prize, never one by one.
CREATE FUNCTION public.fn_diamond_split_prize(p_category text, p_club uuid, p_user uuid, p_amount numeric, p_key text, p_meta jsonb)
 RETURNS public.diamond_chip_prize_splits
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE e record; v_prize numeric := 0; v_restricted numeric := 0; v_part numeric; r public.diamond_chip_prize_splits;
BEGIN
  SELECT * INTO e FROM public.fn_diamond_prize_entry(p_user, p_key, p_meta);
  IF e.award_id IS NOT NULL THEN
    SELECT COALESCE(sum(x.prize), 0), COALESCE(sum(x.restricted), 0) INTO v_prize, v_restricted
      FROM public.diamond_chip_prize_splits x WHERE x.award_id = e.award_id;
  END IF;
  v_part := round(LEAST(p_amount, GREATEST(public.fn_diamond_restricted_chips(v_prize + p_amount, e.purchased, e.reward) - v_restricted, 0)), 2);
  INSERT INTO public.diamond_chip_prize_splits
    (prize_key, spin_id, award_id, club_id, player_id, category, prize, regular, restricted, purchased_used, reward_used)
  VALUES (p_key, e.spin_id, e.award_id, p_club, p_user, p_category, round(p_amount, 2), round(p_amount, 2) - v_part, v_part, e.purchased, e.reward)
  RETURNING * INTO r;
  RETURN r;
END
$function$;

-- What a player is shown for a game: what paid for its spin, and how the chips paid so far are split.
CREATE FUNCTION public.fn_diamond_award_split(p_award uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('purchased_used', e.purchased, 'reward_used', e.reward, 'prize', COALESCE(x.prize, 0) + o.chips,
           'regular', COALESCE(x.regular, 0) + CASE WHEN o.regular THEN o.chips ELSE 0 END,
           'restricted', COALESCE(x.restricted, 0) + CASE WHEN o.regular THEN 0 ELSE o.chips END)
    FROM public.wheel_bonus_awards a
    CROSS JOIN LATERAL public.fn_diamond_prize_entry(a.user_id, '', jsonb_build_object('award_id', a.id)) e
    CROSS JOIN LATERAL (SELECT sum(s.prize) AS prize, sum(s.regular) AS regular, sum(s.restricted) AS restricted
                          FROM public.diamond_chip_prize_splits s WHERE s.award_id = a.id) x
    -- Plinko drops paid before the split was written were all one kind, the kind their spin was told.
    CROSS JOIN LATERAL (SELECT GREATEST(COALESCE((SELECT p.released_chips FROM public.wheel_plinko_sessions p
                                                   WHERE p.award_id = a.id), 0) - COALESCE(x.prize, 0), 0) AS chips,
                               COALESCE((SELECT w.payout_unrestricted FROM public.wheel_spins w WHERE w.id = a.spin_id), false) AS regular) o
   WHERE a.id = p_award AND COALESCE(x.prize, 0) + o.chips > 0;
$function$;

-- ── Promo chips for the restricted part, whichever bank paid it ───────────────
CREATE FUNCTION public.fn_ca_promo_add_daily_prize_part(p_ledger uuid, p_amount numeric, p_from_type text, p_from_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  l public.chip_ledger%ROWTYPE;
  v_prefix text;
  v_id uuid;
BEGIN
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE id = p_ledger;
  SELECT d.grant_id INTO v_id FROM public.ca_promo_daily_prizes d WHERE d.ledger_id = p_ledger;
  IF FOUND THEN RETURN v_id; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > l.amount THEN
    RAISE EXCEPTION 'a daily prize is a part of its own ledger row' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from <= clock_timestamp()) THEN RETURN NULL; END IF;
  -- Takes the member's row, so two prizes at once join the same promo.
  PERFORM public.fn_ca_promo_play_through_settle(l.club_id, l.to_entity_id);
  v_prefix := 'daily_prizes:' || l.club_id || ':' || l.to_entity_id || ':' || p_from_id || ':'
              || (clock_timestamp() AT TIME ZONE 'America/Chicago')::date || ':';
  SELECT g.id INTO v_id FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = l.club_id AND g.user_id = l.to_entity_id AND g.closed_at IS NULL
     AND g.source_ref LIKE v_prefix || '%'
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = g.id)
   ORDER BY g.granted_at, g.id LIMIT 1 FOR UPDATE;
  IF v_id IS NULL THEN
    v_id := public.fn_ca_promo_play_through_record_grant(l.club_id, l.to_entity_id, p_amount, 'other_promo',
      v_prefix || l.id, NULL, p_from_type, p_from_id, NULL);
  ELSE
    WITH added AS (
      INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
      VALUES (v_id, 'player_wallet', l.to_entity_id, p_amount)
      ON CONFLICT (grant_id, kind, entity_id) DO UPDATE SET amount = public.ca_promo_principal_custody.amount + EXCLUDED.amount
      RETURNING grant_id
    )
    UPDATE public.ca_promo_play_through_grants SET amount = amount + p_amount, remaining = remaining + p_amount
     WHERE id IN (SELECT grant_id FROM added);
  END IF;
  INSERT INTO public.ca_promo_daily_prizes (ledger_id, grant_id, amount) VALUES (l.id, v_id, p_amount);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_add_daily_prize(p_ledger uuid)
 RETURNS uuid
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.fn_ca_promo_add_daily_prize_part(l.id, l.amount, l.from_type, l.from_entity_id)
    FROM public.chip_ledger l WHERE l.id = p_ledger;
$function$;

CREATE FUNCTION public.fn_ca_promo_grant_prize_leg(p_ledger_key text, p_restricted numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE; v_type text; v_from uuid;
BEGIN
  IF COALESCE(p_restricted, 0) <= 0 THEN RETURN NULL; END IF;
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE idempotency_key = p_ledger_key;
  IF l.to_type <> 'player_wallet' OR COALESCE(l.status, 'posted') <> 'posted' OR p_restricted > l.amount
     OR NOT public.fn_diamond_spin_ledger_category(l.category) THEN
    RAISE EXCEPTION 'the restricted part of a prize is a part of its own ledger row' USING ERRCODE = '22023';
  END IF;
  -- Promo chips go back to a promo wallet when they are returned. A bank's part goes back to its own club's or
  -- union's promo wallet, as bank-paid rakeback does.
  IF l.from_type = 'promo_wallet' THEN v_type := 'promo_wallet'; v_from := l.from_entity_id;
  ELSIF l.from_type IN ('union_wallet', 'union_bank') THEN v_type := 'union_wallet'; v_from := l.from_entity_id;
  ELSE v_type := 'promo_wallet'; v_from := l.club_id; END IF;
  IF p_restricted < 1 THEN
    RETURN public.fn_ca_promo_add_daily_prize_part(l.id, p_restricted, v_type, v_from);
  END IF;
  RETURN public.fn_ca_promo_play_through_record_grant(l.club_id, l.to_entity_id, p_restricted,
    CASE WHEN l.category = 'wheel_prize' THEN 'wheel_prize' ELSE 'other_promo' END,
    'chip_ledger:' || l.id::text, l.id, v_type, v_from, NULL);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_op text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id',
                        NULLIF(current_setting('app.ledger_correlation', true), ''));
  v_split text := NULLIF(current_setting('app.diamond_prize_split', true), '');
BEGIN
  IF NEW.club_id <> 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid AND v_op IS NOT NULL AND NEW.to_entity_id IS NOT NULL
     AND v_op = md5('bankroll-challenge-bonus:' || NEW.to_entity_id::text)::uuid::text THEN
    RETURN NULL;
  END IF;
  -- fn_diamond_game_pay_chips records the restricted part of its own prize, leg by leg (ruling 27).
  -- A game prize from anywhere else is restricted in full.
  IF NEW.category IN ('wheel_prize', 'plinko_prize', 'crash_prize', 'mines_prize', 'crossing_prize')
     AND NEW.idempotency_key IS NOT NULL AND NEW.idempotency_key = v_split THEN
    RETURN NULL;
  END IF;
  IF NEW.amount < 1 AND NEW.category IN ('wheel_prize', 'plinko_prize', 'crash_prize', 'mines_prize', 'crossing_prize') THEN
    PERFORM public.fn_ca_promo_add_daily_prize(NEW.id);
    RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_play_through_record_grant(
    NEW.club_id,
    NEW.to_entity_id,
    NEW.amount,
    CASE
      WHEN NEW.category = 'wheel_prize' THEN 'wheel_prize'
      WHEN NEW.category LIKE '%\_prize' THEN 'other_promo'
      WHEN NEW.from_type = 'union_wallet' THEN 'union_promo'
      WHEN NEW.category = 'promo_send'
           AND COALESCE(NEW.metadata ->> 'actor_role', '') IN ('super_agent', 'agent', 'sub_agent')
        THEN 'agent_promo'
      ELSE 'club_promo'
    END,
    'chip_ledger:' || NEW.id::text,
    NEW.id,
    NEW.from_type,
    NEW.from_entity_id,
    NULL);
  RETURN NULL;
END;
$function$;

-- ── Edits to the bodies production runs ───────────────────────────────────────
CREATE FUNCTION pg_temp.edit(p_fn regprocedure, VARIADIC p_pairs text[]) RETURNS void LANGUAGE plpgsql AS $edit$
DECLARE d text := pg_get_functiondef(p_fn); i integer;
BEGIN
  FOR i IN 1..array_length(p_pairs, 1) BY 2 LOOP
    IF (length(d) - length(replace(d, p_pairs[i], ''))) / length(p_pairs[i]) <> 1 THEN
      RAISE EXCEPTION '% does not hold this text exactly once: %', p_fn, left(p_pairs[i], 120);
    END IF;
    d := replace(d, p_pairs[i], p_pairs[i + 1]);
  END LOOP;
  EXECUTE d;
END $edit$;

SELECT pg_temp.edit('public.deduct_diamonds(uuid,bigint,text,text,text,jsonb,text,integer)'::regprocedure,
$o$    v_meta_out jsonb;
BEGIN$o$, $n$    v_meta_out jsonb;
    v_reward_only boolean := COALESCE((p_metadata->>'reward_only')::boolean, false);
    v_taken jsonb := '[]'::jsonb;
    v_debit_id uuid;
BEGIN$n$,
$o$    IF p_cooldown_seconds > 0 THEN$o$, $n$    -- Ruling 27: an Earn Diamonds conversion spends reward Diamonds only, and takes nothing when they do not cover it.
    IF v_reward_only AND v_current - public.fn_ca_purchased_diamonds(p_user_id, true) < p_wide_amount THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'insufficient_reward_diamonds',
            'balance', v_current,
            'reward_diamonds', GREATEST(v_current - public.fn_ca_purchased_diamonds(p_user_id, true), 0)
        );
    END IF;

    IF p_cooldown_seconds > 0 THEN$n$,
$o$    IF NOT COALESCE((pg_trigger_depth()>0$o$, $n$    IF NOT v_reward_only AND NOT COALESCE((pg_trigger_depth()>0$n$,
$o$      v_purchased_consumed := COALESCE(public.fn_ca_consume_purchase_lots(p_user_id, p_wide_amount), 0);$o$,
$n$      v_taken := public.fn_ca_take_purchase_lots(p_user_id, p_wide_amount);
      SELECT COALESCE(sum((t->>'amount')::bigint), 0) INTO v_purchased_consumed FROM jsonb_array_elements(v_taken) t
       WHERE NOT COALESCE((t->>'disputed')::boolean, false);$n$,
$o$v_meta_out, p_reference_id, now(), v_counterparty, v_issuance_class);$o$,
$n$v_meta_out, p_reference_id, now(), v_counterparty, v_issuance_class)
    RETURNING id INTO v_debit_id;
    PERFORM public.fn_ca_record_lot_uses(v_debit_id, p_user_id, v_taken);$n$);

SELECT pg_temp.edit('public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)'::regprocedure,
$o$  v_settle_ref text;
BEGIN$o$, $n$  v_settle_ref text;
  v_returned bigint := 0;
BEGIN$n$,
$o$  UPDATE public.profiles
     SET diamonds = v_new_balance - v_settled, diamond_balance = v_new_balance - v_settled, updated_at = now()
   WHERE id = p_user_id;$o$, $n$  -- Ruling 27: a credit never lands on a wallet whose lots count more Diamonds than it holds. The arena takes its
  -- hold off a lot before it credits the wallet, so for an arena credit that is asked after the credit, below.
  IF v_actual_amount > 0 AND v_issuance_class <> 'arena' THEN
    PERFORM public.fn_ca_clip_purchase_lots(p_user_id);
  END IF;

  UPDATE public.profiles
     SET diamonds = v_new_balance - v_settled, diamond_balance = v_new_balance - v_settled, updated_at = now()
   WHERE id = p_user_id;$n$,
$o$    PERFORM public.fn_ca_consume_purchase_lots(p_user_id, -v_actual_amount);
  END IF;$o$, $n$    PERFORM public.fn_ca_record_lot_uses(v_txn_id, p_user_id,
              public.fn_ca_take_purchase_lots(p_user_id, -v_actual_amount));
  ELSIF v_actual_amount > 0 AND v_issuance_class = 'refund' THEN
    -- Ruling 27: a returned entry goes back as what it was.
    v_returned := public.fn_ca_return_entry_lots(p_user_id, v_txn_id, v_actual_amount, p_reference_id);
  END IF;
  IF v_actual_amount > 0 AND v_type_key <> 'purchase' THEN
    PERFORM public.fn_ca_settle_lot_covers(p_user_id);
  END IF;$n$,
$o$                            'debt_settled', v_settled);$o$, $n$                            'debt_settled', v_settled, 'purchased_returned', v_returned);$n$);

SELECT pg_temp.edit('public.settle_diamond_card_purchase_atomic(uuid,text,text)'::regprocedure,
$o$    ON CONFLICT (purchase_id) DO NOTHING;
$o$, $n$    ON CONFLICT (purchase_id) DO NOTHING;
    -- Diamonds that paid an older debt are not in the wallet, so they are not in a lot either.
    PERFORM public.fn_ca_settle_lot_covers(v_purchase.user_id);
$n$);

SELECT pg_temp.edit('public.fn_diamond_purchase_refund(uuid,integer,integer)'::regprocedure,
$o$      UPDATE public.diamond_purchase_lots
         SET refunded = LEAST(issued - consumed, GREATEST(refunded, v_target))
       WHERE purchase_id = v_purchase.id;$o$, $n$      PERFORM public.fn_ca_refund_lot(v_purchase.id, v_target, v_applied, v_shortfall);$n$);

SELECT pg_temp.edit('public.fn_poker_diamond_release(uuid,uuid)'::regprocedure,
$o$       SET arena_reserved = arena_reserved - v_lot.amount
     WHERE id = v_lot.id;$o$, $n$       SET arena_reserved = arena_reserved - v_lot.amount
     WHERE id = v_lot.id;
    -- Ruling 27: each purchase counts its own again, or whoever paid its card refund does. The wallet receives them
    -- below, and only then is anything measured against it.
    PERFORM public.fn_ca_lot_came_home(v_lot.id, v_lot.amount, true);$n$,
$o$  IF COALESCE((v_credit->>'debt_settled')::bigint, 0) > 0 THEN$o$, $n$  PERFORM public.fn_ca_settle_lot_covers(v_owner);

  IF COALESCE((v_credit->>'debt_settled')::bigint, 0) > 0 THEN$n$);

SELECT pg_temp.edit('public.fn_ca_commerce_refund(uuid,integer,integer,text,text)'::regprocedure,
$o$    UPDATE public.diamond_purchase_lots SET consumed = consumed - v_take WHERE id = v_lot.lot_id;$o$,
$n$    PERFORM public.fn_ca_lot_came_home(v_lot.lot_id, v_take);$n$,
$o$    v_left := v_left - v_take;
  END LOOP;$o$, $n$    v_left := v_left - v_take;
  END LOOP;
  -- Ruling 27: Diamonds of a purchase in dispute were not counted as purchased when they paid. They go home too.
  FOR v_lot IN SELECT u.lot_id, u.amount - u.returned AS delta FROM public.diamond_purchase_lot_uses u
    WHERE u.debit_id = v_p.diamond_tx_id AND u.disputed AND u.amount > u.returned ORDER BY u.lot_id FOR UPDATE LOOP
    EXIT WHEN v_left <= 0;
    v_take := LEAST(v_left, v_lot.delta);
    UPDATE public.diamond_purchase_lot_uses SET returned = returned + v_take
     WHERE debit_id = v_p.diamond_tx_id AND lot_id = v_lot.lot_id;
    PERFORM public.fn_ca_lot_came_home(v_lot.lot_id, v_take);
    v_left := v_left - v_take;
  END LOOP;
  PERFORM public.fn_ca_settle_lot_covers(v_p.payer_id);$n$);

SELECT pg_temp.edit('public.fn_micro_task_convert_diamonds(uuid,text,uuid)'::regprocedure,
$o$'rate', v_rate, 'request_id', p_request_id),$o$, $n$'rate', v_rate, 'request_id', p_request_id,
                                         'reward_only', true),$n$,
$o$        RAISE EXCEPTION '%', COALESCE(v_debit ->> 'error', 'That Diamond Deduction Did Not Go Through')$o$,
$n$        RAISE EXCEPTION '%', CASE WHEN v_debit ->> 'error' = 'insufficient_reward_diamonds'
            THEN format('This Conversion Uses Reward Diamonds Only. You Have %s And It Needs %s. Your Purchased Diamonds Were Not Touched.',
                        v_debit ->> 'reward_diamonds', v_diamonds)
            ELSE COALESCE(v_debit ->> 'error', 'That Diamond Deduction Did Not Go Through') END$n$);

SELECT pg_temp.edit('public.fn_diamond_game_take_bet(uuid,bigint,boolean,text,text,text,jsonb,uuid,text)'::regprocedure,
$o$v_credit jsonb; v_remaining integer; v_take integer; v_lot record;$o$, $n$v_credit jsonb;$n$,
$o$    v_remaining := p_bet;
    FOR v_lot IN SELECT * FROM public.diamond_purchase_lots l
                  WHERE l.user_id = p_user AND l.frozen_at IS NULL
                    AND (l.issued - l.consumed - l.refunded) > 0
                  ORDER BY l.created_at, l.id FOR UPDATE LOOP
      EXIT WHEN v_remaining <= 0;
      v_take := LEAST(v_remaining, v_lot.issued - v_lot.consumed - v_lot.refunded);
      UPDATE public.diamond_purchase_lots SET consumed = consumed + v_take WHERE id = v_lot.id;
      v_remaining := v_remaining - v_take;
    END LOOP;
    IF v_remaining > 0 THEN
      RAISE EXCEPTION 'diamond games: purchased lots could not cover the bet (% short) after the availability check passed', v_remaining;
    END IF;$o$, $n$    -- deduct_diamonds already took the purchased Diamonds. They are never taken a second time here.
    IF COALESCE((v_deduct->>'purchased_consumed')::bigint, 0) < p_bet THEN
      RAISE EXCEPTION 'diamond games: purchased lots could not cover the bet (% short) after the availability check passed',
        p_bet - COALESCE((v_deduct->>'purchased_consumed')::bigint, 0);
    END IF;$n$);

SELECT pg_temp.edit('public.fn_ca_my_diamond_spin_funding_preview(bigint)'::regprocedure,
$o$  SELECT COALESCE(sum(GREATEST(l.issued - l.consumed - l.refunded - l.arena_reserved, 0)), 0)::bigint
    INTO v_purchased
    FROM public.diamond_purchase_lots l
   WHERE l.user_id = v_uid
     AND l.frozen_at IS NULL
     AND (l.issued - l.consumed - l.refunded - l.arena_reserved) > 0;
  v_purchased := LEAST(COALESCE(v_purchased, 0), v_total);$o$, $n$  v_purchased := public.fn_ca_purchased_diamonds(v_uid);$n$,
$o$    'purchased_diamonds', v_purchased,$o$,
$n$    'purchased_available', v_purchased,
    -- A BRIDGE FOR PAGES THAT WERE OPEN AT THE CHANGE, AND IT ENDS BY ITSELF. Such a page prints "Spin N Or Less For
    -- Regular Unrestricted Chips" on a mixed spin, with N twice this figure less one. Half the true figure makes that
    -- sentence true. Newer pages read purchased_available. From the date below this is the true figure again. The
    -- follow-up "remove the old page figure from fn_ca_my_diamond_spin_funding_preview" then takes the words out.
    'purchased_diamonds', CASE WHEN v_purchased_used > 0 AND v_free_used > 0 AND now() < '2027-01-15 00:00:00+00'::timestamptz THEN div(v_purchased + 1, 2)::bigint ELSE v_purchased END,$n$,
$o$    'payout_unrestricted', (v_entry > 0 AND v_purchased_used > v_free_used)$o$,
$n$    -- True only when every chip is regular. An older page reads this one word, and it must never promise more.
    'payout_unrestricted', (v_entry > 0 AND v_free_used = 0),
    'splits_by_share', true$n$);

SELECT pg_temp.edit('public.fn_wheel_spin_v7_core(uuid,uuid,text,bigint,text,uuid)'::regprocedure,
$o$    v_payout_unrestricted := (v_purchased_used > v_free_used);$o$,
$n$    -- Ruling 27: chips follow the Diamonds that paid. This word is true only when every chip is regular.
    v_payout_unrestricted := (v_free_used = 0);$n$,
$o$  IF held IS NOT NULL THEN v_result:=$o$, $n$  IF v_prize_chips>0 THEN v_result:=v_result||jsonb_build_object('prize_split',jsonb_build_object('purchased_used',v_purchased_used,'reward_used',v_free_used,
   'prize',round(v_prize_chips,2),'regular',round(v_prize_chips,2)-public.fn_diamond_restricted_chips(v_prize_chips,v_purchased_used,v_free_used),
   'restricted',public.fn_diamond_restricted_chips(v_prize_chips,v_purchased_used,v_free_used))); END IF;
  IF held IS NOT NULL THEN v_result:=$n$);

SELECT pg_temp.edit('public.fn_wheel_award_receipt(uuid)'::regprocedure,
$o$ || COALESCE((SELECT public.fn_wheel_bonus_guarantee(a)$o$, $n$ || COALESCE((SELECT jsonb_build_object('prize_split',public.fn_diamond_award_split(a.id)) FROM public.wheel_bonus_awards a WHERE a.commit_id=p_commit),'{}'::jsonb)
 || COALESCE((SELECT public.fn_wheel_bonus_guarantee(a)$n$);

SELECT pg_temp.edit('public.fn_wheel_bonus_public_award(public.wheel_bonus_awards,boolean)'::regprocedure,
$o$'won_order',public.fn_wheel_prize_order(a.spin_id))$o$, $n$'won_order',public.fn_wheel_prize_order(a.spin_id),'prize_split',public.fn_diamond_award_split(a.id))$n$);

DO $pay$
DECLARE d text := pg_get_functiondef('public.fn_diamond_game_pay_chips(text,uuid,text,uuid,uuid,numeric,text,text,jsonb)'::regprocedure);
  a integer; b integer;
BEGIN
  -- The majority rule of December 30 leaves with its whole block.
  a := position('  -- Resolve purchased-majority unrestricted payout flag' in d);
  b := position('  SELECT c.o_promo, c.o_bank, c.o_cover INTO v_lock FROM public.fn_diamond_game_cover_lock(p_host, p_kind) c;' in d);
  IF a = 0 OR b <= a THEN RAISE EXCEPTION 'fn_diamond_game_pay_chips does not hold the majority rule'; END IF;
  EXECUTE left(d, a - 1) || substr(d, b);
END $pay$;
SELECT pg_temp.edit('public.fn_diamond_game_pay_chips(text,uuid,text,uuid,uuid,numeric,text,text,jsonb)'::regprocedure,
$o$  v_unrestricted boolean := false;
BEGIN$o$, $n$  split public.diamond_chip_prize_splits; restricted_left numeric;
BEGIN$n$,
$o$  PERFORM set_config('app.diamond_prize_unrestricted', CASE WHEN v_unrestricted THEN 'true' ELSE 'false' END, true);$o$,
$n$  -- Ruling 27: the prize splits by the Diamonds that paid for the spin. The split is written once for the whole
  -- prize, and each leg records its own restricted part as promo chips, the promo wallet's leg first.
  split := public.fn_diamond_split_prize(p_category, p_club, p_user, p_amount, p_key, p_meta);
  restricted_left := split.restricted;
  PERFORM set_config('app.diamond_prize_split', p_key, true);$n$,
$o$      RAISE EXCEPTION 'diamond games: the promo wallet moved but no leg was journaled for %', p_key;
    END IF;$o$, $n$      RAISE EXCEPTION 'diamond games: the promo wallet moved but no leg was journaled for %', p_key;
    END IF;
    PERFORM public.fn_ca_promo_grant_prize_leg(p_key, LEAST(restricted_left, from_promo));
    restricted_left := restricted_left - LEAST(restricted_left, from_promo);$n$,
$o$      RAISE EXCEPTION 'diamond games: the host bank moved but no leg was journaled for %', p_key || ':bank';
    END IF;$o$, $n$      RAISE EXCEPTION 'diamond games: the host bank moved but no leg was journaled for %', p_key || ':bank';
    END IF;
    PERFORM public.fn_ca_promo_grant_prize_leg(p_key || ':bank', LEAST(restricted_left, from_bank));
    restricted_left := restricted_left - LEAST(restricted_left, from_bank);$n$,
$o$      IF copied<>leg.amount THEN RAISE EXCEPTION 'Midway funding leg amount differs from prize'; END IF;$o$,
$n$      IF copied<>leg.amount THEN RAISE EXCEPTION 'Midway funding leg amount differs from prize'; END IF;
      PERFORM public.fn_ca_promo_grant_prize_leg(p_key||leg.suffix, LEAST(restricted_left, leg.amount));
      restricted_left := restricted_left - LEAST(restricted_left, leg.amount);$n$,
$o$  PERFORM set_config('app.diamond_prize_unrestricted', '', true);$o$,
$n$  IF restricted_left <> 0 THEN RAISE EXCEPTION 'diamond games: % restricted chips of % were not recorded', restricted_left, p_key; END IF;
  PERFORM set_config('app.diamond_prize_split', '', true);$n$,
$o$            'payout_unrestricted', v_unrestricted$o$, $n$            'payout_unrestricted', split.restricted = 0,
            'regular_chips', split.regular,
            'restricted_chips', split.restricted,
            'purchased_diamonds_used', split.purchased_used,
            'free_diamonds_used', split.reward_used$n$);

-- ── The readers ───────────────────────────────────────────────────────────────
-- NULL when the row is no split prize. Otherwise how many chips its promo record differs from what is owed,
-- told once for each prize, on its first ledger row. A short record and a record on a purchased share both show,
-- and a game prize paid since the split began that has none differs by all of it.
CREATE FUNCTION public.fn_ca_prize_split_gap(p_ledger uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH own AS (
    SELECT l.idempotency_key AS ledger_key, regexp_replace(l.idempotency_key, ':(bank|union|platform)$', '') AS prize_key
      FROM public.chip_ledger l
     WHERE l.id = p_ledger AND public.fn_diamond_spin_ledger_category(l.category)
  ), prize AS (
    SELECT s.*, own.ledger_key,
           array(SELECT s.prize_key || x FROM unnest(ARRAY['', ':bank', ':union', ':platform']) x) AS keys
      FROM own JOIN public.diamond_chip_prize_splits s ON s.prize_key = own.prize_key
  ), legs AS (
    SELECT min(l.idempotency_key COLLATE "C") AS first_key,
           COALESCE(sum(l.amount), 0) AS paid,
           COALESCE(sum((SELECT g.amount FROM public.ca_promo_play_through_grants g
                          WHERE g.source_ref = 'chip_ledger:' || l.id::text)), 0)
             + COALESCE(sum((SELECT d.amount FROM public.ca_promo_daily_prizes d WHERE d.ledger_id = l.id)), 0) AS recorded
      FROM prize JOIN public.chip_ledger l ON l.idempotency_key = ANY (prize.keys)
  ), whole AS (
    SELECT sum(s.prize) AS prize, sum(s.restricted) AS restricted
      FROM prize p JOIN public.diamond_chip_prize_splits s
        ON s.prize_key = p.prize_key OR (p.award_id IS NOT NULL AND s.award_id = p.award_id)
  )
  SELECT COALESCE((SELECT CASE
    WHEN p.ledger_key <> legs.first_key THEN 0
    WHEN legs.paid <> p.prize THEN legs.paid - p.prize
    WHEN whole.restricted <> public.fn_diamond_restricted_chips(whole.prize, p.purchased_used, p.reward_used)
      THEN whole.restricted - public.fn_diamond_restricted_chips(whole.prize, p.purchased_used, p.reward_used)
    ELSE legs.recorded - p.restricted END
    FROM prize p, legs, whole),
    (SELECT -l.amount FROM public.chip_ledger l JOIN own ON own.ledger_key IS NOT DISTINCT FROM l.idempotency_key
      JOIN public.diamond_chip_prize_split_start b ON l.created_at >= b.started_at
      WHERE l.id = p_ledger AND NOT EXISTS (SELECT 1 FROM prize)));
$function$;

SELECT pg_temp.edit('public.fn_ca_promo_untracked_leak_check(timestamptz)'::regprocedure,
$o$               THEN 'direct_promo_wallet'
$o$, $n$               THEN 'direct_promo_wallet'
             WHEN public.fn_diamond_spin_ledger_category(l.category)
                  AND public.fn_ca_prize_split_gap(l.id) IS NOT NULL
               THEN 'diamond_prize_split'
$n$,
$o$     WHERE c.leak_source IS NOT NULL
       AND NOT EXISTS ($o$, $n$     WHERE c.leak_source IS NOT NULL
       -- Ruling 27: a split prize is right only when its promo record is exactly its restricted part.
       AND CASE WHEN public.fn_diamond_spin_ledger_category(c.category)
                     AND public.fn_ca_prize_split_gap(c.ledger_id) IS NOT NULL
                THEN public.fn_ca_prize_split_gap(c.ledger_id) <> 0
                ELSE NOT EXISTS ($n$,
$o$         ) >= c.amount
       )
$o$, $n$         ) >= c.amount
       ) END
$n$);

SELECT pg_temp.edit('public.fn_ca_promo_plinko_grants(uuid)'::regprocedure,
$o$ -- A game has at most one hundred balls; every step is a unique-index lookup.
 SELECT g.* FROM generate_series(1,100) n
  JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text$o$,
$n$ -- A game has at most one hundred balls, each paid by at most four banks; every step is a unique-index lookup.
 SELECT g.* FROM generate_series(1,100) n CROSS JOIN unnest(ARRAY['',':bank',':union',':platform']) b
  JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text||b$n$);

SELECT pg_temp.edit('public.fn_ca_promo_plinko_notice(uuid,text)'::regprocedure,
$o$  SELECT COALESCE(sum(l.amount),0),COALESCE(sum(l.amount),0)*(SELECT multiplier FROM public.ca_promo_play_through_settings WHERE id)
   INTO amount,fees FROM generate_series(1,100) n
   JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text;$o$,
$n$  -- Ruling 27: only the restricted part of the game is promo chips. Its regular part needs no notice.
  SELECT COALESCE(sum(x.restricted),0),COALESCE(sum(x.restricted),0)*(SELECT multiplier FROM public.ca_promo_play_through_settings WHERE id)
   INTO amount,fees FROM (
    SELECT p.restricted FROM public.diamond_chip_prize_splits p WHERE p.award_id=p_award
    -- A drop paid before the split was written was promo whole, unless its spin was promised regular chips.
    UNION ALL SELECT l.amount FROM generate_series(1,100) n
      JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text
     WHERE NOT EXISTS(SELECT 1 FROM public.diamond_chip_prize_splits p WHERE p.prize_key=l.idempotency_key)
       AND NOT EXISTS(SELECT 1 FROM public.wheel_bonus_awards a JOIN public.wheel_spins w ON w.id=a.spin_id
                       WHERE a.id=p_award AND w.payout_unrestricted)) x;$n$,
$o$   UNION SELECT d.grant_id FROM generate_series(1,100) n
    JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text$o$,
$n$   UNION SELECT d.grant_id FROM generate_series(1,100) n CROSS JOIN unnest(ARRAY['',':bank',':union',':platform']) b
    JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text||b$n$);

SELECT pg_temp.edit('public.fn_ca_diamond_lot_refund_unrestricted_guard()'::regprocedure,
$o$  SELECT
    count(*)::integer,
    COALESCE(sum(
      CASE
        WHEN ws.outcome_kind = 'chips' THEN COALESCE(ws.outcome_amount, 0)
        ELSE 0
      END
    ), 0)
  INTO v_spin_count, v_chips_won
  FROM public.wheel_spins ws
  WHERE ws.user_id = NEW.user_id
    AND ws.created_at >= clock_timestamp() - interval '30 days'
    AND ws.payout_unrestricted = true;$o$,
$n$  -- Every spin purchased Diamonds helped to pay for, and the regular chips they won, in the wheel and in its games.
  SELECT
    count(*)::integer,
    COALESCE(sum(COALESCE(
      (SELECT sum(x.regular) FROM public.diamond_chip_prize_splits x WHERE x.spin_id = ws.id),
      CASE WHEN ws.payout_unrestricted AND ws.outcome_kind = 'chips' THEN ws.outcome_amount END, 0)), 0)
  INTO v_spin_count, v_chips_won
  FROM public.wheel_spins ws
  WHERE ws.user_id = NEW.user_id
    AND ws.created_at >= clock_timestamp() - interval '30 days'
    AND (ws.payout_unrestricted OR ws.purchased_diamonds_used > 0);$n$);

SELECT pg_temp.edit('public.fn_ca_promo_cashout_requests_trigger()'::regprocedure,
$o$         AND ws.payout_unrestricted = true;$o$, $n$         AND (ws.payout_unrestricted OR ws.purchased_diamonds_used > 0);$n$);

-- Nothing here is a door for a browser.
REVOKE ALL ON FUNCTION public.fn_ca_settle_lot_covers(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_refund_lot(uuid,bigint,bigint,bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_lot_came_home(uuid,bigint,boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_purchased_diamonds(uuid,boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_take_purchase_lots(uuid,bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_record_lot_uses(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_clip_purchase_lots(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_refunded_entry(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_return_entry_lots(uuid,uuid,bigint,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_diamond_restricted_chips(numeric,bigint,bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_diamond_prize_entry(uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_diamond_split_prize(text,uuid,uuid,numeric,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_diamond_award_split(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_add_daily_prize_part(uuid,numeric,text,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_grant_prize_leg(text,numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_prize_split_gap(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_wheel_purchased_available(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_giftable_balance(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_consume_purchase_lots(uuid,bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_add_daily_prize(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_on_ledger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_poker_diamond_release(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_commerce_refund(uuid,integer,integer,text,text) FROM PUBLIC, anon, authenticated;

-- fn_poker_diamond_release is a watched guard, so its change is declared here and raises no notice.
DO $declare$
BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition('fn_poker_diamond_release', 'migration 20270101034500_chips_follow_the_diamonds_that_paid_for_them');
END $declare$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.deduct_diamonds(uuid,bigint,text,text,text,jsonb,text,integer)', '8ecde5af3ca5864ebc619c68aad3fab0', '0d94ecb429f1e5599099758998df684c'),
    ('public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)', '8e95f702986fb4f5cf0784b51f301ea3', '496fbd71f517618c72d3a92f963b2cb3'),
    ('public.settle_diamond_card_purchase_atomic(uuid,text,text)', '720a8c066a998864bca8de4fa7b3f4fc', '51b7c1910b6319b4b755e8ffcd574890'),
    ('public.fn_diamond_purchase_refund(uuid,integer,integer)', '6479190df115aca3e095a71efb6d64d5', '667c25f559959b8eee122b3974a4df12'),
    ('public.fn_micro_task_convert_diamonds(uuid,text,uuid)', '42e9aa22cb5334cfea508e9c5688e50b', 'c51d2be64aa7018a34248e8af439eeee'),
    ('public.fn_diamond_game_take_bet(uuid,bigint,boolean,text,text,text,jsonb,uuid,text)', 'd3eec69e251d148a7de19d05d7ecf9ed', '4b4318f08b995860276741d24d6a1d68'),
    ('public.fn_ca_my_diamond_spin_funding_preview(bigint)', 'f106f3f84c6fffe68751b6da40a720f8', '763778dabab52bd6ff83254b98587227'),
    ('public.fn_wheel_spin_v7_core(uuid,uuid,text,bigint,text,uuid)', '87f9feca9f87a7f520e9f85e1ce255a1', '2719560f35396a0422d0640434c4f87b'),
    ('public.fn_wheel_award_receipt(uuid)', 'f7b9c56ea697db603424cb74b5a32684', '170f32cff87126022cbfc1d7c67a7f0c'),
    ('public.fn_wheel_bonus_public_award(wheel_bonus_awards,boolean)', '72c72ffc140425323d5d5a8fb2861f48', '13df62f9bc463cc18c5447736852f947'),
    ('public.fn_diamond_game_pay_chips(text,uuid,text,uuid,uuid,numeric,text,text,jsonb)', '7537021cc3a2920469c3067a6ae87cf1', '63eed7ee0051f4908d23c82b1670076a'),
    ('public.fn_ca_promo_untracked_leak_check(timestamp with time zone)', '6192abb8202cb358778bac3817fa1246', '690f5c1953434c13ee58b6a2ddeb8acd'),
    ('public.fn_ca_promo_plinko_grants(uuid)', '4aeb8c2d111957d9e3c01a6ee133460d', 'b509cb711732170abcae3a9cd56c0cba'),
    ('public.fn_ca_promo_plinko_notice(uuid,text)', '7079c181994bfeaa8d02b4da1b35f8b3', 'b4f4fef8eaa21b34c0abb870af19487d'),
    ('public.fn_ca_diamond_lot_refund_unrestricted_guard()', '349b1db8c33ff0378772e9669c1b8449', '8c4f94efdcb4084387b6f42694642146'),
    ('public.fn_ca_promo_cashout_requests_trigger()', 'ff59ab4a804fb70d6ecac10d091ba4bc', '54849bf4a13dd7b0c362ee7f2bad7c9b'),
    ('public.fn_wheel_purchased_available(uuid)', 'ba0ea16a410249018d2c89dde665bfdb', 'f57cf9dc79c56a11c6fd75b38c57bdad'),
    ('public.fn_wheel_purchased_balance(uuid)', 'ad83796089cef1d360a396499c9824dc', 'de9005913e53d29449c94bf3183b780d'),
    ('public.fn_ca_giftable_balance(uuid)', '40eb114558999e2fb7a382af78248d0c', 'e9e95f04f5983c0f8153130601e32b04'),
    ('public.fn_ca_consume_purchase_lots(uuid,bigint)', '3d7bf952e4402bc92ec12e999d3403c9', 'fafff56cd63f8d21afde6fe4038cef70'),
    ('public.fn_ca_promo_add_daily_prize(uuid)', 'ea88800e00b2e9f22222c8edca3a2829', 'a6a8dd9e5144f56773b195db6cedbb0d'),
    ('public.fn_ca_promo_play_through_on_ledger()', '76132a1886bc95506f3b14a4cba6ea0c', '534fbaaff235a2319810aeb31693aa71'),
    ('public.fn_poker_diamond_release(uuid,uuid)', 'f52d63d2163f3f85dfe1e72a1ef267e7', '94fbf9bb4a4467123e8aac02271183e9'),
    ('public.fn_ca_commerce_refund(uuid,integer,integer,text,text)', '6321c124c7112a22ae0552bfa144d5ef', 'f619c1dd9d2528b6b36ef5cd3bb276ad')
  ) v(sig, pre, post) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION '% was not left as it was proved: %', r.sig, md5(pg_get_functiondef(r.sig::regprocedure));
    END IF;
  END LOOP;
END $post$;

-- @probe-exempt: public.fn_ca_diamond_lot_refund_unrestricted_guard a trigger function; the law test fires it with a real card refund
-- @probe-exempt: public.fn_ca_promo_cashout_requests_trigger a trigger function; one word of its snapshot count changes
-- @probe-exempt: public.fn_ca_promo_play_through_on_ledger a trigger function; the law test fires it with real ledger rows
-- @probe-for: public.deduct_diamonds
-- @probe-for: public.add_diamonds_to_balance
-- @probe-for: public.settle_diamond_card_purchase_atomic
-- @probe-for: public.fn_diamond_purchase_refund
-- @probe-for: public.fn_micro_task_convert_diamonds
-- @probe-for: public.fn_diamond_game_take_bet
-- @probe-for: public.fn_ca_my_diamond_spin_funding_preview
-- @probe-for: public.fn_wheel_spin_v7_core
-- @probe-for: public.fn_diamond_game_pay_chips
-- @probe-for: public.fn_ca_promo_untracked_leak_check
-- @probe-for: public.fn_ca_promo_plinko_notice
-- @probe-for: public.fn_ca_promo_add_daily_prize_part
-- @probe-for: public.fn_ca_promo_add_daily_prize
-- @probe-for: public.fn_ca_promo_grant_prize_leg
-- @probe-for: public.fn_ca_take_purchase_lots
-- @probe-for: public.fn_ca_clip_purchase_lots
-- @probe-for: public.fn_ca_return_entry_lots
-- @probe-for: public.fn_ca_settle_lot_covers
-- @probe-for: public.fn_ca_refund_lot
-- @probe-for: public.fn_ca_lot_came_home
-- @probe-for: public.fn_poker_diamond_release
-- @probe-for: public.fn_ca_commerce_refund
-- @probe-for: public.fn_diamond_prize_entry
-- @probe-for: public.fn_diamond_split_prize
DO $probe$
DECLARE
  nobody constant uuid := '00000000-0000-4000-8000-000000000097';
  spin constant uuid := '00000000-0000-4000-8000-000000000098';
  j jsonb; s public.diamond_chip_prize_splits; e record;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'service_role')::text, true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  -- The split itself: a third of a prize, a part of a cent, no proof, and one purchased Diamond.
  IF public.fn_diamond_restricted_chips(15, 1000, 500) <> 5 OR public.fn_diamond_restricted_chips(0.25, 25, 25) <> 0.13
     OR public.fn_diamond_restricted_chips(10, 0, 0) <> 10 OR public.fn_diamond_restricted_chips(10, 1, 999) <> 9.99
     OR public.fn_diamond_restricted_chips(10, 1000, 0) <> 0 THEN
    RAISE EXCEPTION 'the split does not divide a prize' USING ERRCODE = '55000';
  END IF;
  s := public.fn_diamond_split_prize('wheel_prize', nobody, nobody, 15, 'probe:' || spin,
    jsonb_build_object('spin_id', spin, 'purchased_diamonds_used', 1000, 'free_diamonds_used', 500));
  IF s.regular <> 10 OR s.restricted <> 5 THEN RAISE EXCEPTION 'a mixed prize was not split' USING ERRCODE = '55000'; END IF;
  SELECT * INTO e FROM public.fn_diamond_prize_entry(nobody, 'probe', jsonb_build_object('spin_id', spin,
    'welcome', true, 'purchased_diamonds_used', 1000, 'free_diamonds_used', 100));
  IF e.purchased <> 0 THEN RAISE EXCEPTION 'a welcome spin read as purchased' USING ERRCODE = '55000'; END IF;

  -- A player who does not exist moves nothing through any door.
  IF public.fn_ca_take_purchase_lots(nobody, 5) <> '[]'::jsonb OR public.fn_ca_clip_purchase_lots(nobody) <> '[]'::jsonb
     OR public.fn_ca_return_entry_lots(nobody, spin, 5, 'pvp_refund_nobody') <> 0 THEN
    RAISE EXCEPTION 'a player with no purchase has lots' USING ERRCODE = '55000';
  END IF;
  PERFORM public.fn_ca_settle_lot_covers(nobody);
  PERFORM public.fn_ca_refund_lot(nobody, 5, 5, 0);
  PERFORM public.fn_ca_lot_came_home(nobody, 5);
  IF EXISTS (SELECT 1 FROM public.diamond_lot_covers WHERE user_id = nobody) THEN
    RAISE EXCEPTION 'a player with no purchase has covers' USING ERRCODE = '55000';
  END IF;
  BEGIN
    PERFORM public.fn_poker_diamond_release(nobody, spin);
    RAISE EXCEPTION 'a seat that does not exist was released' USING ERRCODE = '55000';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'diamond_custody_not_found' THEN RAISE; END IF;
  END;
  IF (public.fn_ca_commerce_refund(nobody, 0, 5, 'probe', 'probe:' || spin) ->> 'success')::boolean THEN
    RAISE EXCEPTION 'a purchase that does not exist was refunded' USING ERRCODE = '55000';
  END IF;
  IF (public.deduct_diamonds(nobody, 5::bigint, 'probe', 'probe', NULL, '{"reward_only":true}'::jsonb, NULL, 0) ->> 'success')::boolean
     OR (public.add_diamonds_to_balance(nobody, 5::bigint, 'refund', 'probe', 'probe:' || nobody) ->> 'success')::boolean
     OR (public.settle_diamond_card_purchase_atomic(nobody, 'probe', 'probe') ->> 'success')::boolean
     OR (public.fn_diamond_purchase_refund(nobody, 100, 100) ->> 'success')::boolean THEN
    RAISE EXCEPTION 'Diamonds moved for a player who does not exist' USING ERRCODE = '55000';
  END IF;
  j := public.fn_micro_task_convert_diamonds(nobody, 'not_an_option', spin);
  IF (j ->> 'success')::boolean THEN RAISE EXCEPTION 'an unlisted conversion was made' USING ERRCODE = '55000'; END IF;
  PERFORM public.fn_diamond_game_take_bet(nobody, 2, false, 'probe', 'probe', 'probe:' || nobody, '{}'::jsonb, NULL, 'probe');
  IF COALESCE(public.fn_ca_promo_grant_prize_leg('probe:none', 0)::text, 'none') <> 'none' THEN
    RAISE EXCEPTION 'a prize with no promo part was granted promo' USING ERRCODE = '55000';
  END IF;
  BEGIN
    PERFORM public.fn_ca_promo_add_daily_prize_part(nobody, 0.5, 'promo_wallet', nobody);
    RAISE EXCEPTION 'a prize with no ledger row joined the day' USING ERRCODE = '55000';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  IF COALESCE(public.fn_ca_promo_add_daily_prize(nobody)::text, '') <> '' THEN
    RAISE EXCEPTION 'a prize with no ledger row joined the day' USING ERRCODE = '55000';
  END IF;
  j := to_jsonb(public.fn_diamond_game_pay_chips('wheel_prize', nobody, 'club', nobody, nobody, 0, 'probe:pay', 'probe', '{}'::jsonb));
  IF (j ->> 'from_promo')::numeric + (j ->> 'from_bank')::numeric <> 0 THEN
    RAISE EXCEPTION 'an empty prize was paid' USING ERRCODE = '55000';
  END IF;
  IF public.fn_ca_promo_plinko_notice(nobody, 'received') THEN
    RAISE EXCEPTION 'a game that does not exist sent a notice' USING ERRCODE = '55000';
  END IF;
  PERFORM public.fn_ca_promo_untracked_leak_check(clock_timestamp() + interval '1 day');

  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', nobody)::text, true);
  PERFORM set_config('request.jwt.claim.sub', nobody::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  j := public.fn_ca_my_diamond_spin_funding_preview(100);
  IF (j ->> 'purchased_used')::bigint <> 0 OR (j ->> 'payout_unrestricted')::boolean THEN
    RAISE EXCEPTION 'a stranger was promised regular chips' USING ERRCODE = '55000';
  END IF;
  j := public.fn_wheel_spin_v7_core(nobody, spin, 'probe', 3, 'paid', NULL);
  IF (j ->> 'ok')::boolean THEN RAISE EXCEPTION 'an odd entry was spun' USING ERRCODE = '55000'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
