-- The field of the tournament load check: one Midway Union event with 621 Horses
-- (69 full tables) on a throwaway copy of production's schema and the Backup's
-- Horse-only seed. Entry, rebuy, add-on, seating and every hand run through
-- production's own functions. Only what surrounds them is prepared here.
--
-- The event is an ordinary turbo of the Nightly 35K's size: nine-handed, 25 to
-- enter and one 25 add-on. Turbos have the shortest levels any event has (five
-- minutes) and entry closes after the first, so its 60 second add-on break
-- arrives while the check is watching.
--
-- Three things a schema copy lacks, without which no tournament hand can be
-- dealt on it (that is why the Backup soak has only ever graded cash hands):
-- the Data API pre-request hook on the authenticator role, the first observation
-- of each club agreement, and the accounting fee start date.
\set ON_ERROR_STOP on

ALTER ROLE authenticator SET pgrst.db_pre_request = 'smarter_private.fn_smarter_data_api_pre_request';
ALTER ROLE authenticator SET statement_timeout = '5min';
ALTER ROLE authenticator SET lock_timeout = '8s';
ALTER ROLE authenticator SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE service_role SET statement_timeout = '8s';
GRANT USAGE ON SCHEMA smarter_private TO anon, authenticated, service_role;

BEGIN;
-- Only this event plays: no other schedule opens and no cash table is dealt.
-- The copy reads clubs and schedules moments apart, so a schedule may name a club
-- the copy does not hold, and the owning-club guard then refused the whole event
-- (CLUB_NOT_FOUND, seven checks on 2026-12-28).
ALTER TABLE public.tournament_schedules DISABLE TRIGGER ALL;
UPDATE public.tournament_schedules SET active = false WHERE active;
ALTER TABLE public.tournament_schedules ENABLE TRIGGER ALL;
ALTER TABLE public.tables DISABLE TRIGGER ALL;
ALTER TABLE public.table_seats DISABLE TRIGGER ALL;
ALTER TABLE public.cash_games DISABLE TRIGGER ALL;
DELETE FROM public.table_seats;
DELETE FROM public.tables;
DELETE FROM public.cash_games;
ALTER TABLE public.tables ENABLE TRIGGER ALL;
ALTER TABLE public.table_seats ENABLE TRIGGER ALL;
ALTER TABLE public.cash_games ENABLE TRIGGER ALL;

-- The 4:00 to 6:00 AM close is not what is being tested: the copy's clock face
-- is the zone where it is early afternoon now.
UPDATE smarter_private.daily_window_policy
   SET time_zone = (SELECT CASE WHEN o >= 0 THEN 'Etc/GMT-' || o ELSE 'Etc/GMT+' || -o END
                      FROM (SELECT 13 - extract(hour FROM now() AT TIME ZONE 'UTC')::int AS o) z)
 WHERE singleton;

CREATE TEMP TABLE seeded AS
SELECT DISTINCT ON (m.user_id) m.user_id
  FROM public.club_members m
  JOIN public.union_clubs u ON u.club_id = m.club_id
  JOIN public.profiles p ON p.id = m.user_id
 WHERE u.union_id = 'fade0000-0000-0000-0000-000000000001'
   AND p.is_horse
   AND m.membership_lifecycle_status = 'active'
   AND p.id::text NOT LIKE '00000000-%'
 ORDER BY m.user_id;

-- The platform has about 1,000 Midway Horses, so a double evening needs more
-- than the copy holds. The missing ones are invented: a copy of a Horse, with
-- its club memberships and its assigned club, under a new account. None is made for the usual field.
CREATE TEMP TABLE invented AS
SELECT gen_random_uuid() AS id, s.user_id AS source, row_number() OVER (ORDER BY s.user_id) AS n
  FROM seeded s
 ORDER BY s.user_id
 LIMIT greatest(0, :players + 20 - (SELECT count(*) FROM seeded));
ALTER TABLE auth.users DISABLE TRIGGER USER;
ALTER TABLE public.profiles DISABLE TRIGGER USER;
ALTER TABLE public.club_members DISABLE TRIGGER USER;
ALTER TABLE public.ca_horse_club_assignments DISABLE TRIGGER USER;
INSERT INTO auth.users (id, aud, role, created_at, updated_at, email)
SELECT id, 'authenticated', 'authenticated', now(), now(), 'load-' || id || '@example.invalid' FROM invented;
INSERT INTO public.profiles
SELECT (jsonb_populate_record(NULL::public.profiles, to_jsonb(p) || jsonb_build_object(
         'id', i.id, 'username', 'load-field-' || i.n, 'referral_code', NULL, 'player_number', NULL, 'phone', NULL))).*
  FROM invented i JOIN public.profiles p ON p.id = i.source;
