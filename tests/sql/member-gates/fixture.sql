-- The smallest database the three member gates can run in: production's column
-- names, types, grants and row policies (read 2026-12-23) for the tables they
-- touch. fn_vip_entitlement answers what the test says, with production's
-- signature. production.sql loads the real bodies on top. Test fixture only.
\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;

CREATE TABLE public.profiles (id uuid PRIMARY KEY);
CREATE TABLE public.fixture_entitlement (user_id uuid PRIMARY KEY, included boolean);
CREATE FUNCTION public.fn_vip_entitlement(p_user_id uuid, p_at timestamptz DEFAULT now())
 RETURNS TABLE(state text, is_vip boolean, starts_at timestamptz, ends_at timestamptz,
               features jsonb, allowances jsonb, meter_source text, meter_key text,
               metered_from timestamptz, pass_ends_at timestamptz)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
  SELECT CASE WHEN f.included THEN 'pass' ELSE 'none' END, false, null::timestamptz, null::timestamptz,
         jsonb_build_object('player_notes', f.included, 'full_hand_history', f.included,
                            'advanced_stats', f.included),
         null::jsonb, null::text, null::text, null::timestamptz, null::timestamptz
    FROM public.fixture_entitlement f WHERE f.user_id = p_user_id $$;
REVOKE ALL ON FUNCTION public.fn_vip_entitlement(uuid, timestamptz) FROM PUBLIC;

CREATE TABLE public.player_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, notes text,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
  target_user_id uuid, color_label text, tags text[], kind text NOT NULL DEFAULT 'online',
  UNIQUE (user_id, target_user_id));
ALTER TABLE public.player_notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON public.player_notes USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.player_notes TO anon, authenticated;

CREATE TABLE public.clubs (id uuid PRIMARY KEY, asset text DEFAULT 'chips', lifecycle_status text);
CREATE TABLE public.tables (id uuid PRIMARY KEY, club_id uuid, is_anonymous boolean);
CREATE TABLE public.hand_history (
  id uuid PRIMARY KEY, winner_name text, pot_size numeric(12,2), created_at timestamptz,
  table_id uuid, tournament_id uuid, hand_number integer, game_variant text,
  small_blind numeric(12,2), big_blind numeric(12,2), rake_amount numeric(12,2),
  community_cards text[], winners jsonb, players jsonb, actions jsonb, summary text,
  bbj_amount numeric(12,2) NOT NULL DEFAULT 0, source text, hand_name text, seed text, version text,
  started_at timestamptz, ended_at timestamptz, hole_cards jsonb, board jsonb,
  reported boolean NOT NULL DEFAULT false, reported_at timestamptz, button_seat smallint,
  has_human boolean, community_cards2 text[], pots jsonb, showdown jsonb, rit_boards jsonb,
  community_cards3 text[], bomb_pot jsonb, daily_mission_events jsonb, winners_by_board jsonb,
  kill_pot jsonb, cash_rake_policy jsonb, horse_exploit_recorded boolean NOT NULL DEFAULT false,
  horse_exploit_dealt_count smallint, public_memory_domain jsonb, cadence jsonb, engine_build text);
ALTER TABLE public.hand_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY hand_history_authenticated_select ON public.hand_history FOR SELECT TO authenticated
  USING (players @> jsonb_build_array(jsonb_build_object('userId', (SELECT auth.uid())::text)));
GRANT SELECT ON public.hand_history TO anon, authenticated;
GRANT ALL ON public.hand_history TO service_role;
CREATE TABLE public.ca_hand_facts (
  hand_id uuid, user_id uuid, club_id uuid, tournament_id uuid, played_at timestamptz,
  invested numeric, returned numeric, net numeric, hero_in_position boolean, effective_stack_bb_at_deal numeric,
  three_bet boolean, four_bet boolean, cbet_flop boolean,
  three_bet_opportunity boolean, four_bet_opportunity boolean, steal_opportunity boolean, stole boolean,
  squeeze_opportunity boolean, squeezed boolean, blind_defense_opportunity boolean, defended_blind boolean,
  cbet_flop_opportunity boolean, barrel_turn_opportunity boolean, barreled_turn boolean,
  barrel_river_opportunity boolean, barreled_river boolean, check_raise_opportunity boolean, check_raised boolean,
  donk_opportunity boolean, donk_bet boolean, probe_opportunity boolean, probe_bet boolean,
  aggressive_actions_preflop smallint, passive_actions_preflop smallint, aggressive_actions_flop smallint,
  passive_actions_flop smallint, aggressive_actions_turn smallint, passive_actions_turn smallint,
  aggressive_actions_river smallint, passive_actions_river smallint, PRIMARY KEY (hand_id, user_id));
CREATE TABLE public.ca_hand_flags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), hand_id uuid, club_id uuid, table_id uuid,
  hand_number bigint, flagged_by uuid, note text, status text DEFAULT 'open', operator_note text,
  reviewed_by uuid, reviewed_at timestamptz, created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(), UNIQUE (hand_id, flagged_by));
CREATE TABLE public.ca_observed_hands (viewer_id uuid, hand_id uuid, table_id uuid, hand_number bigint, observed_at timestamptz);
CREATE TABLE public.ca_hand_alias_secret (id boolean PRIMARY KEY, secret uuid);
INSERT INTO public.ca_hand_alias_secret VALUES (true, gen_random_uuid());
CREATE FUNCTION public.fn_ca_anonymous_hand_names(p_value jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT p_value $$;
CREATE FUNCTION public.fn_poker_arena_context(p_club_key text) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid()) THEN
    RAISE EXCEPTION 'Authentication Required' USING ERRCODE = '28000';
  END IF;
  RETURN '{"member":true}'::jsonb;
END $$;
CREATE FUNCTION public.ca_stats_calendar_bounds(p_days integer, p_tz text, p_at timestamptz DEFAULT now())
 RETURNS TABLE(range_days integer, range_tz text, from_at timestamptz, to_at timestamptz)
 LANGUAGE sql STABLE AS $$ SELECT p_days, p_tz, null::timestamptz, null::timestamptz $$;
CREATE TABLE public.hand_clip_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), hand_id uuid, author_id uuid, kind text, style text,
  state text DEFAULT 'queued', auto_publish boolean, publication_key text, caption text, requested_by uuid,
  video_url text, poster_url text, duration_ms integer, width integer, height integer, frames integer,
  render_ms integer, social_post_id uuid, social_reel_id uuid, error text, created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(), claimed_at timestamptz, rendered_at timestamptz,
  published_at timestamptz, UNIQUE (hand_id, author_id, style));
