-- The week pass over the real purchase, debit, classifier and entitlement answer.
\set ON_ERROR_STOP on
SET request.jwt.claims = '{"role":"service_role"}';

CREATE FUNCTION pg_temp.ok(p_name text, p_pass boolean, p_detail text DEFAULT NULL)
 RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_pass IS NOT TRUE THEN RAISE EXCEPTION 'FAILED %: %', p_name, p_detail; END IF;
  RAISE NOTICE 'ok %', p_name;
END $$;
CREATE FUNCTION pg_temp.player(p_n integer, p_diamonds bigint) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.profiles (id, is_vip, diamonds, diamond_balance)
  VALUES (('00000000-0000-4000-8000-0000000005' || lpad(p_n::text, 2, '0'))::uuid, false, p_diamonds, p_diamonds)
  RETURNING id $$;
-- Balance, journal rows, passes, receipts.
CREATE FUNCTION pg_temp.books(p_user uuid) RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT diamonds FROM public.profiles WHERE id = p_user)::text || '/' ||
         (SELECT count(*) FROM public.diamond_transactions WHERE user_id = p_user)::text || '/' ||
         (SELECT count(*) FROM public.premium_feature_access WHERE user_id = p_user)::text || '/' ||
         (SELECT count(*) FROM public.digital_purchase_receipts WHERE user_id = p_user)::text $$;

