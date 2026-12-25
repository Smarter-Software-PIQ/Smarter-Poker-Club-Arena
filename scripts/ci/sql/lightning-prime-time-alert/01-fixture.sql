-- The relations and functions 20261219003307 reads, shaped as production has
-- them (2026-12-18), and the rows the proof plays against. Nothing here is a
-- copy of production data: every id is a fixed test id.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('request.jwt.claim.role', true), '') $$;

CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text,
                       command text, active boolean NOT NULL DEFAULT true);
CREATE FUNCTION cron.schedule(p_name text, p_schedule text, p_command text) RETURNS bigint
LANGUAGE sql AS $$ INSERT INTO cron.job(jobname, schedule, command) VALUES (p_name, p_schedule, p_command)
                   ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command
                   RETURNING jobid $$;
CREATE FUNCTION cron.unschedule(p_jobid bigint) RETURNS boolean
LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobid = p_jobid RETURNING true $$;

CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean, status text DEFAULT 'active');
CREATE TABLE public.clubs (id uuid PRIMARY KEY, union_id uuid, is_union boolean DEFAULT false);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, status text, departed_at timestamptz,
                                  joined_at timestamptz DEFAULT now());
CREATE TABLE public.cash_games (id uuid PRIMARY KEY, union_id uuid, enabled boolean, lightning_enabled boolean,
                                state text, closed_at timestamptz, cluster_mode text);
CREATE TABLE public.cash_lightning_prime_time (
  game_id uuid PRIMARY KEY, label text NOT NULL, tz text NOT NULL DEFAULT 'America/Chicago',
  starts_local time NOT NULL DEFAULT '17:00', ends_local time NOT NULL DEFAULT '23:00',
  ramp_minutes integer NOT NULL DEFAULT 90, min_players integer NOT NULL DEFAULT 15,
  target_players integer NOT NULL DEFAULT 18, enabled boolean NOT NULL DEFAULT true);
CREATE TABLE public.lightning_pool_session (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid,
                                            player_id uuid, exited_at timestamptz);
CREATE TABLE public.user_notification_preferences (user_id uuid PRIMARY KEY, venue_alerts boolean DEFAULT true);
CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, type text NOT NULL,
  title text NOT NULL, message text, data jsonb DEFAULT '{}', read boolean DEFAULT false,
  created_at timestamptz DEFAULT now(), is_read boolean DEFAULT false, action_url text, link text);
-- The census the proof steers: production's counts seated + pooled players.
CREATE TABLE public.census_stub (game_id uuid PRIMARY KEY, players integer, live_tables integer);
CREATE FUNCTION public.fn_cash_prime_time_census(p_game_id uuid)
RETURNS TABLE(players integer, people integer, live_tables integer) LANGUAGE sql STABLE AS
$$ SELECT coalesce(c.players, 0), 0, coalesce(c.live_tables, 0)
     FROM (SELECT 1) one LEFT JOIN public.census_stub c ON c.game_id = p_game_id $$;

-- Production's definitions, verbatim (read 2026-12-18).
CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE
SET search_path TO 'pg_catalog', 'public', 'auth' AS
$$ SELECT COALESCE(auth.role(), 'service_role') = 'service_role'; $$;
CREATE FUNCTION public.fn_lightning_prime_time_state(p_game_id uuid, p_at timestamptz DEFAULT clock_timestamp())
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp' AS $function$
  SELECT coalesce((
    SELECT jsonb_build_object(
      'ruled', true,
      'in_window', l.t >= r.starts_local AND l.t < r.ends_local,
      'active', l.t >= r.starts_local - make_interval(mins => r.ramp_minutes) AND l.t < r.ends_local,
      'min_players', r.min_players,
      'target_players', r.target_players,
      'starts_local', r.starts_local, 'ends_local', r.ends_local, 'tz', r.tz)
      FROM public.cash_lightning_prime_time r
      CROSS JOIN LATERAL (SELECT (p_at AT TIME ZONE r.tz)::time AS t) l
     WHERE r.game_id = p_game_id AND r.enabled),
    jsonb_build_object('ruled', false, 'in_window', false, 'active', false));
