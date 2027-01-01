-- Fixture rows every cancel-chain scenario starts from, in a schema-only
-- copy of production (no rows). Reference rows the copy lacks come from
-- reference-rows.json (production configuration, read-only capture). The
-- club is a house board (fn_ca_house_board_allows_automation) so horses may
-- enter, exactly as they do on production's house boards. Players 1..4 are
-- humans and 5..6 are horses; every wallet holds 1,000.00. Wallet rows are
-- written in replica mode (fixtures only); every scenario then moves money
-- through production's own functions.
\set ON_ERROR_STOP 1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'system-actor@players.example'),
  ('a0000000-0000-0000-0000-0000000000f0', 'owner@players.example')
ON CONFLICT DO NOTHING;
INSERT INTO auth.users (id, email)
  SELECT ('a0000000-0000-0000-0000-00000000000' || i)::uuid, 'p' || i || '@players.example' FROM generate_series(1, 6) i;
INSERT INTO auth.sessions (id, user_id)
  SELECT ('b0000000-0000-0000-0000-00000000000' || i)::uuid, ('a0000000-0000-0000-0000-00000000000' || i)::uuid FROM generate_series(1, 6) i;
INSERT INTO auth.sessions (id, user_id) VALUES ('b0000000-0000-0000-0000-0000000000f0', 'a0000000-0000-0000-0000-0000000000f0');
INSERT INTO public.profiles (id, username, display_name, is_horse)
  SELECT ('a0000000-0000-0000-0000-00000000000' || i)::uuid, 'verifyp' || i, 'Verify ' || i, i >= 5 FROM generate_series(1, 6) i;
INSERT INTO public.profiles (id, username, display_name) VALUES ('a0000000-0000-0000-0000-0000000000f0', 'verifyowner', 'Verify Owner');
INSERT INTO public.ca_emergency_stops (path, stopped)
  VALUES ('tournament_registration', false), ('positive_issuance', false), ('cashout', false)
ON CONFLICT (path) DO NOTHING;
DELETE FROM public.ca_mtt_admission_contract;
INSERT INTO public.ca_mtt_admission_contract (singleton, abi) VALUES (true, 'unlimited-mtt-v2');
INSERT INTO public.clubs (id, club_id, name, owner_id)
  VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', 991001, 'Verify Cancel Club', 'a0000000-0000-0000-0000-0000000000f0');
INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
  SELECT 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', ('a0000000-0000-0000-0000-00000000000' || i)::uuid,
         'player', 'active', 1000, now() - interval '2 days' FROM generate_series(1, 6) i;
INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance, joined_at)
  VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', 'a0000000-0000-0000-0000-0000000000f0', 'owner', 'active', 1000, now() - interval '2 days');
-- The daily playing hours are read on a clock where it is noon now. On Chicago's own clock every
-- scenario was refused from 22:30 to 06:00 (tournament_start_outside_daily_hours, 2026-12-31).
UPDATE smarter_private.daily_window_policy
   SET time_zone = (SELECT 'Etc/GMT' || CASE WHEN o >= 0 THEN '-' || o ELSE '+' || -o END
                      FROM (SELECT 12 - extract(hour FROM now() AT TIME ZONE 'UTC')::int AS o) x);
SET session_replication_role = origin;
