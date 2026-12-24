-- Acts out the promo cashout rules on a scratch restore of the schema-only copy
-- (a plain local PostgreSQL 17), then undoes it all. Production and the hosted
-- copy refuse its fixtures on purpose: fn_ca_refuse_replica_money_write.
DO $verify$
DECLARE
  owner uuid := gen_random_uuid(); agent uuid := gen_random_uuid();
  newbie uuid := gen_random_uuid(); idle uuid := gen_random_uuid(); payer uuid := gen_random_uuid();
  club uuid := gen_random_uuid(); un uuid := gen_random_uuid(); u uuid;
  t_low uuid := gen_random_uuid(); t_high uuid := gen_random_uuid(); s_pay uuid := gen_random_uuid(); s_idle uuid := gen_random_uuid();
  g_new uuid := gen_random_uuid(); g_idle uuid := gen_random_uuid(); g_pay uuid := gen_random_uuid();
  v jsonb; before_total numeric; after_total numeric; n integer; msg text; hint text; stage text := 'fixtures';
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  SET LOCAL session_replication_role = replica;
  FOREACH u IN ARRAY ARRAY[owner, agent, newbie, idle, payer] LOOP
    INSERT INTO public.profiles (id, username, created_at)
    VALUES (u, 'v' || left(replace(u::text, '-', ''), 12),
            CASE WHEN u = newbie THEN now() - interval '2 days' ELSE now() - interval '90 days' END);
  END LOOP;
  INSERT INTO public.ca_chip_store_coverage (store, treatment, counted_by, notes)
  SELECT x, 'counted', 'verify', 'verify'
    FROM unnest(ARRAY['player_wallet', 'agent_wallet', 'escrow', 'union_wallet', 'promo_wallet']) x
  ON CONFLICT DO NOTHING;
  INSERT INTO public.ca_emergency_stops (path) VALUES ('cashout') ON CONFLICT DO NOTHING;
  INSERT INTO auth.sessions (id, user_id) VALUES (s_pay, payer), (s_idle, idle);
  INSERT INTO public.unions (id, name, owner_id, slug) VALUES (un, 'Verify', owner, 'verify-' || un);
  INSERT INTO public.union_wallets (union_id, promo_wallet) VALUES (un, 1000);
  INSERT INTO public.clubs (id, name, owner_id) VALUES (club, 'Verify', owner);
  INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance)
  VALUES (club, owner, 'owner', 'active', 0), (club, agent, 'agent', 'active', 0),
         (club, newbie, 'player', 'active', 472), (club, idle, 'player', 'active', 300),
         (club, payer, 'player', 'active', 900);
  INSERT INTO public.ca_promo_play_through_settings (id, multiplier, expiry_days, enforced_from)
  VALUES (true, 4, 30, now() - interval '120 days') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.ca_promo_play_through_grants
    (id, club_id, user_id, amount, remaining, multiplier, source_kind, source_ref, funded_from_type, funded_from_id,
     cycle_started_at, granted_at, expires_at, closed_at, close_reason)
  VALUES
    (g_new, club, newbie, 25, 25, 4, 'union_promo', 'v:' || g_new, 'union_wallet', un, now() - interval '2 days', now() - interval '2 days', now() + interval '28 days', NULL, NULL),
    (g_idle, club, idle, 25, 0, 4, 'union_promo', 'v:' || g_idle, 'union_wallet', un, now() - interval '80 days', now() - interval '80 days', now() - interval '50 days', now() - interval '50 days', 'expired'),
    (g_pay, club, payer, 25, 25, 4, 'union_promo', 'v:' || g_pay, 'union_wallet', un, now() - interval '20 days', now() - interval '20 days', now() + interval '10 days', NULL, NULL);
  INSERT INTO public.ca_promo_profit_gates (grant_id) VALUES (g_new), (g_idle), (g_pay) ON CONFLICT DO NOTHING;
  INSERT INTO public.ca_promo_profit_fee_phases (grant_id, source_kind, source_id, activated_at)
  VALUES (g_new, 'gift', g_new, now() - interval '2 days'), (g_idle, 'cash_win', g_idle, now() - interval '80 days'),
         (g_pay, 'gift', g_pay, now() - interval '20 days');
  INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
  VALUES (g_new, 'player_wallet', newbie, 25), (g_pay, 'player_wallet', payer, 25);
  INSERT INTO public.ca_promo_profit_custody (grant_id, club_id, user_id, kind, entity_id, amount)
  VALUES (g_new, club, newbie, 'player_wallet', newbie, 100), (g_idle, club, idle, 'player_wallet', idle, 120.55);
  INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, status, created_at)
  VALUES ('agent_wallet', agent, 'player_wallet', payer, 100, 'agent_send', club, 'posted', now() - interval '20 days'),
         ('club_treasury', club, 'player_wallet', newbie, 0.05, 'treasury_transfer', club, 'posted', now() - interval '1 day');
  INSERT INTO public.tables (id, club_id, name, small_blind, big_blind, status, game_type)
  VALUES (t_low, club, 'low', 0.25, 0.50, 'closed', 'cash'), (t_high, club, 'high', 1, 2, 'closed', 'cash');
  SET LOCAL session_replication_role = origin;

  stage := 'who is promo-only';
  IF NOT public.fn_ca_is_promo_only_player(club, newbie) THEN RAISE EXCEPTION 'VERIFY FAILED rakeback counted as a deposit'; END IF;
  IF public.fn_ca_is_promo_only_player(club, payer) THEN RAISE EXCEPTION 'VERIFY FAILED a depositor read as promo-only'; END IF;

  stage := '14 days';
  BEGIN
    PERFORM public.fn_ca_promo_cashout_eligibility_guard('hold', club, newbie, newbie, 50);
    RAISE EXCEPTION 'VERIFY FAILED a 2 day old promo account could cash out';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS hint = PG_EXCEPTION_HINT;
    IF hint <> 'cashier_promo_account_age_min' THEN RAISE EXCEPTION 'VERIFY FAILED wrong refusal %', hint; END IF;
  END;

  stage := '10x cap';
  PERFORM public.fn_ca_promo_cashout_eligibility_guard('hold', club, idle, idle, 250);
  BEGIN
    PERFORM public.fn_ca_promo_cashout_eligibility_guard('hold', club, idle, idle, 250.01);
    RAISE EXCEPTION 'VERIFY FAILED cashed out above 10x';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS hint = PG_EXCEPTION_HINT;
    IF hint <> 'cashier_promo_only_max_cap' THEN RAISE EXCEPTION 'VERIFY FAILED wrong refusal %', hint; END IF;
  END;
  PERFORM public.fn_ca_promo_cashout_eligibility_guard('hold', club, payer, payer, 900);

  stage := 'owner approval';
  PERFORM public.fn_ca_promo_cashout_eligibility_guard('approval', club, idle, owner, 100);
  PERFORM public.fn_ca_promo_cashout_eligibility_guard('approval', club, payer, agent, 100);
  BEGIN
    PERFORM public.fn_ca_promo_cashout_eligibility_guard('approval', club, idle, agent, 100);
    RAISE EXCEPTION 'VERIFY FAILED an agent approved a promo-only cashout';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  stage := 'full lock until requirements are met';
  IF public.fn_ca_promo_profit_locked_at(club, newbie, 'player_wallet', newbie) <> 100
  THEN RAISE EXCEPTION 'VERIFY FAILED locked winnings read as cashable'; END IF;

  stage := 'a depositor cashes out his own chips through the real door';
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', payer, 'role', 'authenticated', 'session_id', s_pay)::text, true);
  PERFORM set_config('request.jwt.claim.sub', payer::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.fn_cashier_cashout_transition('hold', club, NULL, 100, payer, gen_random_uuid());
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  IF NOT EXISTS (SELECT 1 FROM public.cashout_requests WHERE player_id = payer AND status = 'pending' AND amount = 100)
  THEN RAISE EXCEPTION 'VERIFY FAILED the depositor has no pending cashout'; END IF;
  stage := 'a promo-only player cashes out nothing through the real door';
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', idle, 'role', 'authenticated', 'session_id', s_idle)::text, true);
  PERFORM set_config('request.jwt.claim.sub', idle::text, true);
  BEGIN
    PERFORM public.fn_cashier_cashout_transition('hold', club, NULL, 50, idle, gen_random_uuid());
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'VERIFY FAILED a promo-only player cashed out before paying the fees';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT, hint = PG_EXCEPTION_HINT;
    IF hint <> 'promo_play_through_locked' THEN RAISE EXCEPTION '%', msg; END IF;
  END;
  SET CONSTRAINTS ALL DEFERRED;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  stage := 'stake cap';
  PERFORM public.fn_ca_promo_assert_stake_cap(club, newbie, t_low);
  PERFORM public.fn_ca_promo_assert_stake_cap(club, payer, t_high);
  BEGIN
    PERFORM public.fn_ca_promo_assert_stake_cap(club, newbie, t_high);
    RAISE EXCEPTION 'VERIFY FAILED a locked promo-only player sat above 0.25/0.50';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT, hint = PG_EXCEPTION_HINT;
    IF hint <> 'promo_only_stake_cap' THEN RAISE EXCEPTION '%', msg; END IF;
  END;

  stage := 'heater alert';
  UPDATE public.ca_promo_only_policy SET profit_inactivity_counts_from = now() WHERE id;
  n := public.fn_ca_promo_only_heater_scan(25);
  IF NOT EXISTS (SELECT 1 FROM public.notifications WHERE user_id = owner AND type = 'promo_heater_alert' AND data ->> 'player_id' = newbie::text)
  THEN RAISE EXCEPTION 'VERIFY FAILED no heater alert (% sent)', n; END IF;
  IF public.fn_ca_promo_only_heater_scan(25) <> 0 THEN RAISE EXCEPTION 'VERIFY FAILED the heater alert repeated'; END IF;

  stage := 'expiry waits 30 days from launch';
  v := public.fn_ca_promo_expire_inactive_profits(1);
  IF v ->> 'reason' IS DISTINCT FROM 'not_due' THEN RAISE EXCEPTION 'VERIFY FAILED expiry ran early %', v; END IF;

  stage := 'expiry returns the chips';
  UPDATE public.ca_promo_only_policy SET profit_inactivity_counts_from = now() - interval '31 days' WHERE id;
  SELECT (SELECT chip_balance FROM public.club_members WHERE club_id = club AND user_id = idle)
       + (SELECT promo_wallet FROM public.union_wallets WHERE union_id = un) INTO before_total;
  v := public.fn_ca_promo_expire_inactive_profits(1);
  SET CONSTRAINTS ALL IMMEDIATE;
  IF (v ->> 'returned')::numeric IS DISTINCT FROM 120.55 THEN RAISE EXCEPTION 'VERIFY FAILED expiry returned %', v; END IF;
  SELECT (SELECT chip_balance FROM public.club_members WHERE club_id = club AND user_id = idle)
       + (SELECT promo_wallet FROM public.union_wallets WHERE union_id = un) INTO after_total;
  IF after_total <> before_total THEN RAISE EXCEPTION 'VERIFY FAILED chips changed % to %', before_total, after_total; END IF;
  IF (SELECT chip_balance FROM public.club_members WHERE club_id = club AND user_id = idle) <> 179.45
  THEN RAISE EXCEPTION 'VERIFY FAILED the winnings stayed in the wallet'; END IF;
  IF (SELECT sum(amount) FROM public.ca_promo_profit_custody WHERE grant_id = g_idle) <> 0
  THEN RAISE EXCEPTION 'VERIFY FAILED the lock outlived its chips'; END IF;
  SELECT count(*) INTO n FROM public.chip_ledger WHERE from_entity_id = idle AND amount = 120.55;
  IF n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED % ledger legs, expected 1', n; END IF;
  v := public.fn_ca_promo_expire_inactive_profits(1);
  IF v ->> 'reason' IS DISTINCT FROM 'nobody_idle' THEN RAISE EXCEPTION 'VERIFY FAILED expiry ran twice or hit an active player %', v; END IF;

  RAISE EXCEPTION 'VERIFY PASSED age, cap, approval, lock, stakes, heater and expiry';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
  IF msg LIKE 'VERIFY %' THEN RAISE; END IF;
  RAISE EXCEPTION 'VERIFY ERROR at %: % %', stage, SQLSTATE, msg;
END $verify$;
