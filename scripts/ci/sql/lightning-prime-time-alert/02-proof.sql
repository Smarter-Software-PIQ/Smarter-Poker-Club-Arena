-- Plays one Lightning prime-time evening against 20261219003307 with fixed
-- instants. Each block RAISEs on a broken promise and NOTICEs "Tn PASS".
INSERT INTO public.lightning_prime_time_alert_prefs(user_id, enabled) VALUES
  ('00000000-0000-0000-0000-000000000002', true),
  ('00000000-0000-0000-0000-000000000006', false);

CREATE FUNCTION pg_temp.at(p text) RETURNS timestamptz LANGUAGE sql AS
$$ SELECT (p::timestamp) AT TIME ZONE 'America/Chicago' $$;
CREATE FUNCTION pg_temp.called(p_day date) RETURNS uuid[] LANGUAGE sql AS
$$ SELECT coalesce(array_agg(user_id ORDER BY user_id), '{}') FROM public.lightning_prime_time_alerts WHERE alert_date = p_day $$;

DO $$
DECLARE r jsonb;
BEGIN
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 16:54:59'));
  IF r ->> 'outcome' <> 'not_due' OR (SELECT count(*) FROM public.notifications) <> 0 THEN
    RAISE EXCEPTION 'T1 16:54:59 is not the window: %', r; END IF;
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 12:00'));
  IF r ->> 'outcome' <> 'not_due' THEN RAISE EXCEPTION 'T1 noon sent: %', r; END IF;
  RAISE NOTICE 'T1 PASS before 16:55 Chicago nothing is sent';
END $$;

DO $$
DECLARE r jsonb;
BEGIN
  UPDATE public.cash_games SET cluster_mode = 'classic';
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 16:55'));
  IF r ->> 'outcome' <> 'no_game_running' OR (SELECT count(*) FROM public.notifications) <> 0
     OR (SELECT count(*) FROM public.lightning_prime_time_alerts) <> 0 THEN
    RAISE EXCEPTION 'T2 a game not yet Lightning was announced: %', r; END IF;
  UPDATE public.cash_games SET cluster_mode = 'lightning';
  UPDATE public.census_stub SET live_tables = 0;
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 16:55'));
  IF r ->> 'outcome' <> 'no_game_running' OR (SELECT count(*) FROM public.notifications) <> 0 THEN
    RAISE EXCEPTION 'T2 a game with no live table was announced: %', r; END IF;
  UPDATE public.census_stub SET live_tables = 3;
  UPDATE public.cash_games SET lightning_enabled = false;
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 16:55'));
  IF r ->> 'outcome' <> 'no_game_running' THEN RAISE EXCEPTION 'T2 Lightning off was announced: %', r; END IF;
  UPDATE public.cash_games SET lightning_enabled = true;
  RAISE NOTICE 'T2 PASS a game that is not actually running is never announced, and no one is marked called';
END $$;

DO $$
DECLARE r jsonb;
BEGIN
  UPDATE public.cash_lightning_prime_time SET enabled = false;
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 16:55'));
  IF r ->> 'outcome' <> 'not_due' THEN RAISE EXCEPTION 'T3 a disabled window sent: %', r; END IF;
  UPDATE public.cash_lightning_prime_time SET enabled = true;
  RAISE NOTICE 'T3 PASS with the prime-time rule off nothing is due';
END $$;

