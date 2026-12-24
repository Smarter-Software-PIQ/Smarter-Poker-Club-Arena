-- Run after the price migration and the squeeze migration. Every charge is read back from the
-- debit it made. Every check prints "ok <what>"; the test counts them.
\set ON_ERROR_STOP on
SET client_min_messages = notice;

CREATE FUNCTION pg_temp.as_player(p uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.role', 'authenticated', false),
         set_config('request.jwt.claim.sub', p::text, false),
         set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',p)::text, false); $$;
-- What the ledger holds for a player: rows, sum, and the balance they add up to.
CREATE FUNCTION pg_temp.ledger(p uuid) RETURNS text LANGUAGE sql AS $$
  SELECT count(*)::text || '/' || COALESCE(sum(amount), 0)::text || '/' ||
         (SELECT diamonds FROM public.profiles WHERE id = p)::text
    FROM public.diamond_transactions WHERE user_id = p $$;
-- Purchases and receipts a player has.
CREATE FUNCTION pg_temp.kept(p uuid) RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM public.feature_purchases WHERE user_id = p AND feature = 'all_in_squeeze')::text || '/' ||
         (SELECT count(*) FROM public.digital_purchase_receipts WHERE user_id = p)::text $$;

INSERT INTO public.profiles (id, is_vip, vip_tier, vip_expires_at, diamonds, diamond_balance) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000011', true,  'monthly',  now() + interval '20 days', 1000, 1000),
  ('aaaaaaaa-0000-0000-0000-000000000012', true,  'lifetime', now() - interval '1 day', 1000, 1000),
  ('aaaaaaaa-0000-0000-0000-000000000013', false, NULL,       NULL, 1000, 1000),
  ('aaaaaaaa-0000-0000-0000-000000000014', true,  'monthly',  now() - interval '1 day', 1000, 1000),
  ('aaaaaaaa-0000-0000-0000-000000000015', false, NULL,       NULL, 1000, 1000),
  ('aaaaaaaa-0000-0000-0000-000000000016', false, NULL,       NULL, 9, 9);
INSERT INTO public.premium_feature_access (user_id, feature_key, expires_at, diamonds_spent)
VALUES ('aaaaaaaa-0000-0000-0000-000000000015', 'daily_unlock_all', now() + interval '20 hours', 150);

DO $$
DECLARE
  vip  constant uuid := 'aaaaaaaa-0000-0000-0000-000000000011';
  life constant uuid := 'aaaaaaaa-0000-0000-0000-000000000012';
  free constant uuid := 'aaaaaaaa-0000-0000-0000-000000000013';
  gone constant uuid := 'aaaaaaaa-0000-0000-0000-000000000014';
  pass constant uuid := 'aaaaaaaa-0000-0000-0000-000000000015';
  poor constant uuid := 'aaaaaaaa-0000-0000-0000-000000000016';
  who uuid; req uuid := gen_random_uuid(); r jsonb; again jsonb; p record; t record;
BEGIN
  PERFORM pg_temp.as_player(free);
  r := public.fn_purchase_feature_v2(free, 'all_in_squeeze', req);
  ASSERT (r->>'success')::boolean AND (r->>'cost')::int = 10 AND pg_temp.ledger(free) = '1/-10/990', r::text;
  SELECT * INTO t FROM public.diamond_transactions WHERE user_id = free;
  ASSERT t.amount = -10 AND t.balance_after = 990 AND t.transaction_type = 'feature_purchase'
     AND t.reference_id = 'feat_' || free || '_' || req AND t.issuance_class = 'spend'
     AND NOT EXISTS (SELECT 1 FROM public.fixture_incidents), to_jsonb(t)::text;
  SELECT * INTO p FROM public.feature_purchases WHERE user_id = free AND feature = 'all_in_squeeze';
  ASSERT p.cost = 10 AND p.usage_type = 'per_session' AND p.expires_at = now() + interval '8 hours', to_jsonb(p)::text;
  RAISE NOTICE 'ok a session costs 10 without VIP and ends in eight hours';

  again := public.fn_purchase_feature_v2(free, 'all_in_squeeze', req);
  ASSERT again = r AND pg_temp.ledger(free) = '1/-10/990' AND pg_temp.kept(free) = '1/1', again::text;
  RAISE NOTICE 'ok a retry gets its first receipt and charges nothing';

  r := public.fn_purchase_feature_v2(free, 'all_in_squeeze', gen_random_uuid());
  ASSERT (r->>'already_owned')::boolean AND pg_temp.ledger(free) = '1/-10/990' AND pg_temp.kept(free) = '1/1', r::text;
  RAISE NOTICE 'ok a running session is not sold twice, and the refusal records nothing';

  UPDATE public.feature_purchases SET expires_at = now() WHERE user_id = free;
  r := public.fn_purchase_feature_v2(free, 'all_in_squeeze', gen_random_uuid());
  ASSERT (r->>'cost')::int = 10 AND pg_temp.ledger(free) = '2/-20/980' AND pg_temp.kept(free) = '2/2', r::text;
  RAISE NOTICE 'ok a finished session can be bought again';

  PERFORM pg_temp.as_player(gone);
  r := public.fn_purchase_feature_v2(gone, 'all_in_squeeze', gen_random_uuid());
  ASSERT (r->>'cost')::int = 10 AND pg_temp.ledger(gone) = '1/-10/990', r::text;
  RAISE NOTICE 'ok an ended VIP pays the price without VIP';

  FOREACH who IN ARRAY ARRAY[vip, life, pass] LOOP
    PERFORM pg_temp.as_player(who);
    r := public.fn_purchase_feature_v2(who, 'all_in_squeeze', gen_random_uuid());
    ASSERT (r->>'included')::boolean AND (r->>'cost')::int = 0 AND pg_temp.ledger(who) = '0/0/1000'
       AND pg_temp.kept(who) = '0/1', r::text;
  END LOOP;
  RAISE NOTICE 'ok a VIP, a Lifetime member and a pass have it and are never charged';

  PERFORM pg_temp.as_player(poor);
  r := public.fn_purchase_feature_v2(poor, 'all_in_squeeze', gen_random_uuid());
  ASSERT NOT (r->>'success')::boolean AND pg_temp.ledger(poor) = '0/0/9' AND pg_temp.kept(poor) = '0/0', r::text;
  RAISE NOTICE 'ok 9 Diamonds are refused and nothing is recorded';
END $$;