DO $$
DECLARE u uuid; r uuid := gen_random_uuid(); a jsonb; b jsonb; t record; p record; e record;
BEGIN
  PERFORM pg_temp.ok('the migration probe left nothing behind',
    pg_temp.books('00000000-0000-4000-8000-000000000001') = '1000/0/0/0');
  PERFORM pg_temp.ok('the week pass is the only catalog row that changed',
    (SELECT jsonb_object_agg(feature_key, jsonb_build_array(diamond_cost, duration_hours)) FROM public.fn_premium_pass_catalog())
    = '{"bankroll_pro":[25,24],"poker_near_me":[25,24],"lives":[25,24],"gto_training":[25,24],"trivia_pvp":[25,24],"custom_avatar":[25,24],"personal_assistant":[100,24],"daily_unlock_all":[150,24],"weekly_unlock_all":[600,168]}'::jsonb);

  -- The charge, read back from the ledger.
  u := pg_temp.player(1, 1000);
  a := public.fn_purchase_premium_pass(u, 'weekly_unlock_all', r);
  SELECT * INTO t FROM public.diamond_transactions WHERE user_id = u;
  PERFORM pg_temp.ok('one debit of 600 is on the ledger as a spend',
    (a->>'success')::boolean AND (a->>'cost')::int = 600 AND pg_temp.books(u) = '400/1/1/1'
    AND t.amount = -600 AND t.balance_after = 400 AND t.issuance_class = 'spend'
    AND t.counterparty = 'revenue:feature_unlock'
    AND t.reference_id = 'premium_pass:' || u || ':' || r
    AND t.metadata->>'feature_key' = 'weekly_unlock_all'
    AND t.description = 'Weekly All-Access Pass - 7 Day Access', a::text || to_jsonb(t)::text);
  SELECT * INTO p FROM public.premium_feature_access WHERE user_id = u;
  PERFORM pg_temp.ok('the access row is the one every reader asks for, for seven days',
    p.feature_key = 'daily_unlock_all' AND p.diamonds_spent = 600
    AND p.expires_at = now() + interval '7 days'
    AND (a->>'expires_at')::timestamptz = p.expires_at AND a->>'feature_key' = 'weekly_unlock_all');

  -- What it opens, asked of the real entitlement function.
  SELECT * INTO e FROM public.fn_vip_entitlement(u, now() + interval '6 days 23 hours 59 minutes');
  PERFORM pg_temp.ok('on the last minute it is a pass with the features and without membership',
    e.state = 'pass' AND e.is_vip IS FALSE AND (e.features->>'player_hud')::boolean
    AND (e.features->>'all_in_squeeze')::boolean AND NOT (e.features->>'vip_crest')::boolean
    AND NOT (e.features->>'membership_value')::boolean AND e.pass_ends_at = p.expires_at, to_jsonb(e)::text);
  SELECT * INTO e FROM public.fn_vip_entitlement(u, now() + interval '7 days');
  PERFORM pg_temp.ok('at seven days it is over', e.state = 'none', to_jsonb(e)::text);

  -- A retry charges nothing.
  b := public.fn_purchase_premium_pass(u, 'weekly_unlock_all', r);
  PERFORM pg_temp.ok('a retry gets its first receipt and charges nothing',
    b = a AND pg_temp.books(u) = '400/1/1/1', b::text);
  b := public.fn_purchase_premium_pass(u, 'daily_unlock_all', r);
  PERFORM pg_temp.ok('the week''s request id does not buy a day',
    b->>'code' = 'REQUEST_ID_REUSED' AND pg_temp.books(u) = '400/1/1/1', b::text);

  -- One pass at a time, both ways round.
  UPDATE public.profiles SET diamonds = 2000, diamond_balance = 2000 WHERE id = u;
  b := public.fn_purchase_premium_pass(u, 'weekly_unlock_all', gen_random_uuid());
  PERFORM pg_temp.ok('a second week is refused while the first runs',
    b->>'code' = 'PASS_ACTIVE' AND pg_temp.books(u) = '2000/1/1/1', b::text);
  b := public.fn_purchase_premium_pass(u, 'daily_unlock_all', gen_random_uuid());
  PERFORM pg_temp.ok('a day pass is refused while a week runs',
    b->>'code' = 'PASS_ACTIVE' AND pg_temp.books(u) = '2000/1/1/1', b::text);
  b := public.fn_purchase_premium_pass(u, 'lives', gen_random_uuid());
  PERFORM pg_temp.ok('a single pass is refused while a week runs',
    b->>'code' = 'PASS_ACTIVE' AND pg_temp.books(u) = '2000/1/1/1', b::text);
  UPDATE public.premium_feature_access SET expires_at = now() WHERE user_id = u;
  b := public.fn_purchase_premium_pass(u, 'weekly_unlock_all', gen_random_uuid());
  PERFORM pg_temp.ok('a finished week can be bought again',
    (b->>'success')::boolean AND pg_temp.books(u) = '1400/2/2/2', b::text);
  u := pg_temp.player(2, 1000);
  b := public.fn_purchase_premium_pass(u, 'daily_unlock_all', gen_random_uuid());
  b := public.fn_purchase_premium_pass(u, 'weekly_unlock_all', gen_random_uuid());
  PERFORM pg_temp.ok('a week is refused while a day pass runs',
    b->>'code' = 'PASS_ACTIVE' AND pg_temp.books(u) = '850/1/1/1', b::text);
  PERFORM pg_temp.ok('the day pass keeps its price, length and words',
    EXISTS (SELECT 1 FROM public.diamond_transactions WHERE user_id = u AND amount = -150
             AND description = 'Daily All-Access Pass - 24 Hour Access')
    AND EXISTS (SELECT 1 FROM public.premium_feature_access WHERE user_id = u
                 AND feature_key = 'daily_unlock_all' AND expires_at = now() + interval '24 hours'));

  -- A refusal records nothing.
  u := pg_temp.player(3, 599);
  b := public.fn_purchase_premium_pass(u, 'weekly_unlock_all', gen_random_uuid());
  PERFORM pg_temp.ok('599 Diamonds are refused and nothing is recorded',
    b->>'code' = 'INSUFFICIENT_DIAMONDS' AND (b->>'required')::int = 600
    AND pg_temp.books(u) = '599/0/0/0', b::text);
  UPDATE public.profiles SET diamonds = 5000, diamond_balance = 5000, is_vip = true WHERE id = u;
  b := public.fn_purchase_premium_pass(u, 'weekly_unlock_all', gen_random_uuid());
  PERFORM pg_temp.ok('a VIP is refused and nothing is recorded',
    b->>'code' = 'VIP_INCLUDED' AND pg_temp.books(u) = '5000/0/0/0', b::text);
END $$;

-- An access row that cannot be written takes the debit back with it.
DO $$
DECLARE u uuid := pg_temp.player(4, 1000); v_refused boolean := false;
BEGIN
  ALTER TABLE public.premium_feature_access ADD CONSTRAINT refuse_all CHECK (diamonds_spent <> 600) NOT VALID;
  BEGIN
    PERFORM public.fn_purchase_premium_pass(u, 'weekly_unlock_all', gen_random_uuid());
  EXCEPTION WHEN check_violation THEN v_refused := true;
  END;
  ALTER TABLE public.premium_feature_access DROP CONSTRAINT refuse_all;
  PERFORM pg_temp.ok('no pass, no charge', v_refused AND pg_temp.books(u) = '1000/0/0/0', pg_temp.books(u));
END $$;
