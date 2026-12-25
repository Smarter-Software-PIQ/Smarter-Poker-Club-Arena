-- The whole referral on production's real functions, in the schema-only copy:
-- invite link, signup, phone, email, own device, one payment, and every refusal.
-- Everything rolls back: the pass is the final error.
DO $verify$
DECLARE
  un constant uuid := 'fade0000-0000-0000-0000-000000000001';
  c uuid := gen_random_uuid(); o uuid := gen_random_uuid(); i uuid := gen_random_uuid();
  d uuid := gen_random_uuid(); j uuid := gen_random_uuid();
  f uuid[] := ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 10));
  own_device text := gen_random_uuid()::text;
  s uuid; u uuid; r jsonb; a uuid; w numeric; b numeric; n integer; k integer; refused boolean;
  service constant text := '{"role":"service_role"}';
BEGIN
  -- The copy refuses writes to auth.sessions, so the one session lookup answers
  -- from the claims here. Rolled back with everything else; no money code changes.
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
  INSERT INTO public.clubs (id, club_id, name, owner_id) VALUES (d, 980000 + (random() * 9999)::int, 'Outside Club', o);
  DELETE FROM public.union_wallets WHERE union_id = un;
  INSERT INTO public.union_wallets (union_id, promo_wallet) VALUES (un, 60);
  INSERT INTO public.ca_promo_play_through_settings (id, multiplier, expiry_days, enforced_from)
    VALUES (true, 4, 30, now() - interval '1 day')
    ON CONFLICT (id) DO UPDATE SET multiplier = 4, enforced_from = now() - interval '1 day';
  INSERT INTO smarter_private.midway_referral_campaign (singleton, launched_at) VALUES (true, now() - interval '1 hour')
    ON CONFLICT (singleton) DO UPDATE SET launched_at = now() - interval '1 hour';
  FOREACH u IN ARRAY ARRAY[o, i, j] || f LOOP
    INSERT INTO auth.users (id, email, created_at) VALUES (u, left(u::text, 8) || '@players.example', now());
    INSERT INTO public.profiles (id, username, alias, created_at, phone_verified, email_verified)
      VALUES (u, 'v' || left(replace(u::text, '-', ''), 10), 'V' || left(replace(u::text, '-', ''), 10), now(), false, false)
      ON CONFLICT (id) DO NOTHING;
  END LOOP;
  INSERT INTO public.club_members (club_id, user_id, status, role, chip_balance, joined_at) VALUES (c, i, 'active', 'player', 0, now() - interval '1 day'),
    (d, i, 'active', 'player', 0, now() - interval '1 day'), (c, j, 'active', 'player', 25, now() - interval '1 day');
  -- The second inviter is in the middle of a 25 To 1K Bankroll Challenge.
  INSERT INTO public.ca_bankroll_challenge_entries (user_id, club_id) VALUES (j, c);
  INSERT INTO public.club_invite_links (code, club_id, inviter_id, created_at) VALUES ('ABCDEFG', c, i, now() - interval '30 minutes'),
    ('HJKLMNP', d, i, now() - interval '30 minutes'), ('QRSTUVW', c, j, now() - interval '30 minutes');
  INSERT INTO public.anti_cheat_device_sightings (user_id, device_id, ip, first_seen, last_seen, hits)
    VALUES (i, own_device, '', now(), now(), 1);
  SET LOCAL session_replication_role = origin;
  ALTER TABLE public.unions ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.clubs ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.union_wallets ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;

  -- Every friend signs up through the real link.
  FOR k IN 1..7 LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[k], 'role', 'authenticated', 'session_id', f[k])::text, true);
    PERFORM set_config('request.jwt.claim.sub', f[k]::text, true);
    r := public.fn_club_invite_claim('ABCDEFG', NULL, now());
    IF r ->> 'success' IS DISTINCT FROM 'true' OR r ->> 'fresh_signup' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'VERIFY FAILED the invite was not recorded: %', r;
    END IF;
  END LOOP;

  -- FRIEND 1: opens the app, then phone, then email. Paid by the email itself.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[1], 'role', 'authenticated', 'session_id', f[1])::text, true);
  PERFORM set_config('request.jwt.claim.sub', f[1]::text, true);
  PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
  PERFORM set_config('request.jwt.claims', service, true); PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.profiles SET phone = '+13125550101', phone_verified = true WHERE id = f[1];
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  IF w <> 60 THEN RAISE EXCEPTION 'VERIFY FAILED paid before the email was verified: %', w; END IF;
  SELECT count(*) INTO n FROM public.notifications WHERE user_id = f[1] AND data ->> 'source' = 'midway_referral_email';
  IF n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED email reminders: %', n; END IF;
  UPDATE public.profiles SET email_verified = true WHERE id = f[1];
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  SELECT chip_balance INTO b FROM public.club_members WHERE club_id = c AND user_id = i;
  IF w <> 50 OR b <> 10 THEN RAISE EXCEPTION 'VERIFY FAILED email did not pay: wallet %, inviter %, says %', w, b,
    (SELECT jsonb_agg(x) FROM public.club_invite_attributions t, smarter_private.midway_referral_verdict(t.id) x WHERE t.user_id = f[1]); END IF;
  SELECT count(*) INTO n FROM public.ca_promo_play_through_grants WHERE user_id = i AND amount = 10 AND multiplier = 4;
  IF n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED play-through grants: %', n; END IF;
  SELECT count(*) INTO n FROM public.notifications WHERE user_id = i AND (type = 'promo_play_through' OR data ->> 'source' = 'midway_referral'); -- one notice in all since 20261224235214
  IF n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED inviter notices: %', n; END IF;
  -- The same verification again pays nothing.
  UPDATE public.profiles SET email_verified = false WHERE id = f[1];
  UPDATE public.profiles SET email_verified = true WHERE id = f[1];
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  IF w <> 50 THEN RAISE EXCEPTION 'VERIFY FAILED paid twice: %', w; END IF;

  -- FRIEND 2: verifies everything first, opens the app last. Paid by the open.
  UPDATE public.profiles SET phone = '+13125550102', phone_verified = true WHERE id = f[2];
  UPDATE public.profiles SET email_verified = true WHERE id = f[2];
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[2], 'role', 'authenticated', 'session_id', f[2])::text, true);
  PERFORM set_config('request.jwt.claim.sub', f[2]::text, true);
  PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  IF w <> 40 THEN RAISE EXCEPTION 'VERIFY FAILED the app open did not pay: %', w; END IF;
  IF auth.uid() IS DISTINCT FROM f[2] OR public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'VERIFY FAILED the payment left the player with service rights'; END IF;

  -- FRIEND 3 shares the inviter's device. FRIEND 4 reuses friend 1's phone.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[3], 'role', 'authenticated', 'session_id', f[3])::text, true);
  PERFORM set_config('request.jwt.claim.sub', f[3]::text, true);
  PERFORM public.ca_record_device_sighting(own_device);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[4], 'role', 'authenticated', 'session_id', f[4])::text, true);
  PERFORM set_config('request.jwt.claim.sub', f[4]::text, true);
  PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
  PERFORM set_config('request.jwt.claims', service, true); PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.profiles SET phone = '+13125550103', phone_verified = true WHERE id = f[3];
  UPDATE public.profiles SET email_verified = true WHERE id = f[3];
  BEGIN
    UPDATE public.profiles SET phone = '+13125550101', phone_verified = true WHERE id = f[4];
    UPDATE public.profiles SET email_verified = true WHERE id = f[4];
  EXCEPTION WHEN unique_violation THEN NULL; -- the platform may refuse the reused phone outright
  END;
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  IF w <> 40 THEN RAISE EXCEPTION 'VERIFY FAILED a shared device or reused phone was paid: %', w; END IF;

  -- OWNER CONTROLS: a stranger is refused, the owner sets a budget already spent.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', i, 'role', 'authenticated', 'session_id', i)::text, true);
  PERFORM set_config('request.jwt.claim.sub', i::text, true);
  r := public.fn_ca_promo_referral_owner('{"amount": 100}'::jsonb);
  IF (r ->> 'allowed')::boolean THEN RAISE EXCEPTION 'VERIFY FAILED a player changed the reward: %', r; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', o, 'role', 'authenticated', 'session_id', o)::text, true);
  PERFORM set_config('request.jwt.claim.sub', o::text, true);
  FOREACH r IN ARRAY ARRAY['{"amount": 1000}', '{"amount": -5}', '{"weekly_budget": -1}', '{"inviter_monthly_limit": 0}', '{"singleton": false}']::jsonb[] LOOP
    refused := false;
    BEGIN PERFORM public.fn_ca_promo_referral_owner(r);
    EXCEPTION WHEN check_violation OR invalid_parameter_value THEN refused := true; END;
    IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED the setting % was accepted', r; END IF;
  END LOOP;
  r := public.fn_ca_promo_referral_owner('{"weekly_budget": 20}'::jsonb);
  IF (r ->> 'weekly_budget')::numeric <> 20 OR (r ->> 'paid_this_week')::numeric <> 20 THEN
    RAISE EXCEPTION 'VERIFY FAILED owner view: %', r; END IF;

  -- FRIEND 5 finishes with the budget spent: earned, kept, not paid.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[5], 'role', 'authenticated', 'session_id', f[5])::text, true);
  PERFORM set_config('request.jwt.claim.sub', f[5]::text, true);
  PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
  PERFORM set_config('request.jwt.claims', service, true); PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.profiles SET phone = '+13125550105', phone_verified = true, email_verified = true WHERE id = f[5];
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  IF w <> 40 THEN RAISE EXCEPTION 'VERIFY FAILED the weekly budget was exceeded: %', w; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', i, 'role', 'authenticated', 'session_id', i)::text, true);
  PERFORM set_config('request.jwt.claim.sub', i::text, true);
  r := public.fn_ca_promo_referral_status(c);
  IF r ->> 'closed' IS DISTINCT FROM 'weekly_budget' OR (r ->> 'offered')::boolean OR r ->> 'claim' IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED a spent budget still offers: %', r; END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(r -> 'friends') x WHERE x ->> 'state' = 'paid') <> 2
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r -> 'friends') x WHERE x ->> 'reason' = 'shared_device')
     OR (SELECT count(*) FROM jsonb_array_elements(r -> 'friends') x WHERE x ->> 'state' = 'earned') <> 1 THEN
    RAISE EXCEPTION 'VERIFY FAILED friend list: %', r -> 'friends'; END IF;

  -- The owner raises the budget; the inviter's Claim pays the kept reward once.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', o, 'role', 'authenticated', 'session_id', o)::text, true);
  PERFORM set_config('request.jwt.claim.sub', o::text, true);
  PERFORM public.fn_ca_promo_referral_owner('{"weekly_budget": 1000, "amount": 12}'::jsonb);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', i, 'role', 'authenticated', 'session_id', i)::text, true);
  PERFORM set_config('request.jwt.claim.sub', i::text, true);
  r := public.fn_club_promo_ready(c);
  a := (r #>> '{referral,claim}')::uuid;
  IF a IS NULL THEN RAISE EXCEPTION 'VERIFY FAILED no claim after the budget rose: %', r; END IF;
  r := public.fn_ca_promo_referral(c, a);
  IF (r ->> 'paid')::boolean IS NOT TRUE OR (r ->> 'replayed')::boolean THEN RAISE EXCEPTION 'VERIFY FAILED claim: %', r; END IF;
  r := public.fn_ca_promo_referral(c, a);
  IF (r ->> 'replayed')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'VERIFY FAILED second claim: %', r; END IF;
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  SELECT chip_balance INTO b FROM public.club_members WHERE club_id = c AND user_id = i;
  IF w <> 28 OR b <> 32 THEN RAISE EXCEPTION 'VERIFY FAILED claim totals: wallet %, inviter %', w, b; END IF;

  -- Somebody else cannot claim the inviter's referral.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[2], 'role', 'authenticated', 'session_id', f[2])::text, true);
  PERFORM set_config('request.jwt.claim.sub', f[2]::text, true);
  r := public.fn_ca_promo_referral(c, a);
  IF (r ->> 'paid')::boolean THEN RAISE EXCEPTION 'VERIFY FAILED another player read a claim: %', r; END IF;

  -- FRIEND 6: monthly limit. FRIEND 7: a reward the wallet cannot cover. Neither moves a chip,
  -- and neither can undo the verification that called it.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', o, 'role', 'authenticated', 'session_id', o)::text, true);
  PERFORM set_config('request.jwt.claim.sub', o::text, true);
  PERFORM public.fn_ca_promo_referral_owner('{"inviter_monthly_limit": 3}'::jsonb);
  FOR k IN 6..7 LOOP
    IF k = 7 THEN
      PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', o, 'role', 'authenticated', 'session_id', o)::text, true);
      PERFORM set_config('request.jwt.claim.sub', o::text, true);
      PERFORM public.fn_ca_promo_referral_owner('{"inviter_monthly_limit": 50, "amount": 100}'::jsonb);
    END IF;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[k], 'role', 'authenticated', 'session_id', f[k])::text, true);
    PERFORM set_config('request.jwt.claim.sub', f[k]::text, true);
    PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
    PERFORM set_config('request.jwt.claims', service, true); PERFORM set_config('request.jwt.claim.sub', '', true);
    UPDATE public.profiles SET phone = '+1312555010' || k, phone_verified = true, email_verified = true WHERE id = f[k];
    SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
    IF w <> 28 THEN RAISE EXCEPTION 'VERIFY FAILED friend % was paid past a limit: %', k, w; END IF;
    IF NOT (SELECT email_verified FROM public.profiles WHERE id = f[k]) THEN RAISE EXCEPTION 'VERIFY FAILED friend % lost the verification', k; END IF;
  END LOOP;

  -- FRIEND 8 verified and opened the app before the invite was recorded: the
  -- claim itself completes the referral and pays it.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', o, 'role', 'authenticated', 'session_id', o)::text, true);
  PERFORM set_config('request.jwt.claim.sub', o::text, true);
  PERFORM public.fn_ca_promo_referral_owner('{"amount": 5}'::jsonb);
  PERFORM set_config('request.jwt.claims', service, true); PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.profiles SET phone = '+13125550108', phone_verified = true, email_verified = true WHERE id = f[8];
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[8], 'role', 'authenticated', 'session_id', f[8])::text, true);
  PERFORM set_config('request.jwt.claim.sub', f[8]::text, true);
  PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
  r := public.fn_club_invite_claim('ABCDEFG', NULL, now());
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  IF w <> 23 THEN RAISE EXCEPTION 'VERIFY FAILED the late invite did not pay: wallet %, claim %', w, r; END IF;

  -- FRIEND 9 took the inviter's link to a club outside Midway first, then the
  -- Midway one. The first can never pay and must not stand in front.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[9], 'role', 'authenticated', 'session_id', f[9])::text, true);
  PERFORM set_config('request.jwt.claim.sub', f[9]::text, true);
  PERFORM public.fn_club_invite_claim('HJKLMNP', NULL, now());
  PERFORM public.fn_club_invite_claim('ABCDEFG', NULL, now());
  UPDATE public.club_invite_attributions SET claimed_at = claimed_at - interval '1 minute' WHERE user_id = f[9] AND club_id = d;
  PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
  PERFORM set_config('request.jwt.claims', service, true); PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.profiles SET phone = '+13125550109', phone_verified = true, email_verified = true WHERE id = f[9];
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  IF w <> 18 THEN RAISE EXCEPTION 'VERIFY FAILED an unpayable invite blocked a payable one: wallet %', w; END IF;

  -- FRIEND 10's inviter is in a Bankroll Challenge: the reward waits, the run
  -- survives, and the inviter's next app open after the run pays it.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', f[10], 'role', 'authenticated', 'session_id', f[10])::text, true);
  PERFORM set_config('request.jwt.claim.sub', f[10]::text, true);
  PERFORM public.fn_club_invite_claim('QRSTUVW', NULL, now());
  PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
  PERFORM set_config('request.jwt.claims', service, true); PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.profiles SET phone = '+13125550110', phone_verified = true, email_verified = true WHERE id = f[10];
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', j, 'role', 'authenticated', 'session_id', j)::text, true);
  PERFORM set_config('request.jwt.claim.sub', j::text, true);
  PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
  r := public.fn_ca_promo_referral_status(c);
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  IF w <> 18 OR r ->> 'closed' IS DISTINCT FROM 'bankroll_challenge' OR NOT (r ->> 'offered')::boolean OR r ->> 'claim' IS NOT NULL
     OR (SELECT status FROM public.ca_bankroll_challenge_entries WHERE user_id = j) <> 'active' THEN
    RAISE EXCEPTION 'VERIFY FAILED a reward reached a challenge run: wallet %, %', w, r; END IF;
  UPDATE public.ca_bankroll_challenge_entries SET status = 'ended', ended_reason = 'busted', ended_at = now() WHERE user_id = j;
  PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
  SELECT promo_wallet INTO w FROM public.union_wallets WHERE union_id = un;
  IF w <> 13 THEN RAISE EXCEPTION 'VERIFY FAILED the inviter opening the app did not pay a held reward: wallet %, %', w,
    public.fn_ca_promo_referral_status(c); END IF;
  IF auth.uid() IS DISTINCT FROM j OR public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'VERIFY FAILED the inviter was left with service rights'; END IF;

  -- Everything the books check at commit, checked now.
  SET CONSTRAINTS ALL IMMEDIATE;

  -- Books: one ledger leg, one receipt and one union debit per payment.
  SELECT count(*) INTO n FROM public.chip_ledger WHERE to_entity_id = i AND category = 'promo';
  SELECT count(*) INTO k FROM smarter_private.midway_referral_receipts WHERE inviter_id = i;
  IF n <> 5 OR k <> 5 OR (SELECT count(*) FROM public.union_wallet_transactions WHERE union_id = un AND wallet = 'promo_wallet' AND direction = 'debit') <> 6 THEN
    RAISE EXCEPTION 'VERIFY FAILED books: ledger %, receipts %', n, k; END IF;

  IF has_function_privilege('authenticated', 'smarter_private.midway_referral_pay(uuid)', 'execute')
     OR has_function_privilege('anon', 'public.fn_club_promo_ready(uuid)', 'execute')
     OR has_table_privilege('authenticated', 'smarter_private.midway_referral_receipts', 'select') THEN
    RAISE EXCEPTION 'VERIFY FAILED a player role can reach the payment internals'; END IF;

  RAISE EXCEPTION 'VERIFY PASSED email paid once, app open paid once, claim paid once, late invite paid once, held reward paid after the challenge; books hold at commit; shared device, reused phone, budget, limit, empty wallet and strangers refused';
END $verify$;
