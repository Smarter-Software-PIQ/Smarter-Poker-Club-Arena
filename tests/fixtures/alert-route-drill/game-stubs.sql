-- What the owner alert route's game readers use beyond stubs.sql.
INSERT INTO public.ca_owner_page_state (kind) VALUES ('releases'), ('daily_window'), ('migrations'), ('cutover_readiness'),
  ('domain_renewal'), ('certificate_expiry'), ('hetzner_blocked'), ('engine_unreachable');
ALTER TABLE public.tournaments ADD COLUMN tournament_type text DEFAULT 'MTT', ADD COLUMN format_contract text DEFAULT 'mtt-v2',
  ADD COLUMN start_time timestamptz, ADD COLUMN started_at timestamptz, ADD COLUMN ended_at timestamptz, ADD COLUMN min_players integer DEFAULT 2,
  ADD COLUMN prize_pool numeric DEFAULT 0, ADD COLUMN on_break boolean DEFAULT false, ADD COLUMN addon_period_ends_at timestamptz,
  ADD COLUMN satellite_seats integer, ADD COLUMN is_private boolean DEFAULT false;
ALTER TABLE smarter_private.ca_table_stall_watch ADD COLUMN first_seen_at timestamptz;
CREATE TABLE public.hand_history (tournament_id uuid, created_at timestamptz DEFAULT now());
CREATE TABLE public.table_seats (table_id uuid, user_id uuid, joined_at timestamptz DEFAULT now(), left_at timestamptz);
CREATE TABLE public.private_seat_first_matches (tournament_id uuid PRIMARY KEY, status text DEFAULT 'open', created_at timestamptz DEFAULT now());
CREATE TABLE public.spin_fill_policy (id boolean PRIMARY KEY, unfilled_timeout_minutes integer);
INSERT INTO public.spin_fill_policy VALUES (true, 160);
ALTER TABLE public.social_messages ADD COLUMN is_edited boolean DEFAULT false, ADD COLUMN is_deleted boolean DEFAULT false,
  ADD COLUMN updated_at timestamptz, ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN media_metadata jsonb;
-- As installed, every message updates its conversation's one row.
CREATE TABLE public.social_conversations (id uuid PRIMARY KEY, last_message_at timestamptz);
INSERT INTO public.social_conversations SELECT conversation_id FROM smarter_private.reliability_settings;
CREATE TABLE public.messenger_hidden_messages (user_id uuid, message_id bigint);
CREATE OR REPLACE FUNCTION public.fn_send_message_once(uuid, uuid, uuid, text, text, jsonb) RETURNS jsonb LANGUAGE sql AS $$
  INSERT INTO public.social_messages (conversation_id, sender_id, request_id, content, media_metadata) VALUES ($1, $2, $3, $4, $6);
  UPDATE public.social_conversations SET last_message_at = clock_timestamp() WHERE id = $1 RETURNING '{}'::jsonb $$;
CREATE FUNCTION public.fn_ca_guard_watchlist() RETURNS text[] LANGUAGE sql AS $$ SELECT '{}'::text[] $$;
CREATE FUNCTION public.fn_ca_declare_guard_redefinition(text, text) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, status text);
CREATE TABLE public.ca_diamond_arena_owner_closure (closed boolean, club_id uuid);
CREATE TABLE smarter_private.tournament_abort_targets (tournament_id uuid, settled_at timestamptz);
CREATE FUNCTION public.fn_ca_tournament_demand_start(uuid, timestamptz) RETURNS timestamptz LANGUAGE sql AS $$ SELECT $2 $$;
CREATE FUNCTION public.fn_ca_operator_floor_park_holds(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_new_tournament_starts_blocked() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_tournament_management_readiness_for_row(p jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"state":"ready"}'::jsonb $$;
-- The installed body: durations as he reads them.
CREATE OR REPLACE FUNCTION smarter_private.ca_plain_duration(p_span interval) RETURNS text LANGUAGE sql AS $$
  SELECT CASE
    WHEN s.n < 120 THEN s.n || CASE WHEN s.n = 1 THEN ' second' ELSE ' seconds' END
    WHEN s.n < 7200 THEN (s.n / 60) || ' minutes'
    ELSE (s.n / 3600) || ' hours ' || ((s.n % 3600) / 60) || ' minutes' END
    FROM (SELECT greatest(0, floor(extract(epoch FROM p_span)))::bigint AS n) AS s $$;
