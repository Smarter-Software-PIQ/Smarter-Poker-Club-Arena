-- What happens around a freeze (20261226034839): who is told, what a clear ends, what
-- the evidence keeps, and the 24 hour line. Run by run.sh on two copies of
-- their own, once BEFORE that migration and once AFTER it. The run is simulated
-- at times in the past, so a clear is moved to its simulated moment.
\set ON_ERROR_STOP 1
SET client_min_messages = error;
CREATE SCHEMA IF NOT EXISTS t;
CREATE TABLE IF NOT EXISTS t.results (phase text, name text, got text, want text, ok boolean);
CREATE FUNCTION t.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5(p)::uuid $$;
CREATE FUNCTION t.expect(p_name text, p_got text, p_want text) RETURNS void LANGUAGE sql AS
  $$ INSERT INTO t.results VALUES (current_setting('t.phase'), p_name, p_got, p_want, p_got IS NOT DISTINCT FROM p_want) $$;
SELECT set_config('t.phase', :'phase', false);
-- p_n legs of p_amt out of a club bank, spread over p_over, to people or Horses.
CREATE FUNCTION t.pay(p_at timestamptz, p_tag text, p_cat text, p_n integer, p_amt numeric, p_over interval, p_horse boolean DEFAULT false)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.profiles (id, is_horse) SELECT t.u(p_tag || g), p_horse FROM generate_series(1, p_n) g ON CONFLICT DO NOTHING;
  INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
  SELECT 'club_treasury', t.u('around-club'), 'player_wallet', t.u(p_tag || g), p_amt, p_cat, t.u('around-club'), p_at + p_over * (g - 1) / p_n
    FROM generate_series(1, p_n) g $$;
CREATE FUNCTION t.freezes() RETURNS text LANGUAGE sql AS
  $$ SELECT count(*) || '/' || count(*) FILTER (WHERE cleared_at IS NULL) FROM public.ca_emergency_money_freeze $$;
CREATE FUNCTION t.clear_at(p_at timestamptz) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  PERFORM public.fn_ca_emergency_money_freeze_clear('the owner checked the chips that left');
  UPDATE public.ca_emergency_money_freeze SET opened_at = p_at - interval '5 minutes', cleared_at = p_at
   WHERE opened_at = (SELECT max(opened_at) FROM public.ca_emergency_money_freeze); END $$;
CREATE FUNCTION t.signals(p_at timestamptz) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg((h ->> 'signal') || '/' || (h ->> 'tier'), ',' ORDER BY h ->> 'signal'), 'none')
    FROM jsonb_array_elements(public.fn_ca_money_tripwire(p_at, true) -> 'hits') h $$;
CREATE FUNCTION t.told(p_type text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(n || ' ' || title, ', ' ORDER BY title), 'nobody')
    FROM (SELECT title, count(DISTINCT user_id) || ' of ' || count(*) AS n FROM public.notifications WHERE type = p_type GROUP BY title) q $$;
CREATE FUNCTION t.evidence() RETURNS jsonb LANGUAGE plpgsql AS $$ DECLARE r jsonb; BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', t.u('around-owner'), 'role', 'authenticated')::text, false);
  r := public.fn_ca_emergency_money_freeze_evidence(); PERFORM set_config('request.jwt.claims', '{}', false); RETURN r; END $$;
-- Before the migration the only clear ends whatever is open.
CREATE FUNCTION t.clear_one(p_id uuid, p_reason text) RETURNS jsonb LANGUAGE plpgsql AS $$ DECLARE r jsonb; BEGIN
  IF to_regprocedure('public.fn_ca_emergency_money_freeze_clear_one(uuid,text)') IS NULL THEN RETURN public.fn_ca_emergency_money_freeze_clear(p_reason); END IF;
  EXECUTE 'SELECT public.fn_ca_emergency_money_freeze_clear_one($1, $2)' INTO r USING p_id, p_reason; RETURN r; END $$;
UPDATE public.profiles SET role = 'player' WHERE role = 'god'; -- production allows one
INSERT INTO public.profiles (id, role) VALUES (t.u('around-owner'), 'god'), (t.u('around-senior'), 'admin'), (t.u('around-staff'), 'admin'), (t.u('around-past'), 'admin');
INSERT INTO public.ca_incident_recipients VALUES (t.u('around-senior'), 'platform', true, true), (t.u('around-staff'), 'platform', true, false),
  (t.u('around-past'), 'platform', false, true), (t.u('around-owner'), 'platform', false, true);