DO $$
DECLARE r jsonb; n record;
BEGIN
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 16:55'));
  IF r ->> 'outcome' <> 'sent' OR (r ->> 'sent')::int <> 2 THEN RAISE EXCEPTION 'T4 expected 2 sent: %', r; END IF;
  IF pg_temp.called('2026-12-18') <> ARRAY['00000000-0000-0000-0000-000000000001',
                                            '00000000-0000-0000-0000-000000000002']::uuid[] THEN
    RAISE EXCEPTION 'T4 the call list is wrong: %', pg_temp.called('2026-12-18'); END IF;
  IF (SELECT array_agg(user_id ORDER BY user_id) FROM public.notifications)
     <> pg_temp.called('2026-12-18') THEN RAISE EXCEPTION 'T4 notifications differ from the ledger'; END IF;
  FOR n IN SELECT * FROM public.notifications LOOP
    IF n.type <> 'venue_alert' OR n.title <> 'Lightning Prime Time Is Live'
       OR n.message <> 'NLH 1/2 Lightning: 17 Playing On 3 Tables. PLO4 .25/.50 Lightning: 15 Playing On 3 Tables. Tap To Join.'
       OR n.link <> '/hub/club-arena/clubs/a0000000-0000-0000-0000-0000000000c1'
       OR n.data ->> 'source' <> 'lightning_prime_time' OR n.data ->> 'alert_date' <> '2026-12-18'
       OR position('$' IN n.message) > 0 THEN
      RAISE EXCEPTION 'T4 notification content: %', row_to_json(n); END IF;
  END LOOP;
  RAISE NOTICE 'T4 PASS 16:55 calls exactly the real players who played or opted in, with the live counts';
  RAISE NOTICE 'T4 PASS never a Horse, a deleted account, the owner, an opt-out, Venue Alerts off, a player already in the pool, another union or a departed member';
END $$;

DO $$
DECLARE r jsonb;
BEGIN
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 17:00'));
  IF (r ->> 'sent')::int <> 0 THEN RAISE EXCEPTION 'T5 a retry sent again: %', r; END IF;
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 17:25'));
  IF (r ->> 'sent')::int <> 0 THEN RAISE EXCEPTION 'T5 a later tick sent again: %', r; END IF;
  IF (SELECT count(*) FROM public.notifications) <> 2 THEN RAISE EXCEPTION 'T5 double send'; END IF;
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 17:30'));
  IF r ->> 'outcome' <> 'not_due' THEN RAISE EXCEPTION 'T5 17:30 is still due: %', r; END IF;
  RAISE NOTICE 'T5 PASS a retry or a later tick never calls anyone twice; the window closes at 17:30';
END $$;

DO $$
DECLARE r jsonb;
BEGIN
  -- A late opt-in on the same day is called by the next tick, once.
  INSERT INTO public.lightning_prime_time_alert_prefs(user_id, enabled)
  VALUES ('00000000-0000-0000-0000-000000000008', true);
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-18 17:05'));
  IF (r ->> 'sent')::int <> 1 THEN RAISE EXCEPTION 'T6 the late opt-in was not called: %', r; END IF;
  -- The next day calls everyone eligible again: once a day, not once ever.
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-19 16:55'));
  IF (r ->> 'sent')::int <> 3 OR r ->> 'alert_date' <> '2026-12-19' THEN
    RAISE EXCEPTION 'T6 the next day: %', r; END IF;
  RAISE NOTICE 'T6 PASS once per player per Chicago day, and again the next day';
END $$;

DO $$
DECLARE r jsonb; ok boolean := false;
BEGIN
  -- Daylight saving: 16:55 CDT is 21:55 UTC, inside the */5 21-23 UTC timer.
  r := public.fn_lightning_prime_time_alert_due(pg_temp.at('2026-07-01 16:55'));
  IF NOT (r ->> 'due')::boolean OR extract(hour FROM pg_temp.at('2026-07-01 16:55') AT TIME ZONE 'UTC') <> 21 THEN
    RAISE EXCEPTION 'T7 CDT: %', r; END IF;
  IF extract(hour FROM pg_temp.at('2026-12-18 16:55') AT TIME ZONE 'UTC') <> 22 THEN RAISE EXCEPTION 'T7 CST'; END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-prime-time-live-alert-5m'
                  AND schedule = '*/5 21-23 * * *'
                  AND command = 'SELECT public.fn_lightning_prime_time_alert_send()') THEN
    RAISE EXCEPTION 'T7 the timer is not scheduled'; END IF;
  RAISE NOTICE 'T7 PASS the timer reaches 16:55 Chicago in both CST and CDT';
END $$;