INSERT INTO public.club_members
SELECT (jsonb_populate_record(NULL::public.club_members, to_jsonb(m) || jsonb_build_object('user_id', i.id))).*
  FROM invented i JOIN public.club_members m ON m.user_id = i.source;
-- A Horse enters only through the club it is assigned to on the club list.
INSERT INTO public.ca_horse_club_assignments
SELECT (jsonb_populate_record(NULL::public.ca_horse_club_assignments, to_jsonb(a) || jsonb_build_object('horse_id', i.id))).*
  FROM invented i JOIN public.ca_horse_club_assignments a ON a.horse_id = i.source;
ALTER TABLE auth.users ENABLE TRIGGER USER;
ALTER TABLE public.profiles ENABLE TRIGGER USER;
ALTER TABLE public.club_members ENABLE TRIGGER USER;
ALTER TABLE public.ca_horse_club_assignments ENABLE TRIGGER USER;

CREATE TEMP TABLE field AS
SELECT user_id FROM seeded UNION ALL SELECT id FROM invented;
ALTER TABLE public.club_members DISABLE TRIGGER USER;
UPDATE public.club_members m SET chip_balance = 100000 FROM field f WHERE f.user_id = m.user_id;
ALTER TABLE public.club_members ENABLE TRIGGER USER;

INSERT INTO public.tournaments (
  id, name, club_id, union_id, status, variant, tournament_type, game_type, table_size, min_players,
  start_time, buy_in_amount, buy_in_fee, starting_chips, is_rebuy, is_reentry, rebuy_cost, rebuy_chips,
  rebuy_levels, late_reg_levels, late_reg_mins, add_on_available, addon_cost, addon_chips, addon_levels,
  addon_break_minutes, synchronized_breaks, big_blind_ante, is_xmtt, payout_percent, action_time_seconds,
  blind_structure)
SELECT :tournament, 'Release Load Check Turbo', 'fade0000-0000-0000-0000-000000000001',
       'fade0000-0000-0000-0000-000000000001', 'REGISTERING', 'freezeout', 'MTT', 'NLH', 9, 4,
       now() + interval '50 minutes', 22.5, 2.5, 15000, true, true, 25, 15000,
       1, 1, 0, true, 25, 15000, 1,
       1, false, true, true, 15, 15,
       jsonb_agg(jsonb_build_object('level', i, 'smallBlind', 25 * i, 'bigBlind', 50 * i, 'ante', 0,
                                    'durationMinutes', 5) ORDER BY i)::text
  FROM generate_series(1, 30) i;
COMMIT;

-- The first observation of each agreement, as the capture triggers would have made it.
INSERT INTO public.accounting_agreement_history
  (entity_type, entity_key, club_id, subject_user_id, event_type, observed_at, after_terms)
SELECT 'club_members', club_id || ':' || user_id, club_id, user_id, 'baseline', now(),
       public.fn_accounting_agreement_terms('club_members', to_jsonb(m)) FROM public.club_members m
UNION ALL
SELECT 'agents', id::text, club_id, user_id, 'baseline', now(),
       public.fn_accounting_agreement_terms('agents', to_jsonb(a)) FROM public.agents a
UNION ALL
SELECT 'union_clubs', id::text, club_id, NULL::uuid, 'baseline', now(),
       public.fn_accounting_agreement_terms('union_clubs', to_jsonb(u)) FROM public.union_clubs u;
INSERT INTO public.accounting_agreement_history
  (entity_type, entity_key, union_id, event_type, observed_at, after_terms)
SELECT 'unions', id::text, id, 'baseline', now(), public.fn_accounting_union_eco_terms(settings)
  FROM public.unions WHERE public.fn_accounting_union_eco_terms(settings) IS NOT NULL;
INSERT INTO public.union_pnl_inventory_events
  (source_name, row_id, observed_at, transaction_id, operation, after_row)
SELECT 'union_clubs', u.id, f.observed_at, f.transaction_id, 'baseline',
       public.fn_union_pnl_inventory_project('union_clubs', to_jsonb(u))
  FROM public.union_clubs u CROSS JOIN public.fn_union_pnl_original_frame() f;
INSERT INTO public.accounting_tournament_fee_cutover (singleton, starts_at)
VALUES (true, '2026-01-01') ON CONFLICT DO NOTHING;

-- Every Horse buys in through its own door, one transaction each.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false) \g /dev/null
\set ON_ERROR_STOP off
SELECT format('SELECT coalesce(public.fn_register_horse_for_tournament_to_target(%L, %L, true, %s) ->> ''reason'', ''ok'')',
              :tournament, user_id, :players)
  FROM field ORDER BY user_id LIMIT :players + 20 \gexec
