-- What the dumped tables and bodies need around them. Nothing here reaches production.
-- Two money doors are stand-ins, each proved by its own suite: a cancelled event
-- with no entrants, and a cash-out to the club wallet the seat was bought from.
DO $r$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN CREATE ROLE postgres SUPERUSER LOGIN; END IF;
END $r$;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
SET check_function_bodies = off;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(auth.jwt() ->> 'sub', '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT auth.jwt() ->> 'role' $$;
CREATE FUNCTION public.uuid_generate_v4() RETURNS uuid LANGUAGE sql AS $$ SELECT gen_random_uuid() $$;
CREATE FUNCTION smarter_private.fn_time_ordered_uuid() RETURNS uuid LANGUAGE sql AS $$ SELECT gen_random_uuid() $$;
CREATE FUNCTION smarter_private.f06_new_lifecycle() RETURNS bigint LANGUAGE sql AS $$ SELECT 1::bigint $$;
CREATE FUNCTION public.fn_bbj_default_mini_floor() RETURNS numeric LANGUAGE sql AS $$ SELECT 5000::numeric $$;
CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid() IS NULL $$;
CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.fn_is_union_overseer(p_union uuid, p_user uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM public.unions WHERE id = p_union AND owner_id = p_user) $$;
CREATE FUNCTION public.fn_is_club_admin_uid(p_club uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM public.clubs WHERE id = p_club AND owner_id = auth.uid()) $$;
CREATE FUNCTION public.fn_ca_diamond_economic_on(text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_poker_diamond_jackpot_bank(uuid, text) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
CREATE TABLE public.poker_diamond_jackpot_pools (id uuid, arena_id uuid, status text);
CREATE TABLE public.club_display_member_boost (club_id uuid, boost integer);
CREATE TABLE public.ca_declared_money_triggers (table_name text, trigger_name text, note text, PRIMARY KEY (table_name, trigger_name));
CREATE FUNCTION public.fn_ca_owner_nightly_20k_admitted(anyelement, anyelement) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_midway_free_buy_conversion_transition(jsonb, jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE TABLE smarter_private.tournament_abort_targets (tournament_id uuid, state text, receipt jsonb, quiescence jsonb);
CREATE TABLE public.engine_tournament_leases (tournament_id uuid, protocol_version integer, heartbeat_at timestamptz, lease_generation bigint);
CREATE TABLE public.tournament_escrow (tournament_id uuid, enforced boolean, closed_at timestamptz, prize_balance numeric, bounty_balance numeric, fee_balance numeric);
CREATE FUNCTION public.fn_engine_lease_stale_seconds() RETURNS double precision LANGUAGE sql AS $$ SELECT 30::double precision $$;
CREATE FUNCTION public.atomic_cancel_tournament(p_id uuid, p_actor uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.tournament_players WHERE tournament_id = p_id) THEN
    RAISE EXCEPTION 'this stand-in cancels an event with no entrants only';
  END IF;
  UPDATE public.tournaments SET status = 'CANCELLED' WHERE id = p_id;
  RETURN jsonb_build_object('ok', true);
END $$;
CREATE FUNCTION public.atomic_credit_wallet_and_log(
  p_user uuid, p_amount numeric, p_kind text, p_note text, p_table uuid, p_hand uuid, p_seat uuid, p_key text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.club_members m SET chip_balance = m.chip_balance + p_amount
    FROM public.table_seats s WHERE s.id = p_seat AND m.club_id = s.club_id AND m.user_id = p_user;
  IF NOT FOUND THEN RAISE EXCEPTION 'no wallet for seat %', p_seat; END IF;
  UPDATE public.table_seats SET stack = 0 WHERE id = p_seat;
END $$;
CREATE FUNCTION public.fn_club_membership_lock(p_user_id uuid) RETURNS void LANGUAGE sql AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(p_user_id::text, 77431)) $$;
CREATE TABLE public.club_level_thresholds (level smallint PRIMARY KEY, min_members integer, tier text, tier_label text);
INSERT INTO public.club_level_thresholds(level, min_members) VALUES (1, 0), (2, 5), (3, 10), (4, 15);
CREATE FUNCTION public.fn_ca_launch_accounting_cutoff(text, uuid) RETURNS timestamptz LANGUAGE sql AS $$ SELECT NULL::timestamptz $$;
CREATE FUNCTION public.fn_accounting_agent_terms_at(uuid, uuid, timestamptz) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
CREATE TABLE public.settlement_periods (id uuid, club_id uuid, union_id uuid, start_at timestamptz, end_at timestamptz);
CREATE TABLE public.accounting_rakeback_period_calculations (club_id uuid, coordinator_union_id uuid, period_start date, period_end date);
CREATE FUNCTION public.fn_ca_satellite_display_name(uuid, uuid) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
CREATE FUNCTION public.fn_ca_text_without_dollar(text) RETURNS text LANGUAGE sql AS $$ SELECT $1 $$;
CREATE FUNCTION public.fn_ca_diamond_guarantee_copy(text) RETURNS text LANGUAGE sql AS $$ SELECT $1 $$;
CREATE FUNCTION public.fn_ca_mtt_late_registration_minutes(jsonb, integer) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
CREATE FUNCTION public.fn_safe_jsonb_array(text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
CREATE FUNCTION public.fn_ca_provisional_payout_structure(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