DO $$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-20 16:55'));
    RAISE EXCEPTION 'T8 a browser ran the alert';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'service role required' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claim.role', '', true);
  IF has_function_privilege('authenticated', 'public.fn_lightning_prime_time_alert_send(timestamptz)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_lightning_prime_time_lobby(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_lightning_prime_time_lobby(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'T8 grants'; END IF;
  RAISE NOTICE 'T8 PASS only the engine runs the alert; the lobby read is the browser''s';
END $$;

DO $$
DECLARE r jsonb;
  c1 uuid := 'a0000000-0000-0000-0000-0000000000c1';
  me uuid := '00000000-0000-0000-0000-000000000001';
BEGIN
  r := public.fn_lightning_prime_time_lobby_read(me, c1, pg_temp.at('2026-12-18 17:30'));
  IF NOT (r ->> 'in_window')::boolean OR jsonb_array_length(r -> 'games') <> 2
     OR (r -> 'games' -> 0 ->> 'players')::int <> 17 OR r -> 'games' -> 0 ->> 'label' <> 'NLH 1/2 Lightning'
     OR (r ->> 'ends_at')::timestamptz <> pg_temp.at('2026-12-18 23:00')
     OR NOT (r ->> 'alerts')::boolean THEN
    RAISE EXCEPTION 'T9 in window: %', r; END IF;
  r := public.fn_lightning_prime_time_lobby_read(me, c1, pg_temp.at('2026-12-18 16:55'));
  IF (r ->> 'in_window')::boolean OR (r ->> 'next_starts_at')::timestamptz <> pg_temp.at('2026-12-18 17:00') THEN
    RAISE EXCEPTION 'T9 the ramp is not the window: %', r; END IF;
  r := public.fn_lightning_prime_time_lobby_read(me, c1, pg_temp.at('2026-12-18 23:00'));
  IF (r ->> 'in_window')::boolean OR (r ->> 'next_starts_at')::timestamptz <> pg_temp.at('2026-12-19 17:00') THEN
    RAISE EXCEPTION 'T9 23:00 is closed: %', r; END IF;
  r := public.fn_lightning_prime_time_lobby_read('00000000-0000-0000-0000-000000000010',
         'b0000000-0000-0000-0000-0000000000c2', pg_temp.at('2026-12-18 17:30'));
  IF (r ->> 'in_window')::boolean THEN RAISE EXCEPTION 'T9 another union sees it: %', r; END IF;
  r := public.fn_lightning_prime_time_lobby_read('00000000-0000-0000-0000-000000000010', c1, pg_temp.at('2026-12-18 17:30'));
  IF (r ->> 'in_window')::boolean THEN RAISE EXCEPTION 'T9 a non-member reads a club it is not in: %', r; END IF;
  UPDATE public.cash_games SET enabled = false WHERE id = '90000000-0000-0000-0000-0000000000a2';
  r := public.fn_lightning_prime_time_lobby_read(me, c1, pg_temp.at('2026-12-18 17:30'));
  IF jsonb_array_length(r -> 'games') <> 1 THEN RAISE EXCEPTION 'T9 a game switched off still shows: %', r; END IF;
  UPDATE public.cash_games SET enabled = true;
  r := public.fn_lightning_prime_time_lobby_read('00000000-0000-0000-0000-000000000006', c1, pg_temp.at('2026-12-18 17:30'));
  IF (r ->> 'alerts')::boolean THEN RAISE EXCEPTION 'T9 an opt-out reads on'; END IF;
  RAISE NOTICE 'T9 PASS the lobby shows each running game 17:00-23:00 to the union''s members only';
END $$;

DO $$
DECLARE r jsonb;
  c1 uuid := 'a0000000-0000-0000-0000-0000000000c1';
  them uuid := '00000000-0000-0000-0000-000000000001';
BEGIN
  PERFORM set_config('request.jwt.claim.sub', them::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  r := public.fn_set_lightning_prime_time_alerts(false);
  IF (public.fn_lightning_prime_time_lobby_read(them, c1, pg_temp.at('2026-12-18 17:30')) ->> 'alerts')::boolean THEN
    RAISE EXCEPTION 'T10 switching off did not stick'; END IF;
  PERFORM set_config('request.jwt.claim.role', '', true);
  r := public.fn_lightning_prime_time_alert_send(pg_temp.at('2026-12-21 16:55'));
  IF them = ANY (pg_temp.called('2026-12-21')) THEN RAISE EXCEPTION 'T10 an opt-out was called'; END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RAISE NOTICE 'T10 PASS a player''s own switch is honoured the next day';
END $$;