-- ---- A freeze tells the owner ------------------------------------------------
SELECT t.pay('2026-11-10 12:00+00', 'd1-', 'club_bank_send', 1000, 2500, '40 minutes');
SELECT public.fn_ca_money_tripwire('2026-11-10 12:41+00', false);
SELECT t.expect('NOTICE the freeze still opens', t.freezes(), '1/1');
SELECT t.expect('NOTICE the owner account and the senior recipient are each told once, by name, and nobody else',
  t.told('money_freeze'), '2 of 2 Money Freeze: Chip Moves Are Stopped');
SELECT t.expect('NOTICE it links to the Money Freeze screen and says how much left',
  (SELECT string_agg(DISTINCT action_url || '/' || (message LIKE '%After 2,500,000 Chips Left%Sign In With The Owner Account%')::text, ',') FROM public.notifications WHERE type = 'money_freeze'),
  '/hub/club-arena/money-freeze/true');
SELECT t.expect('NOTICE no account, freeze or incident id is printed',
  (SELECT coalesce(bool_or(title || message ~ '[0-9a-f]{8}-[0-9a-f]{4}-')::text, 'nobody told') FROM public.notifications WHERE type = 'money_freeze'), 'false');
SELECT t.expect('NOTICE it is not a type or title production drops for the owner account or keeps off the phone',
  (SELECT coalesce(bool_or(public.fn_is_platform_operational_alert(type, title, data))::text, 'nobody told') FROM public.notifications WHERE type = 'money_freeze'), 'false');
SELECT t.expect('NOTICE the owner Messenger has it once',
  (SELECT count(*) || '/' || coalesce(bool_and(content LIKE 'MONEY FREEZE: CHIP MOVES ARE STOPPED%Open: https://smarter.poker/hub/club-arena/money-freeze'), false)::text FROM public.messenger_sent), '1/true');
SELECT public.fn_ca_money_tripwire('2026-11-10 12:46+00', false);
SELECT t.expect('NOTICE a later run tells nobody again',
  t.told('money_freeze') || '/' || (SELECT count(*) FROM public.messenger_sent), '2 of 2 Money Freeze: Chip Moves Are Stopped/1');

-- ---- The evidence is what the alarm saw ---------------------------------------
SELECT public.fn_ca_money_tripwire('2026-11-10 13:14+00', false);
SELECT t.expect('EVIDENCE half an hour later it still shows every chip, movement and recipient of the trip',
  (SELECT concat_ws('/', (r -> 'evidence' ->> 'amount')::numeric::bigint, r -> 'evidence' ->> 'movements', r -> 'evidence' ->> 'recipients',
     (r -> 'evidence' -> 'routes' -> 0 ->> 'total')::numeric::bigint) FROM t.evidence() r), '2500000/1000/1000/2500000');

-- ---- A clear ends the episode, and only new chips count ------------------------
SELECT t.clear_at('2026-11-10 13:15+00');
SELECT t.expect('NOTICE one closing receipt each', t.told('money_freeze'),
  '2 of 2 Money Freeze Ended, 2 of 2 Money Freeze: Chip Moves Are Stopped');
SELECT public.fn_ca_money_tripwire('2026-11-10 13:16+00', false);
SELECT t.expect('CLEAR the chips a person has cleared raise nothing and freeze nothing again',
  t.signals('2026-11-10 13:16+00') || '/' || t.freezes(), 'none/1/0');
SELECT t.expect('CLEAR its incident and alert are closed',
  (SELECT count(*) FROM smarter_private.ca_money_tripwire_incidents WHERE signal = 'platform_outflow' AND resolved_at IS NULL) || '/' ||
  (SELECT count(*) FROM public.operational_alert_events WHERE alertname = 'MoneyTripwirePlatformOutflow' AND status = 'firing'), '0/0');
SELECT t.pay('2026-11-10 13:17+00', 'd2-', 'club_bank_send', 600, 2500, '10 minutes');
SELECT public.fn_ca_money_tripwire('2026-11-10 13:28+00', false);
SELECT t.expect('CLEAR 1.5 million new chips are a new alert, not a freeze: the old 2.5 million are not added',
  t.signals('2026-11-10 13:28+00') || '/' || t.freezes(), 'platform_outflow/alert/1/0');
