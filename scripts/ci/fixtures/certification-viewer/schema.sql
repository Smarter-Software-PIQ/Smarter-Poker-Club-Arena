-- The tables and helpers the five roster readers touch. Money helpers answer zero;
-- who sees whom is decided by production's own functions (production-functions-20261231.json).
SET check_function_bodies = off;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
GRANT USAGE ON SCHEMA auth, smarter_private TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('test.role', true), '') $$;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, deleted_at timestamptz, banned_until timestamptz,
  raw_user_meta_data jsonb DEFAULT '{}', raw_app_meta_data jsonb DEFAULT '{}');
CREATE TABLE public.profiles (id uuid PRIMARY KEY, email text, username text, alias text, display_name text,
  first_name text, last_name text, full_name text, display_name_preference text, use_real_name boolean,
  arena_avatar_url text, avatar_url text, status text, created_at timestamptz, level integer, is_vip boolean,
  vip_tier text, vip_expires_at timestamptz, is_horse boolean, is_admin boolean DEFAULT false,
  player_number text, is_online boolean, last_seen timestamptz, last_login timestamptz);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.profiles TO authenticated, service_role;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text, owner_id uuid);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text, agent_id uuid, status text,
  chip_balance numeric DEFAULT 0, promo_balance numeric DEFAULT 0, joined_at timestamptz DEFAULT '2026-12-31',
  last_active_at timestamptz, nickname text, notes text, display_name text, updated_at timestamptz,
  player_rakeback_pct numeric, player_rakeback_explicit boolean);
CREATE TABLE public.agents (id uuid, club_id uuid, user_id uuid, status text, commission_rate numeric,
  player_rakeback_rate numeric, agent_wallet_balance numeric, promo_wallet_balance numeric);
CREATE TABLE public.tables (id uuid, club_id uuid, name text, stakes text, status text, tournament_id uuid,
  is_deleted boolean);
CREATE TABLE public.table_seats (table_id uuid, club_id uuid, user_id uuid, left_at timestamptz, joined_at timestamptz);
CREATE TABLE public.chip_transactions (club_id uuid, from_user_id uuid, to_user_id uuid, amount numeric,
  transaction_type text, created_at timestamptz);
CREATE TABLE public.club_member_daily_facts_state (singleton boolean, initialized boolean);
INSERT INTO public.club_member_daily_facts_state VALUES (true, true);
CREATE TABLE public.club_member_daily_facts (hands bigint, is_mtt boolean, net numeric);
CREATE TABLE public.ca_stats_member_record_daily_facts (club_id uuid, user_id uuid, hands bigint, accounting_cutoff timestamptz);
CREATE FUNCTION public.fn_club_scope_ids(p uuid) RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY[p] $$;
CREATE FUNCTION public.fn_ca_launch_accounting_cutoff(text, uuid) RETURNS timestamptz LANGUAGE sql AS $$ SELECT NULL::timestamptz $$;
CREATE FUNCTION public.ca_club_member_fee_totals(p uuid, a date DEFAULT NULL, b date DEFAULT NULL, u uuid DEFAULT NULL)
  RETURNS TABLE(user_id uuid, cash_fees numeric, tournament_fees numeric, total_fees numeric) LANGUAGE sql
  AS $$ SELECT NULL::uuid, 0::numeric, 0::numeric, 0::numeric WHERE false $$;
CREATE FUNCTION public.ca_club_member_chicago_fee_totals(p uuid, a date, b date, u uuid)
  RETURNS TABLE(user_id uuid, cash_fees numeric, tournament_fees numeric, total_fees numeric) LANGUAGE sql
  AS $$ SELECT NULL::uuid, 0::numeric, 0::numeric, 0::numeric WHERE false $$;
CREATE FUNCTION public.ca_member_record_chicago_facts(uuid, uuid, date, date) RETURNS SETOF public.club_member_daily_facts
  LANGUAGE sql AS $$ SELECT * FROM public.club_member_daily_facts $$;
CREATE FUNCTION public.ca_member_activity_tx_totals(uuid, uuid[], timestamptz, timestamptz)
  RETURNS TABLE(claimed_back numeric, sent_out numeric) LANGUAGE sql AS $$ SELECT 0::numeric, 0::numeric $$;
-- Returns how many people it was given, so a hidden or shown identity is visible in the answer.
CREATE FUNCTION public.ca_member_activity_group(uuid, p uuid[], date, date) RETURNS jsonb LANGUAGE sql
  AS $$ SELECT jsonb_build_object('hands', cardinality(p)) $$;
CREATE FUNCTION public.ca_club_member_jackpot_money(uuid, uuid, timestamptz, timestamptz, text DEFAULT NULL)
  RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
CREATE FUNCTION public.ca_club_member_tournament_money(uuid, uuid, timestamptz, timestamptz)
  RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
CREATE FUNCTION public.fn_player_rakeback_rate(uuid, uuid, numeric) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_union_overseer_of_record(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
