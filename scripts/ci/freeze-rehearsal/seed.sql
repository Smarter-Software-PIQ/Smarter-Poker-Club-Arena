-- The field of the freeze rehearsal, on a schema-only copy of production: the
-- people and the club of cancel-chain/base.sql, enough Horses for four tables, one
-- person among them, one freezeout, and the owner the alert route writes to. Rows are put
-- in place in replica mode; every entry, hand, knockout and prize then runs
-- through production's own functions.
\set ON_ERROR_STOP on
SET session_replication_role = replica;
CREATE SCHEMA rehearsal;
CREATE FUNCTION rehearsal.id(text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$SELECT md5('freeze rehearsal ' || $1)::uuid$$;
CREATE TABLE rehearsal.field AS SELECT n, rehearsal.id('horse ' || n) AS user_id FROM generate_series(1, :players - 1) n;
INSERT INTO auth.users (id, email, aud, role) SELECT user_id, 'horse' || n || '@players.example', 'authenticated', 'authenticated' FROM rehearsal.field;
INSERT INTO auth.sessions (id, user_id) SELECT rehearsal.id('session ' || n), user_id FROM rehearsal.field;
INSERT INTO public.profiles (id, username, display_name, is_horse) SELECT user_id, 'rehearsal' || n, 'Rehearsal ' || n, true FROM rehearsal.field;
INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
  SELECT :club, user_id, 'player', 'active', 1000, now() - interval '9 days' FROM rehearsal.field;
INSERT INTO public.accounting_agreement_history (entity_type, entity_key, club_id, subject_user_id, event_type, observed_at, transaction_id, after_terms)
  SELECT 'club_members', club_id || ':' || user_id, club_id, user_id, 'baseline', now() - interval '9 days', txid_current(),
         public.fn_accounting_agreement_terms('club_members', to_jsonb(m)) FROM public.club_members m;

INSERT INTO public.club_wallets (club_id, chip_balance) VALUES (:club, 0) ON CONFLICT DO NOTHING;

-- The owner's side of the alert route: a made-up account under the one id the
-- route writes to, a member of this club. The alert names are past their silent
-- day, as production's are.
SELECT substring(prosrc FROM '[0-9a-f]{8}-[0-9a-f-]{27}') AS owner FROM pg_proc
 WHERE oid = 'public.fn_is_platform_alert_recipient(uuid)'::regprocedure \gset
INSERT INTO auth.users (id, email) VALUES (:'owner', 'owner-of-the-route@players.example');
INSERT INTO public.profiles (id, username, display_name) VALUES (:'owner', 'rehearsalowner', 'Rehearsal Owner');
INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
  VALUES (:club, :'owner', 'player', 'active', 0, now() - interval '9 days');
INSERT INTO auth.users (id, email) VALUES (rehearsal.id('system sender'), 'sender@players.example');
INSERT INTO public.profiles (id, username, display_name) VALUES (rehearsal.id('system sender'), 'rehearsalsender', 'Smarter Poker');
INSERT INTO public.ca_incident_recipients (scope, user_id, senior, active) VALUES ('platform', :'owner', true, true);
INSERT INTO smarter_private.reliability_settings (id, mutation_paused, notify_mode, owner_user_id, system_sender_id, max_dm_per_hour, reminder_hours)
  VALUES (true, true, 'observe', :'owner', rehearsal.id('system sender'), 6, 6);
INSERT INTO smarter_private.ca_owner_alert_trials (source, alertname, kind, grandfathered, graduated_at)
  SELECT (to_jsonb(a) ->> 'source'), (to_jsonb(a) ->> 'alertname'), (to_jsonb(a) ->> 'kind'), true, now()
    FROM smarter_private.ca_owner_page_alerts() a ON CONFLICT DO NOTHING;
INSERT INTO smarter_private.ca_table_stall_watch_state (singleton) VALUES (true) ON CONFLICT DO NOTHING;
SET session_replication_role = origin;

ALTER ROLE authenticator SET pgrst.db_pre_request = 'smarter_private.fn_smarter_data_api_pre_request';
ALTER ROLE authenticator SET lock_timeout = '8s';
ALTER ROLE authenticator SET statement_timeout = '5min';
ALTER ROLE authenticator SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE service_role SET statement_timeout = '8s';
GRANT USAGE ON SCHEMA smarter_private TO anon, authenticated, service_role;

INSERT INTO public.tournaments (
  id, name, club_id, status, variant, tournament_type, game_type, table_size, min_players, start_time,
  buy_in_amount, buy_in_fee, starting_chips, is_rebuy, is_reentry, late_reg_levels, late_reg_mins, add_on_available,
  synchronized_breaks, big_blind_ante, is_xmtt, payout_percent, action_time_seconds, payout_structure, blind_structure)
SELECT :tournament, 'Freeze Rehearsal', :club, 'REGISTERING', 'freezeout', 'MTT', 'NLH', 9, 4, now() + interval '30 minutes',
       22.5, 2.5, 3000, false, false, 0, 0, false, true, true, false, 30, 15,
       '[{"place": 1, "percentage": 50}, {"place": 2, "percentage": 30}, {"place": 3, "percentage": 20}]',
       jsonb_agg(jsonb_build_object('level', i, 'smallBlind', 25 * i * i, 'bigBlind', 50 * i * i, 'ante', 0, 'durationMinutes', 5) ORDER BY i)::text
  FROM generate_series(1, 30) i;
\set mode on
\ir guard.sql
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false) \g /dev/null
SELECT coalesce(public.fn_register_horse_for_tournament_to_target(:tournament, user_id, true, :players) ->> 'reason', 'ok') FROM rehearsal.field ORDER BY n;
-- The person: no screen open, so the engine acts for them when their time is up. A
-- stopped table is an emergency for the owner when a person is waiting in the event.
SELECT set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', id, 'session_id',
         (SELECT s.id FROM auth.sessions s WHERE s.user_id = p.id LIMIT 1))::text, false)
  FROM public.profiles p WHERE username = 'verifyp1' \g /dev/null
SELECT CASE WHEN public.fn_register_for_tournament(:tournament) ->> 'ok' = 'true' THEN 'ok' ELSE 'the person could not enter' END;
