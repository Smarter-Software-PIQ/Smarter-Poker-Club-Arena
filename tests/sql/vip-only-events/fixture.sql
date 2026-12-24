-- What the doors read before they reach the money. The till itself (fn_tournament_entry_split)
-- raises, so "admitted" is a fact and nothing past the gate is imitated. Test fixture only.
\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, is_vip boolean, vip_tier text, vip_expires_at timestamptz,
  is_horse boolean, display_name text, username text);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text);
CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY, status text, buy_in_amount numeric, buy_in_fee numeric, max_players integer,
  current_players integer DEFAULT 0, late_reg_levels integer, late_reg_mins integer, current_level integer,
  started_at timestamptz, club_id uuid, name text, prize_pool_finalized boolean, is_bounty boolean,
  is_pko boolean, is_mystery_bounty boolean, bounty_amount numeric, start_time timestamptz,
  authorized_to_register boolean, is_vip_only boolean, early_bird_enabled boolean, early_bird_chips integer,
  variant text);
CREATE TABLE public.tournament_players (id uuid, tournament_id uuid, user_id uuid, status text);
CREATE TABLE public.tournament_tickets (id uuid);
CREATE TABLE public.tournament_escrow (id uuid);
CREATE TABLE public.tournament_schedules (
  id uuid PRIMARY KEY, union_id uuid, club_id uuid, name text, description text, active boolean,
  days_of_week integer[], start_times_utc text[], interval_minutes integer, config jsonb,
  created_by uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), time_zone text);
CREATE TABLE public.premium_feature_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, feature_key text, expires_at timestamptz,
  created_at timestamptz DEFAULT now());
CREATE TABLE public.fixture_trials (user_id uuid, started_at timestamptz, ends_at timestamptz);

CREATE FUNCTION public.fn_ca_tournament_unit_cents(uuid) RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
CREATE FUNCTION public.fn_ca_lock_mtt_admission_contract() RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_ca_tournament_is_unlimited(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.fn_tournament_entry_cap_reached(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_flight_registration_open(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.is_club_admin(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_tournament_entry_split(numeric, numeric, numeric, boolean)
 RETURNS TABLE(charge numeric, prize numeric, bounty numeric, rake numeric) LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'reached the till'; END $$;
CREATE FUNCTION public.fn_vip_monthly_allowances() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT '{"rabbit_hunt":500,"time_bank_seconds":4000,"throwable":500}'::jsonb $$;
CREATE FUNCTION public.fn_vip_trial_window(p_user_id uuid)
 RETURNS TABLE(started_at timestamptz, ends_at timestamptz) LANGUAGE sql STABLE AS $$
  SELECT t.started_at, t.ends_at FROM public.fixture_trials t WHERE t.user_id = p_user_id $$;

-- The one step of production's rederive this migration changes: the rematch core is the self core
-- with the payer as a parameter.
CREATE SCHEMA smarter_private;
CREATE FUNCTION smarter_private.heads_up_rematch_rederive() RETURNS jsonb LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp' AS $f$
DECLARE
  d text := pg_get_functiondef('public.fn_register_for_tournament_before_atomic_capacity_20260907(uuid,boolean)'::regprocedure);
BEGIN
  d := replace(d,
    'FUNCTION public.fn_register_for_tournament_before_atomic_capacity_20260907(p_tournament_id uuid, p_seat_first_internal boolean DEFAULT false)',
    'FUNCTION public.fn_ca_rematch_register_core_for_payer(p_tournament_id uuid, p_seat_first_internal boolean, p_payer uuid)');
  d := replace(d, 'v_uid uuid := auth.uid();',
    'v_uid uuid := p_payer; -- HEADS UP REMATCH: the consenting payer, not the caller');
  EXECUTE d;
  RETURN jsonb_build_object('ok', true);
END $f$;
CREATE FUNCTION public.fn_ca_settlement_lane_doctrine() RETURNS jsonb LANGUAGE sql AS $$
  SELECT '{"ok": true}'::jsonb $$;
