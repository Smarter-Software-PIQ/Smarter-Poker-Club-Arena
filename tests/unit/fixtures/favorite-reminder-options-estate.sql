-- Added to favorite-tournament-reminders-estate.sql for the second migration:
-- the bell, the player's saved options and a session.
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT nullif(current_setting('t.uid', true), '')::uuid $f$;
CREATE FUNCTION public.t_as(n int) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('t.uid', CASE WHEN n IS NULL THEN '' ELSE public.t_u(n)::text END, false) $f$;
CREATE TABLE public.notification_preferences(user_id uuid PRIMARY KEY, preferences jsonb,
  push_type_prefs jsonb, updated_at timestamptz DEFAULT now());
CREATE TABLE public.notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, type text,
  title text, message text, link text, action_url text, data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now());
ALTER TABLE public.tournament_players ADD COLUMN registered_at timestamptz DEFAULT now();

-- The engine launches an event before its start: it is RUNNING with its entrants
-- seated while start_time is still ahead (the launched-is-not-started cases).
ALTER TABLE public.tournaments ADD COLUMN late_reg_levels int;
ALTER TABLE public.table_seats ADD COLUMN table_id uuid;
CREATE TABLE public.tables(id uuid PRIMARY KEY, tournament_id uuid);