SELECT t.pay('2026-11-10 13:30+00', 'd3-', 'club_bank_send', 400, 2500, '5 minutes');
SELECT public.fn_ca_money_tripwire('2026-11-10 13:41+00', false);
SELECT t.expect('CLEAR a second real drain 26 minutes after the clear freezes again', t.freezes(), '2/1');
SELECT t.expect('CLEAR and it is a second notice, not a repeat of the first',
  (SELECT count(DISTINCT data ->> 'notice_key')::text FROM public.notifications WHERE type = 'money_freeze' AND title LIKE 'Money Freeze:%'), '2');
SELECT t.clear_at('2026-11-10 13:45+00');
SELECT public.fn_ca_money_tripwire('2026-11-10 13:46+00', false);
SELECT t.expect('CLEAR the second clear holds too', t.freezes(), '2/0');
-- 2.5 million leave through a door the freeze does not hold, before the clear.
BEGIN;
SELECT t.pay('2026-11-10 13:42+00', 'd4-', 'club_bank_send', 1000, 2500, '2 minutes');
SELECT public.fn_ca_money_tripwire('2026-11-10 13:47+00', false);
SELECT t.freezes() || '/' || (SELECT (observed)::numeric::bigint FROM smarter_private.ca_money_tripwire_incidents WHERE resolved_at IS NULL AND signal = 'platform_outflow') AS during \gset
ROLLBACK;
SELECT t.expect('CLEAR chips that left while the freeze was open are counted after it, and only they', :'during', '3/1/2500000');

-- ---- A freeze opened by hand, and the alarm trips in it ---------------------------
BEGIN;
SELECT public.fn_ca_emergency_money_freeze_open('opened by hand before the alarm saw it');
SELECT t.pay('2026-11-12 12:00+00', 'd5-', 'club_bank_send', 1000, 2500, '10 minutes');
SELECT t.pay('2026-11-12 12:00+00', 'd5-', 'agent_send', 1000, 1000, '10 minutes');
SELECT public.fn_ca_money_tripwire('2026-11-12 12:11+00', false);
SELECT public.fn_ca_money_tripwire('2026-11-12 12:16+00', false);
SELECT concat_ws('/', (SELECT count(*) || ' of ' || count(DISTINCT user_id) FROM public.notifications WHERE title = 'The Money Alarm Tripped During A Freeze' AND message LIKE '%3,500,000 Chips%'),
  r -> 'freeze' ->> 'automatic', (r -> 'evidence' ->> 'amount')::numeric::bigint, r -> 'evidence' ->> 'recipients') AS byhand FROM t.evidence() r \gset
SELECT concat_ws('/', t.clear_one(t.u('another'), 'the owner read an older freeze') ->> 'refused_reason', t.freezes(),
  t.clear_one((SELECT id FROM public.ca_emergency_money_freeze WHERE cleared_at IS NULL), 'the owner read this freeze') ->> 'ok') AS exact \gset
SELECT t.freezes() AS after_exact \gset
ROLLBACK;
SELECT t.expect('ALARM in a freeze opened by hand it is told once to each, shown, and one account on two routes is one recipient', :'byhand', '2 of 2/false/3500000/1000');
SELECT t.expect('UNFREEZE ends the freeze that was read and refuses any other', :'exact' || '/' || :'after_exact', 'another_freeze/3/1/true/3/0');
BEGIN;
CREATE FUNCTION t.refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'the bell is broken'; END $$;
SELECT public.fn_ca_emergency_money_freeze_open('opened by hand and left for two days');
UPDATE public.ca_emergency_money_freeze SET opened_at = clock_timestamp() - interval '2 days' WHERE cleared_at IS NULL;
CREATE TRIGGER refuse BEFORE INSERT ON public.messenger_sent FOR EACH ROW EXECUTE FUNCTION t.refuse();
SELECT public.fn_ca_emergency_money_freeze_clear('cleared while Messenger was down');
DROP TRIGGER refuse ON public.messenger_sent;
SELECT count(*) AS before_retry FROM public.messenger_sent \gset
SELECT public.fn_ca_money_tripwire('2026-11-11 23:00+00', false);
SELECT count(*) - :before_retry AS late FROM public.messenger_sent \gset
ROLLBACK;
SELECT t.expect('NOTICE the end of a freeze that lasted two days is still told again', :'late', '1');

