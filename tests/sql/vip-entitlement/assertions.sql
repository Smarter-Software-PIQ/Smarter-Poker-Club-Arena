-- Run after the two fixtures and the two migrations. Every check prints
-- "ok <what>"; the test counts them.
\set ON_ERROR_STOP on
SET client_min_messages = notice;

CREATE FUNCTION pg_temp.as_engine() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.role', 'service_role', false),
         set_config('request.jwt.claim.sub', '', false),
         set_config('request.jwt.claims', '{"role":"service_role"}', false); $$;
CREATE FUNCTION pg_temp.as_player(p uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.role', 'authenticated', false),
         set_config('request.jwt.claim.sub', p::text, false),
         set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',p)::text, false); $$;
CREATE FUNCTION pg_temp.player(n integer, dev integer DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE u uuid := ('aaaaaaaa-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
BEGIN
  INSERT INTO public.profiles (id, diamonds) VALUES (u, 100);
  INSERT INTO public.anti_cheat_device_sightings (user_id, device_id)
  VALUES (u, 'dddddddd-0000-0000-0000-' || lpad(COALESCE(dev, n)::text, 12, '0'));
  RETURN u;
END $$;
CREATE FUNCTION pg_temp.sit(p uuid, t timestamptz DEFAULT now()) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.table_seats (table_id, user_id, joined_at) VALUES (gen_random_uuid(), p, t); $$;
CREATE FUNCTION pg_temp.state(p uuid, t timestamptz DEFAULT now()) RETURNS text LANGUAGE sql AS $$
  SELECT state FROM public.fn_vip_entitlement(p, t); $$;
CREATE FUNCTION pg_temp.why(p uuid) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM public.fn_vip_trial_window(p); $$;
CREATE FUNCTION pg_temp.used(p uuid, f text, k text, n integer) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.vip_feature_usage_monthly (user_id, feature, month, usage_count) VALUES (p, f, k, n)
  ON CONFLICT (user_id, feature, month) DO UPDATE SET usage_count = EXCLUDED.usage_count; $$;

DO $$
DECLARE
  opened timestamptz; t0 timestamptz; a uuid; b uuid; c uuid; r jsonb; e record; m record; req uuid; n integer;
BEGIN
  PERFORM pg_temp.as_engine();

  -- Off at install: seats are taken, and nobody's week starts.
  a := pg_temp.player(1);
  ASSERT (SELECT opened_at IS NULL FROM public.vip_trial_program);
  PERFORM pg_temp.sit(a, now() - interval '1 hour');
  ASSERT pg_temp.state(a) = 'none' AND pg_temp.why(a) = 'not_open', pg_temp.why(a);
  ASSERT NOT public.fn_vip_trial_record(a);
  SELECT * INTO e FROM public.fn_time_bank_allowance_v2(ARRAY[a]);
  ASSERT e.vip_seconds_remaining = 0, row_to_json(e)::text;
  r := public.fn_consume_rabbit_hunt_v2(a, gen_random_uuid());
  ASSERT r->>'source' = 'diamonds' AND (r->>'diamonds_spent')::int = 5, r::text;
  ASSERT NOT EXISTS (SELECT 1 FROM public.vip_trials) AND NOT EXISTS (SELECT 1 FROM public.vip_trial_identities);
  RAISE NOTICE 'ok with the switch off a seated player has no week and pays as before';

  -- A pass does not wait for the switch.
  INSERT INTO public.premium_feature_access (user_id, feature_key, expires_at, diamonds_spent)
  VALUES (a, 'daily_unlock_all', now() + interval '1 hour', 150);
  ASSERT pg_temp.state(a) = 'pass';
  DELETE FROM public.premium_feature_access;
  RAISE NOTICE 'ok a pass works with the switch off';

  -- Turned on once, now, whatever is asked; the seat already taken does not count.
  opened := public.fn_vip_trial_open();
  ASSERT opened = now() AND public.fn_vip_trial_open() = opened;
  ASSERT pg_temp.state(a) = 'none' AND pg_temp.why(a) = 'not_started', pg_temp.why(a);
  PERFORM pg_temp.sit(a, opened);
  ASSERT pg_temp.why(a) = 'not_started';
  PERFORM pg_temp.sit(a, opened + interval '1 microsecond');
  ASSERT (SELECT status = 'started' AND started_at = opened + interval '1 microsecond' FROM public.fn_vip_trial_window(a));
  ASSERT NOT has_function_privilege('service_role', 'public.fn_vip_trial_open()', 'execute')
     AND NOT has_table_privilege('service_role', 'public.vip_trial_program', 'update');
  DELETE FROM public.fixture_diamond_charges;
  DELETE FROM public.digital_purchase_receipts;
  RAISE NOTICE 'ok the switch turns on once and only a later seat starts a week';

  UPDATE public.vip_trial_program SET opened_at = now() - interval '60 days';
  DELETE FROM public.table_seats;

  -- The first seat, exactly seven days, once.
  t0 := now() - interval '2 days';
  PERFORM pg_temp.sit(a, t0);
  ASSERT pg_temp.state(a) = 'trial';
  SELECT * INTO e FROM public.fn_vip_entitlement(a);
  ASSERT NOT e.is_vip AND e.starts_at = t0 AND e.ends_at = t0 + interval '168 hours'
     AND e.allowances = '{"rabbit_hunt":125,"time_bank_seconds":1000,"throwable":125}'::jsonb, row_to_json(e)::text;
  ASSERT pg_temp.state(a, t0) = 'trial'
     AND pg_temp.state(a, t0 - interval '1 microsecond') = 'none'
     AND pg_temp.state(a, t0 + interval '168 hours' - interval '1 microsecond') = 'trial'
     AND pg_temp.state(a, t0 + interval '168 hours') = 'none';
  RAISE NOTICE 'ok the week is seven days from the first seat to the microsecond';

  ASSERT NOT EXISTS (SELECT 1 FROM public.vip_trials);
  ASSERT public.fn_vip_trial_record(a) AND public.fn_vip_trial_record(a);
  PERFORM pg_temp.sit(a, now() - interval '1 day');
  DELETE FROM public.table_seats WHERE user_id = a AND joined_at = t0;
  ASSERT (SELECT count(*) = 1 AND min(started_at) = t0 FROM public.vip_trials WHERE user_id = a);
  ASSERT (SELECT starts_at = t0 FROM public.fn_vip_entitlement(a));
  ASSERT (SELECT count(*) FROM public.vip_trial_identities WHERE user_id = a) = 1;
  RAISE NOTICE 'ok the week is recorded once, and a later seat or a cleared chair cannot move it';

  ASSERT (e.features->>'player_hud')::boolean AND (e.features->>'all_in_squeeze')::boolean
     AND (e.features->>'vip_crest')::boolean AND NOT (e.features->>'membership_value')::boolean;
  ASSERT (SELECT is_vip IS NULL AND vip_tier IS NULL AND vip_expires_at IS NULL AND diamonds = 100
            FROM public.profiles WHERE id = a);
  ASSERT NOT EXISTS (SELECT 1 FROM public.vip_subscriptions) AND NOT EXISTS (SELECT 1 FROM public.theme_asset_unlocks)
     AND NOT EXISTS (SELECT 1 FROM public.feature_purchases);
  RAISE NOTICE 'ok the week gives no VIP flag, subscription, Diamond or kept cosmetic';

  -- One a person.
  b := pg_temp.player(2, 1);
  PERFORM pg_temp.sit(b);
  ASSERT pg_temp.state(b) = 'none' AND pg_temp.why(b) = 'person_had_trial';
  ASSERT NOT public.fn_vip_trial_record(b);
  DELETE FROM public.profiles WHERE id = a;
  DELETE FROM public.anti_cheat_device_sightings WHERE user_id = a;
  ASSERT pg_temp.why(b) = 'person_had_trial';
  RAISE NOTICE 'ok a second account on the device is refused, even after the first account is gone';

  a := pg_temp.player(3); b := pg_temp.player(4);
  UPDATE public.profiles SET phone = '+1 (555) 010-0003', phone_verified = true WHERE id = a;
  INSERT INTO public.ca_signup_promo_verified_phones (user_id, phone_hash)
  VALUES (b, encode(sha256(convert_to('signup-phone:15550100003', 'UTF8')), 'hex'));
  PERFORM pg_temp.sit(b, now() - interval '3 hours');
  PERFORM pg_temp.sit(a, now() - interval '1 hour');
  ASSERT pg_temp.state(b) = 'trial' AND pg_temp.why(a) = 'person_had_trial', pg_temp.why(a);
  RAISE NOTICE 'ok two accounts on one verified phone get one week, the first to sit, before anything is recorded';
  ASSERT NOT public.fn_vip_trial_record(a) AND public.fn_vip_trial_record(b);
  ASSERT (SELECT count(*) FROM public.vip_trials WHERE user_id IN (a, b)) = 1;
  RAISE NOTICE 'ok only the account that owns the week can record it';

  a := pg_temp.player(5);
  UPDATE public.profiles SET phone = '555', phone_verified = false WHERE id = a;
  DELETE FROM public.anti_cheat_device_sightings WHERE user_id = a;
  PERFORM pg_temp.sit(a, now() - interval '1 hour');
  ASSERT pg_temp.state(a) = 'none' AND pg_temp.why(a) = 'identity_unknown';
  INSERT INTO public.anti_cheat_device_sightings VALUES (a, 'dddddddd-0000-0000-0000-000000000005');
  ASSERT (SELECT state = 'trial' AND starts_at = now() - interval '1 hour' FROM public.fn_vip_entitlement(a));
  RAISE NOTICE 'ok an account nobody can identify waits, and its week still counts from the first seat';

  -- Never for anyone who has held VIP.
  a := pg_temp.player(6);
  UPDATE public.profiles SET is_vip = false, vip_expires_at = now() - interval '40 days' WHERE id = a;
  PERFORM pg_temp.sit(a);
  ASSERT pg_temp.state(a) = 'none' AND pg_temp.why(a) = 'had_vip';
  b := pg_temp.player(7, 6);
  PERFORM pg_temp.sit(b);
  ASSERT pg_temp.state(b) = 'none' AND pg_temp.why(b) = 'person_had_vip';
  c := pg_temp.player(8);
  INSERT INTO public.vip_paid_invoice_terms VALUES ('in_1', c);
  PERFORM pg_temp.sit(c);
  ASSERT pg_temp.why(c) = 'had_vip';
  UPDATE public.profiles SET is_vip = true, vip_tier = 'monthly' WHERE id = a;
  ASSERT pg_temp.state(a) = 'none';
  RAISE NOTICE 'ok a lapsed VIP, their other account and a past payer get no week, and an expired VIP is not a VIP';

  -- VIP, Lifetime, a Horse.
  a := pg_temp.player(9);
  UPDATE public.profiles SET is_vip = true, vip_tier = 'monthly', vip_expires_at = now() + interval '9 days' WHERE id = a;
  ASSERT (SELECT state = 'vip' AND is_vip AND ends_at = now() + interval '9 days'
             AND (allowances->>'rabbit_hunt')::int = 500 AND (features->>'membership_value')::boolean
            FROM public.fn_vip_entitlement(a));
  ASSERT pg_temp.state(a, now() + interval '9 days') = 'none';
  b := pg_temp.player(10);
  UPDATE public.profiles SET is_horse = true, is_vip = true, vip_tier = 'lifetime', vip_expires_at = '2099-12-31' WHERE id = b;
  PERFORM pg_temp.sit(b);
  SELECT * INTO m FROM public.fn_vip_entitlement_meter(b, 'rabbit_hunt');
  ASSERT m.state = 'lifetime' AND m.unlimited AND m.entitled AND m.allowance IS NULL, row_to_json(m)::text;
  ASSERT pg_temp.why(b) = 'had_vip';
  RAISE NOTICE 'ok VIP ends at its own minute, and a Horse is a Lifetime member with no week to start';

  -- Rabbit hunts to the limit, then charged; the month is not touched.
  a := pg_temp.player(20);
  PERFORM pg_temp.sit(a, now() - interval '1 hour');
  PERFORM pg_temp.used(a, 'rabbit_hunt', 'trial', 124);
  PERFORM pg_temp.as_player(a);
  r := public.fn_rabbit_hunt_charge_preview();
  ASSERT r->>'source' = 'vip_allowance' AND (r->>'vip_remaining')::int = 1
     AND r->>'is_vip' = 'false' AND r->>'entitlement' = 'trial', r::text;
  PERFORM pg_temp.as_engine();
  req := gen_random_uuid();
  r := public.fn_consume_rabbit_hunt_v2(a, req);
  ASSERT r->>'source' = 'vip_trial' AND (r->>'vip_used')::int = 125 AND (r->>'vip_remaining')::int = 0, r::text;
  r := public.fn_consume_rabbit_hunt_v2(a, req);
  ASSERT (r->>'idempotent')::boolean AND NOT (r->>'consumed')::boolean, r::text;
  ASSERT (SELECT usage_count FROM public.vip_feature_usage_monthly WHERE user_id = a AND month = 'trial') = 125;
  ASSERT NOT EXISTS (SELECT 1 FROM public.fixture_diamond_charges);
  RAISE NOTICE 'ok the 125th rabbit hunt is free and a replay takes nothing';
  r := public.fn_consume_rabbit_hunt_v2(a, gen_random_uuid());
  ASSERT r->>'source' = 'diamonds' AND (r->>'diamonds_spent')::int = 5, r::text;
  ASSERT NOT EXISTS (SELECT 1 FROM public.vip_feature_usage_monthly WHERE user_id = a AND month = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'));
  ASSERT EXISTS (SELECT 1 FROM public.vip_trials WHERE user_id = a);
  RAISE NOTICE 'ok the 126th is charged, and the week is recorded by the first use';

  -- Time banks.
  SELECT * INTO e FROM public.fn_time_bank_allowance_v2(ARRAY[a]);
  ASSERT NOT e.is_vip AND NOT e.is_lifetime AND e.vip_seconds_remaining = 1000 AND e.extra_seconds = 1000, row_to_json(e)::text;
  SELECT * INTO e FROM public.fn_time_bank_allowance(ARRAY[a]);
  ASSERT e.vip_seconds_remaining = 1000 AND e.extra_seconds = 1000, row_to_json(e)::text;
  PERFORM pg_temp.used(a, 'time_bank_seconds', 'trial', 990);
  req := gen_random_uuid();
  r := public.fn_consume_time_bank(a, 20, req);
  ASSERT (r->>'consumed_vip_seconds')::int = 10 AND (r->>'shortfall_seconds')::int = 10, r::text;
  r := public.fn_consume_time_bank(a, 20, req);
  ASSERT (r->>'idempotent_replay')::boolean, r::text;
  r := public.fn_consume_time_bank(a, 20, gen_random_uuid());
  ASSERT (r->>'consumed_vip_seconds')::int = 0 AND (r->>'shortfall_seconds')::int = 20, r::text;
  RAISE NOTICE 'ok time banks end at exactly 1000 seconds and a replay takes nothing';

  -- The engine's read writes the week down.
  b := pg_temp.player(21);
  PERFORM pg_temp.sit(b, now() - interval '1 minute');
  PERFORM * FROM public.fn_time_bank_allowance_v2(ARRAY[a, b]);
  ASSERT EXISTS (SELECT 1 FROM public.vip_trials WHERE user_id = b);
  RAISE NOTICE 'ok the first hand records the week';

  -- Throwables count from the first seat, across a month end.
  INSERT INTO public.throw_usage (user_id, throwable_id, created_at)
  SELECT a, 'tomato', now() - interval '2 hours' FROM generate_series(1, 40);
  INSERT INTO public.throw_usage (user_id, throwable_id, created_at)
  SELECT a, 'tomato', now() - interval '30 minutes' FROM generate_series(1, 124);
  PERFORM pg_temp.as_player(a);
  r := public.fn_use_throwable_v2('tomato', gen_random_uuid());
  ASSERT r->>'source' = 'vip_trial' AND (r->>'free_remaining')::int = 0, r::text;
  UPDATE public.throw_usage SET created_at = now() - interval '10 minutes' WHERE created_at > now() - interval '1 minute';
  r := public.fn_use_throwable_v2('tomato', gen_random_uuid());
  ASSERT (r->>'paid')::boolean AND (r->>'diamonds_spent')::int = 1, r::text;
  RAISE NOTICE 'ok the 125th throwable of the week is free and the 126th costs 1 Diamond';

  -- The reveal door counts on the week, not on the month.
  INSERT INTO public.rabbit_hunt_offers (table_id, hand_number, cards) VALUES (b, 1, '["As"]');
  INSERT INTO public.table_seats (table_id, user_id, joined_at) VALUES (b, b, now());
  PERFORM pg_temp.as_player(b);
  r := public.fn_reveal_rabbit_hunt(b, 1);
  ASSERT (r->>'charged')::int = 0 AND (r->>'free_remaining')::int = 124, r::text;
  ASSERT (SELECT usage_count FROM public.vip_feature_usage_monthly WHERE user_id = b AND month = 'trial') = 1;
  RAISE NOTICE 'ok the reveal door spends the week';

  -- Session features: included, never sold; a design is lent, and may be bought.
  DELETE FROM public.fixture_diamond_charges;
  r := public.fn_purchase_feature_v2(b, 'show_stack_bb', gen_random_uuid());
  ASSERT (r->>'included')::boolean AND (r->>'cost')::int = 0 AND r->>'source' = 'vip_trial', r::text;
  ASSERT NOT EXISTS (SELECT 1 FROM public.fixture_diamond_charges) AND NOT EXISTS (SELECT 1 FROM public.feature_purchases WHERE user_id = b);
  RAISE NOTICE 'ok a session feature is included in the week and not sold';
  ASSERT public.sp_theme_asset_is_owned(b, 'table_id', 'vip_felt');
  r := public.fn_purchase_feature_v2(b, 'studio:table_id:vip_felt', gen_random_uuid());
  ASSERT (r->>'success')::boolean AND (r->>'cost')::int = 75, r::text;
  UPDATE public.vip_trials SET started_at = now() - interval '8 days', ends_at = now() - interval '1 day' WHERE user_id = b;
  ASSERT NOT public.sp_theme_asset_is_owned(b, 'table_id', 'vip_felt');
  r := public.fn_purchase_feature_v2(b, 'show_stack_bb', gen_random_uuid());
  ASSERT (r->>'cost')::int = 5 AND (r->>'granted')::boolean, r::text;
  RAISE NOTICE 'ok a premium felt is lent for the week, can still be bought, and is gone after it';
  UPDATE public.profiles SET is_vip = true, vip_tier = 'monthly', vip_expires_at = now() + interval '9 days' WHERE id = b;
  r := public.fn_purchase_feature_v2(b, 'offline_protection', gen_random_uuid());
  ASSERT (r->>'included')::boolean AND r->>'source' = 'vip_monthly', r::text;
  r := public.fn_purchase_feature_v2(b, 'rabbit_hunt', gen_random_uuid());
  ASSERT (r->>'cost')::int = 5, r::text;
  RAISE NOTICE 'ok a VIP is not sold what the card includes, and may still top up';

  -- After the week a player is a player without VIP.
  a := pg_temp.player(30);
  PERFORM pg_temp.sit(a, now() - interval '8 days');
  PERFORM pg_temp.as_player(a);
  r := public.fn_my_vip_entitlement();
  ASSERT r->>'user_id' = a::text AND r->>'state' = 'none' AND r->'trial'->>'status' = 'ended'
     AND (r->'allowances'->'rabbit_hunt'->>'remaining')::int = 0, r::text;
  PERFORM pg_temp.as_engine();
  r := public.fn_consume_rabbit_hunt_v2(a, gen_random_uuid());
  ASSERT r->>'source' = 'diamonds', r::text;
  RAISE NOTICE 'ok after the week the player is told it ended and pays';

  -- Passes.
  INSERT INTO public.premium_feature_access (user_id, feature_key, expires_at, diamonds_spent)
  VALUES (a, 'bankroll_pro', now() + interval '24 hours', 25);
  ASSERT pg_temp.state(a) = 'none';
  INSERT INTO public.premium_feature_access (user_id, feature_key, expires_at, diamonds_spent)
  VALUES (a, 'daily_unlock_all', now() + interval '24 hours', 150);
  SELECT * INTO e FROM public.fn_vip_entitlement(a);
  ASSERT e.state = 'pass' AND NOT e.is_vip AND e.ends_at = now() + interval '24 hours'
     AND (e.features->>'player_hud')::boolean AND NOT (e.features->>'vip_crest')::boolean
     AND NOT (e.features->>'double_daily_diamonds')::boolean AND NOT (e.features->>'membership_value')::boolean, row_to_json(e)::text;
  ASSERT pg_temp.state(a, now() + interval '24 hours') = 'none';
  r := public.fn_consume_rabbit_hunt_v2(a, gen_random_uuid());
  ASSERT r->>'source' = 'vip_pass' AND (r->>'vip_remaining')::int = 499, r::text;
  RAISE NOTICE 'ok the all-access pass opens the table and a single-feature pass does not';
  b := pg_temp.player(31);
  PERFORM pg_temp.sit(b, now() - interval '1 day');
  INSERT INTO public.premium_feature_access (user_id, feature_key, expires_at, diamonds_spent)
  VALUES (b, 'daily_unlock_all', now() + interval '24 hours', 150);
  r := public.fn_consume_rabbit_hunt_v2(b, gen_random_uuid());
  ASSERT r->>'source' = 'vip_pass' AND pg_temp.state(b) = 'trial', r::text;
  ASSERT (SELECT m2.used = 0 AND m2.allowance = 125 FROM public.fn_vip_entitlement_meter(b, 'rabbit_hunt', now() + interval '25 hours') m2);
  RAISE NOTICE 'ok a pass bought during the week is spent first and the week keeps its count';

  -- Who may ask.
  ASSERT has_function_privilege('authenticated', 'public.fn_my_vip_entitlement()', 'execute')
     AND NOT has_function_privilege('anon', 'public.fn_my_vip_entitlement()', 'execute')
     AND NOT has_function_privilege('authenticated', 'public.fn_vip_entitlement(uuid,timestamptz)', 'execute')
     AND NOT has_function_privilege('authenticated', 'public.fn_vip_entitlement_report(uuid)', 'execute')
     AND NOT has_function_privilege('authenticated', 'public.fn_vip_trial_record(uuid)', 'execute')
     AND NOT has_table_privilege('service_role', 'public.vip_trials', 'insert');
  PERFORM pg_temp.as_player(gen_random_uuid());
  ASSERT public.fn_my_vip_entitlement() = '{"state":"signed_out"}'::jsonb;
  RAISE NOTICE 'ok a player can ask only about themselves';
END $$;

-- The seat and the week are strangers.
DO $$
DECLARE a uuid := pg_temp.player(40); e record;
BEGIN
  PERFORM pg_temp.as_engine();
  ASSERT NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.table_seats'::regclass AND NOT tgisinternal);
  CREATE FUNCTION public.fixture_refuse() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''the trial table is broken''; END';
  CREATE TRIGGER fixture_refuse BEFORE INSERT ON public.vip_trials FOR EACH ROW EXECUTE FUNCTION public.fixture_refuse();
  PERFORM pg_temp.sit(a, now());
  SELECT * INTO e FROM public.fn_time_bank_allowance_v2(ARRAY[a]);
  ASSERT e.vip_seconds_remaining = 1000, row_to_json(e)::text;
  ASSERT pg_temp.state(a) = 'trial' AND EXISTS (SELECT 1 FROM public.table_seats WHERE user_id = a);
  ASSERT NOT EXISTS (SELECT 1 FROM public.vip_trials WHERE user_id = a)
     AND NOT EXISTS (SELECT 1 FROM public.vip_trial_identities WHERE user_id = a);
  DROP TRIGGER fixture_refuse ON public.vip_trials;
  ASSERT public.fn_vip_trial_record(a);
  ASSERT NOT EXISTS (SELECT 1 FROM pg_locks l WHERE l.pid = pg_backend_pid() AND l.relation = 'public.table_seats'::regclass
                      AND l.mode NOT IN ('AccessShareLock', 'RowExclusiveLock'));
  RAISE NOTICE 'ok with the trial table refusing every row, the seat stands and the week is still honoured';
END $$;

-- Left for the two-connection checks of the test: a and b on one device, both
-- seated, and c with one rabbit hunt of the week left.
DO $$
DECLARE a uuid := pg_temp.player(50); b uuid := pg_temp.player(51, 50); c uuid := pg_temp.player(52);
BEGIN
  PERFORM pg_temp.sit(a, now() - interval '2 minutes');
  PERFORM pg_temp.sit(b, now() - interval '1 minute');
  PERFORM pg_temp.sit(c, now() - interval '1 minute');
  PERFORM pg_temp.used(c, 'rabbit_hunt', 'trial', 124);
END $$;