$function$;
CREATE FUNCTION public.fn_lightning_prime_time_active(p_game_id uuid, p_at timestamptz DEFAULT clock_timestamp())
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp' AS $function$
  SELECT coalesce((public.fn_lightning_prime_time_state(p_game_id, p_at) ->> 'active')::boolean, false);
$function$;

-- Rows. Union U (Midway), its two clubs; union X elsewhere.
INSERT INTO public.clubs VALUES
  ('a0000000-0000-0000-0000-00000000000a', NULL, true),                                  -- U itself
  ('a0000000-0000-0000-0000-0000000000c1', 'a0000000-0000-0000-0000-00000000000a', false),
  ('b0000000-0000-0000-0000-00000000000b', NULL, true),                                  -- X
  ('b0000000-0000-0000-0000-0000000000c2', 'b0000000-0000-0000-0000-00000000000b', false);
INSERT INTO public.cash_games VALUES
  ('90000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-00000000000a', true, true, 'live', NULL, 'lightning'),
  ('90000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-00000000000a', true, true, 'live', NULL, 'lightning');
INSERT INTO public.cash_lightning_prime_time(game_id, label) VALUES
  ('90000000-0000-0000-0000-0000000000a1', 'NLH 1/2 Lightning (Midway Union)'),
  ('90000000-0000-0000-0000-0000000000a2', 'PLO4 .25/.50 Lightning (Midway Union)');
INSERT INTO public.census_stub VALUES
  ('90000000-0000-0000-0000-0000000000a1', 17, 3),
  ('90000000-0000-0000-0000-0000000000a2', 15, 3);

-- Players. 0001 real, played: CALLED. 0002 opted in, never played: CALLED.
INSERT INTO public.profiles(id, is_horse, status) VALUES
  ('00000000-0000-0000-0000-000000000001', false, 'active'),   -- real, played
  ('00000000-0000-0000-0000-000000000002', NULL,  'active'),   -- opted in, never played
  ('00000000-0000-0000-0000-000000000003', true,  'active'),   -- Horse, played
  ('00000000-0000-0000-0000-000000000004', false, 'deleted'),  -- deleted, played
  ('47965354-0e56-43ef-931c-ddaab82af765', false, 'active'),   -- the owner, played
  ('00000000-0000-0000-0000-000000000006', false, 'active'),   -- switched this alert off
  ('00000000-0000-0000-0000-000000000007', false, 'active'),   -- switched Venue Alerts off
  ('00000000-0000-0000-0000-000000000008', false, 'active'),   -- never played, no switch
  ('00000000-0000-0000-0000-000000000009', false, 'active'),   -- already in a Lightning pool
  ('00000000-0000-0000-0000-000000000010', false, 'active'),   -- member of another union only
  ('00000000-0000-0000-0000-000000000011', false, 'active');   -- departed the club
INSERT INTO public.club_members(club_id, user_id, status, departed_at)
SELECT 'a0000000-0000-0000-0000-0000000000c1', id, 'active', NULL FROM public.profiles
 WHERE id NOT IN ('00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000011');
INSERT INTO public.club_members(club_id, user_id, status, departed_at) VALUES
  ('b0000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000010', 'active', NULL),
  ('a0000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000011', 'suspended', now());
INSERT INTO public.lightning_pool_session(cluster_id, player_id, exited_at)
SELECT '90000000-0000-0000-0000-0000000000a1', id, now() - interval '3 days' FROM public.profiles
 WHERE id NOT IN ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000008');
INSERT INTO public.lightning_pool_session(cluster_id, player_id, exited_at) VALUES
  ('90000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-000000000009', NULL);
INSERT INTO public.user_notification_preferences VALUES ('00000000-0000-0000-0000-000000000007', false),
                                                       ('00000000-0000-0000-0000-000000000001', true);