-- ---- A notice can fail, and never costs the freeze ------------------------------
BEGIN;
CREATE FUNCTION t.refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'the bell is broken'; END $$;
CREATE TRIGGER refuse BEFORE INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION t.refuse();
CREATE TRIGGER refuse BEFORE INSERT ON public.messenger_sent FOR EACH ROW EXECUTE FUNCTION t.refuse();
SELECT (public.fn_ca_emergency_money_freeze_open('opened by hand while notices fail') ->> 'ok') || '/' || t.freezes() AS broken \gset
DROP TRIGGER refuse ON public.notifications; DROP TRIGGER refuse ON public.messenger_sent;
SELECT count(*) AS before_retry FROM public.messenger_sent \gset
SELECT public.fn_ca_money_tripwire('2026-11-11 23:00+00', false);
SELECT (SELECT count(*) - :before_retry FROM public.messenger_sent) || '/' ||
  (SELECT count(*) FROM public.notifications WHERE message LIKE 'Chip Moves Were Stopped By Hand At%opened by hand while notices fail%') AS retried \gset
ROLLBACK;
SELECT t.expect('NOTICE with every channel failing, the freeze opens all the same', :'broken', 'true/3/1');
SELECT t.expect('NOTICE and the next run tells the owner what was missed', :'retried', '1/2');
BEGIN;
CREATE OR REPLACE FUNCTION public.fn_raise_notification(p_user_id uuid, p_type text, p_title text, p_message text, p_link text DEFAULT NULL, p_data jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(30); END $$;
SET LOCAL statement_timeout = '700ms';
SELECT public.fn_ca_emergency_money_freeze_open('opened by hand with a hung bell') ->> 'ok' AS hung \gset
SET LOCAL statement_timeout = 0;
SELECT :'hung' || '/' || t.freezes() AS hung \gset
ROLLBACK;
SELECT t.expect('NOTICE a delivery cancelled by the statement timeout does not cancel the freeze', :'hung', 'true/3/1');

-- ---- 24 hours --------------------------------------------------------------------
SELECT t.pay('2026-11-20 00:00+00', 'day-', 'club_bank_send', 1600, 1000, '20 hours');
SELECT t.expect('DAY 1.6 million over 20 hours is under every hourly line and over the 24 hour line',
  t.signals('2026-11-20 20:01+00'), 'outflow_day/alert');
SELECT public.fn_ca_money_tripwire('2026-11-20 20:01+00', false); SELECT public.fn_ca_money_tripwire('2026-11-20 20:06+00', false);
SELECT t.expect('DAY it raises one alert, messages nobody and never freezes', (SELECT count(*) FROM public.operational_alert_events WHERE alertname = 'MoneyTripwireOutflowDay' AND status = 'firing') || '/' || t.told('money_outflow_day') || '/' || t.freezes(),
  '1/nobody/2/0');
SELECT t.pay('2026-11-25 00:00+00', 'horse-', 'horse_funding', 660, 3568, '3 hours', true);
SELECT t.expect('DAY a 2.35 million top-up to Horses is not a 24 hour drain', t.signals('2026-11-25 04:30+00'), 'none');
SELECT t.pay('2026-11-28 10:00+00', 'monday-', 'rakeback', 1200, 520, '4 minutes');
SELECT t.expect('DAY a rakeback Monday larger than any on record (624,000) raises nothing', t.signals('2026-11-28 12:00+00'), 'none');
SELECT t.expect('ROLES no browser role, and not the service role, can send a money notice',
  (SELECT coalesce(string_agg(DISTINCT has_function_privilege(r, p.oid, 'EXECUTE')::text, ','), 'missing')
     FROM pg_proc p CROSS JOIN unnest(ARRAY['anon', 'authenticated', 'service_role']) r
    WHERE p.proname IN ('fn_ca_money_owner_notice', 'fn_ca_money_freeze_notices', 'fn_trg_the_owner_is_told_of_a_money_freeze')), 'false');
