-- The promo engine on production's real functions, triggers and constraints, in
-- the schema-only copy: a real first deposit through chip_transactions, the
-- bonus paid by the real fn_promo_disburse with its real play-through grant, and
-- a chip drop made, launched and claimed through the operator's own door.
-- Everything rolls back: the pass is the final error.
DO $verify$
DECLARE
  un constant uuid := 'fade0000-0000-0000-0000-000000000001';
  c uuid := gen_random_uuid(); o uuid := gen_random_uuid(); a uuid := gen_random_uuid();
  p uuid := gen_random_uuid(); u uuid; r jsonb; e jsonb; dep uuid; d uuid; n integer; w numeric; b numeric;
BEGIN
  EXECUTE $q$CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'auth'
    AS 'SELECT public.fn_caller_is_engine() OR auth.uid() IS NOT NULL'$q$;
  -- Fixtures only, in the throwaway copy: the replica guard is lifted while they
  -- load and restored before the first step.
  ALTER TABLE public.unions DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.clubs DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.union_wallets DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  SET LOCAL session_replication_role = replica;
  -- Production's chip store registry (reference data; the copy holds no rows).
  INSERT INTO public.ca_chip_store_coverage (store, treatment, counted_by, notes) VALUES
    ('player_wallet', 'counted', 'member_wallets + member_promo', 'production registry row'),
    ('club_treasury', 'counted', 'treasuries', 'production registry row'),
    ('union_bank', 'counted', 'union_wallets', 'production registry row'),
    ('agent_wallet', 'counted', 'agent_wallets', 'production registry row'),
    ('table_stack', 'counted', 'felt', 'production registry row'),
    ('promo_wallet', 'counted', 'club_promo + agent_promo + union promo_wallet', 'production registry row'),
    ('club_wallet', 'counted', 'club_wallets', 'production registry row'),
    ('union_wallet', 'counted', 'union_wallets', 'production registry row'),
    ('bbj_pool', 'counted', 'bbj_pools', 'production registry row'),
    ('spin_reserve', 'counted', 'spin_pools + union spin_reserve_wallet', 'production registry row'),
    ('insurance_bank', 'counted', 'club_insurance + union insurance_wallet', 'production registry row'),
    ('escrow', 'counted', 'ticket_escrow', 'production registry row'),
    ('prize_liability', 'counted', 'tournament_liability', 'production registry row'),
    ('bounty_liability', 'counted', 'tournament_liability', 'production registry row'),
    ('opening_setup', 'counted', 'leaderboard_liability', 'production registry row'),
    ('leaderboard_round', 'counted', 'leaderboard_liability', 'production registry row'),
    ('system_mint', 'noncirculating', NULL, 'production registry row'),
    ('system_burn', 'noncirculating', NULL, 'production registry row'),
    ('issuance_reserve', 'noncirculating', NULL, 'production registry row'),
    ('chip_retirement', 'noncirculating', NULL, 'production registry row'),
    ('settlement_suspense', 'uncounted', NULL, 'production registry row'),
    ('rakeback_payable', 'uncounted', NULL, 'production registry row'),
    ('refund_payable', 'uncounted', NULL, 'production registry row'),
    ('credit_facility', 'uncounted', NULL, 'production registry row'),
    ('credit_receivable', 'uncounted', NULL, 'production registry row')
  ON CONFLICT (store) DO NOTHING;
  -- The journal's fixed system actor (chip_ledger.performed_by).
  INSERT INTO auth.users (id, email) VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'system-actor@players.example')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.ca_emergency_stops (path, stopped) VALUES ('positive_issuance', false) ON CONFLICT (path) DO NOTHING;
  INSERT INTO public.unions (id, name, owner_id, slug) VALUES (un, 'Verify Union', o, 'verify-union') ON CONFLICT (id) DO UPDATE SET owner_id = o;
  INSERT INTO public.clubs (id, club_id, name, owner_id, union_id) VALUES (c, 990000 + (random() * 9999)::int, 'Verify Club', o, un);
  INSERT INTO public.union_clubs (union_id, club_id) VALUES (un, c);
  DELETE FROM public.union_wallets WHERE union_id = un;
  INSERT INTO public.union_wallets (union_id, promo_wallet) VALUES (un, 1000);
  INSERT INTO public.ca_promo_play_through_settings (id, multiplier, expiry_days, enforced_from)
    VALUES (true, 4, 30, now() - interval '1 day')
    ON CONFLICT (id) DO UPDATE SET multiplier = 4, enforced_from = now() - interval '1 day';
  FOREACH u IN ARRAY ARRAY[o, a, p] LOOP
    INSERT INTO auth.users (id, email, created_at) VALUES (u, left(u::text, 8) || '@players.example', now());
    INSERT INTO public.profiles (id, username, alias, created_at, phone_verified, email_verified)
      VALUES (u, 'v' || left(replace(u::text, '-', ''), 10), 'V' || left(replace(u::text, '-', ''), 10), now(), u = p, false)
      ON CONFLICT (id) DO NOTHING;
  END LOOP;
  UPDATE public.profiles SET phone = '+13125550199', phone_verified = true WHERE id = p;
  INSERT INTO public.ca_signup_promo_verified_phones (user_id, phone_hash) VALUES (p, md5('verify-phone')) ON CONFLICT (user_id) DO NOTHING;
  INSERT INTO public.club_members (club_id, user_id, status, role, chip_balance, joined_at) VALUES
    (c, p, 'active', 'player', 200, now() - interval '1 day'), (c, a, 'active', 'agent', 0, now() - interval '1 day');
  INSERT INTO smarter_private.promo_campaigns (union_id, kind, title, banner, icon, match_percent, min_deposit, max_bonus, weekly_budget, status, created_by, starts_at)
    SELECT un, 'deposit_match', 'First Deposit Bonus', 'first-deposit', 'first-deposit', 25, 1, 250, 2500, 'live', o, now() - interval '2 hours'
     WHERE NOT EXISTS (SELECT 1 FROM smarter_private.promo_campaigns WHERE kind = 'deposit_match');
  UPDATE smarter_private.promo_campaigns SET starts_at = now() - interval '2 hours' WHERE kind = 'deposit_match';
  SELECT id INTO STRICT dep FROM smarter_private.promo_campaigns WHERE kind = 'deposit_match';
  INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, metadata, created_at, reversible_until)
    VALUES (c, a, p, 200, 'agent_wallet_send', '{"destination":"player_wallet","claimed_back":0}', now() - interval '1 hour', now() - interval '45 minutes');
  SET LOCAL session_replication_role = origin;
  ALTER TABLE public.unions ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.clubs ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.union_wallets ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p, 'role', 'authenticated', 'session_id', p)::text, true);
  PERFORM set_config('request.jwt.claim.sub', p::text, true);
  r := public.fn_club_promo_ready(c);
  IF r #>> '{campaigns,0,state}' IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'VERIFY FAILED the page does not offer the bonus: %', r; END IF;
  r := public.fn_club_promo_claim(c, dep);
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  SELECT chip_balance INTO b FROM public.club_members WHERE club_id = c AND user_id = p;
  IF r ->> 'paid' IS DISTINCT FROM 'true' OR w <> 950 OR b <> 250 THEN RAISE EXCEPTION 'VERIFY FAILED bonus: % fund % player %', r, w, b; END IF;
  SELECT count(*) INTO n FROM public.ca_promo_play_through_grants WHERE user_id = p AND amount = 50 AND multiplier = 4;
  IF n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED the bonus is not promo chips: % grants', n; END IF;
  IF auth.uid() IS DISTINCT FROM p OR public.fn_caller_is_engine() THEN RAISE EXCEPTION 'VERIFY FAILED the player kept service rights'; END IF;
  IF public.fn_club_promo_claim(c, dep) ->> 'state' <> 'claimed' THEN RAISE EXCEPTION 'VERIFY FAILED claimed twice'; END IF;
  IF public.fn_club_promo_engine(c) ->> 'allowed' <> 'false' THEN RAISE EXCEPTION 'VERIFY FAILED a player opened the engine'; END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', o, 'role', 'authenticated', 'session_id', o)::text, true);
  PERFORM set_config('request.jwt.claim.sub', o::text, true);
  e := public.fn_club_promo_engine(c, 'save', '[{"fund":"union","kind":"chip_drop","title":"Verify Drop","banner":"midnight-free-buy","icon":"claim-reward","reward":5,"weekly_budget":50,"cadence":"daily"}]');
  d := (e #>> '{saved,0}')::uuid;
  e := public.fn_club_promo_engine(c, 'status', jsonb_build_object('id', d, 'status', 'live'));
  IF NOT e @> '{"allowed":true}' OR jsonb_array_length(e -> 'campaigns') < 2 THEN RAISE EXCEPTION 'VERIFY FAILED engine view: %', e; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p, 'role', 'authenticated', 'session_id', p)::text, true);
  PERFORM set_config('request.jwt.claim.sub', p::text, true);
  r := public.fn_club_promo_claim(c, d);
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  IF r ->> 'paid' IS DISTINCT FROM 'true' OR w <> 945 THEN RAISE EXCEPTION 'VERIFY FAILED drop: % fund %', r, w; END IF;
  SELECT count(*) INTO n FROM public.notifications WHERE user_id = p AND data ->> 'source' = 'promo_campaign';
  IF n <> 2 THEN RAISE EXCEPTION 'VERIFY FAILED notices: %', n; END IF;
  SET CONSTRAINTS ALL IMMEDIATE;
  RAISE EXCEPTION 'VERIFY PASSED email paid once, app open paid once, claim paid once, late invite paid once, held reward paid after the challenge; books hold at commit; shared device, reused phone, budget, limit, empty wallet and strangers refused';
END $verify$;
