-- Native PostgreSQL fixture for Wave 3 DB security verification:
--  1. Operator security audit log immutability, RBAC, and automatic triggers.
--  2. Anon-executable SECURITY DEFINER grant revocations and pg_temp search_path pinning.
--  3. Concurrent / TOCTOU race proofs (daily diamond bonus, promo claim, cashier send).
--  4. Account-closure (fn_close_account) PII sweep & financial ledger preservation.

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE ROLE authenticator LOGIN NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;

CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS smarter_private;

REVOKE ALL ON SCHEMA smarter_private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA smarter_private TO service_role;
GRANT USAGE ON SCHEMA auth, public, extensions TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(auth.jwt() ->> 'sub', '')::uuid
$$;

CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(auth.jwt() ->> 'role', ''), current_user)
$$;

GRANT EXECUTE ON FUNCTION auth.jwt(), auth.uid(), auth.role() TO anon, authenticated, service_role;

-- ---- Core tables matching production columns --------------------------------

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY,
  full_name text,
  display_name text,
  first_name text,
  last_name text,
  username text,
  email text,
  phone text,
  bio text,
  city text,
  state text,
  country text,
  alias text,
  status_text text,
  avatar_url text,
  cover_photo_url text,
  arena_avatar_url text,
  website text,
  twitter text,
  instagram text,
  tiktok text,
  telegram text,
  hendon_url text,
  home_casino text,
  favorite_venue uuid,
  home_poker_club uuid,
  favorite_game text,
  favorite_hand text,
  favorite_hand_plo text,
  favorite_hand_type text,
  birthday date,
  birth_year integer,
  notification_token text,
  referral_code text,
  player_tags text[] NOT NULL DEFAULT '{}',
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  app_settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  hub_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  friend_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  store_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  messenger_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  reels_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  poker_near_me_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  bankroll_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  memory_games_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  news_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  video_library_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  role text DEFAULT 'player',
  is_admin boolean DEFAULT false,
  is_vip boolean DEFAULT false,
  vip_tier text,
  vip_expires_at timestamptz,
  is_online boolean DEFAULT false,
  status text DEFAULT 'active',
  diamonds bigint NOT NULL DEFAULT 0,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.users (
  id uuid PRIMARY KEY,
  username text,
  email text,
  avatar_url text,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.ca_emergency_money_freeze (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opened_at timestamptz NOT NULL DEFAULT now(),
  opened_by uuid,
  opened_by_label text NOT NULL,
  reason text NOT NULL,
  cleared_at timestamptz,
  cleared_by uuid,
  cleared_by_label text,
  clear_reason text
);

CREATE TABLE public.role_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid,
  old_role text,
  new_role text NOT NULL,
  changed_by uuid,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.clubs (
  id uuid PRIMARY KEY,
  owner_id uuid,
  lifecycle_status text NOT NULL DEFAULT 'active',
  asset text NOT NULL DEFAULT 'chips',
  chip_treasury numeric NOT NULL DEFAULT 0,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.unions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid
);

CREATE TABLE public.club_members (
  club_id uuid NOT NULL REFERENCES public.clubs(id),
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  role text NOT NULL DEFAULT 'member',
  status text NOT NULL DEFAULT 'active',
  is_active boolean NOT NULL DEFAULT true,
  membership_lifecycle_status text NOT NULL DEFAULT 'active',
  display_name text,
  departed_at timestamptz,
  departed_by uuid,
  departure_reason text,
  chip_balance numeric NOT NULL DEFAULT 0,
  held_chips numeric NOT NULL DEFAULT 0,
  locked_chips numeric NOT NULL DEFAULT 0,
  promo_balance numeric NOT NULL DEFAULT 0,
  credit_used numeric NOT NULL DEFAULT 0,
  diamonds numeric NOT NULL DEFAULT 0,
  agent_id uuid,
  parent_agent_id uuid,
  updated_at timestamptz DEFAULT now(),
  PRIMARY KEY (club_id, user_id)
);

CREATE TABLE public.agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES public.clubs(id),
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  agent_wallet_balance numeric NOT NULL DEFAULT 0,
  promo_wallet_balance numeric NOT NULL DEFAULT 0,
  updated_at timestamptz DEFAULT now(),
  UNIQUE (club_id, user_id)
);

CREATE TABLE public.wallets (
  user_id uuid PRIMARY KEY,
  balance numeric NOT NULL DEFAULT 0,
  locked_balance numeric NOT NULL DEFAULT 0
);

CREATE TABLE public.table_seats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  left_at timestamptz
);

CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'COMPLETED'
);

CREATE TABLE public.tournament_players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES public.tournaments(id),
  user_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'eliminated'
);

CREATE TABLE public.tournament_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  holder_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'used'
);

CREATE TABLE public.cashout_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid,
  agent_id uuid,
  status text NOT NULL DEFAULT 'completed',
  completed_at timestamptz DEFAULT now()
);

CREATE TABLE public.chip_escrow (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid,
  released_at timestamptz DEFAULT now()
);

CREATE TABLE public.chip_escrow_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  status text NOT NULL DEFAULT 'released'
);

CREATE TABLE public.chip_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid,
  approver_id uuid,
  status text NOT NULL DEFAULT 'completed',
  op_id uuid
);

CREATE TABLE public.cashier_rpc_operation_intents (
  operation_id uuid PRIMARY KEY,
  actor_user_id uuid NOT NULL,
  action text NOT NULL,
  club_id uuid,
  operation_intent jsonb NOT NULL,
  intent_fingerprint text NOT NULL,
  receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE public.chip_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid,
  from_user_id uuid,
  to_user_id uuid,
  amount numeric NOT NULL,
  transaction_type text NOT NULL,
  notes text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  balance_after numeric,
  reversible_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_chip_tx_op_id
  ON public.chip_transactions (club_id, transaction_type, from_user_id, (metadata ->> 'op_id'))
  WHERE metadata ? 'op_id';

CREATE TABLE public.chip_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  performed_by uuid,
  from_type text NOT NULL,
  from_entity_id uuid,
  to_type text NOT NULL,
  to_entity_id uuid,
  amount numeric NOT NULL,
  category text NOT NULL,
  status text NOT NULL DEFAULT 'posted',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.audit_trail (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL,
  actor_role text NOT NULL,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid,
  club_id uuid,
  before_state jsonb,
  after_state jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.gdpr_deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  reason text,
  status text NOT NULL,
  anonymized_at timestamptz,
  summary jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---- Personal / PII tables swept by fn_close_account ------------------------

CREATE TABLE public.friendships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  friend_id uuid NOT NULL
);

CREATE TABLE public.friend_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL,
  recipient_id uuid NOT NULL
);

CREATE TABLE public.user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  ip_address text
);

CREATE TABLE public.user_mfa_factors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  secret text
);

CREATE TABLE public.account_sign_in_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  device_hash text NOT NULL
);

CREATE TABLE public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  endpoint text NOT NULL
);

CREATE TABLE public.user_notification_preferences (
  user_id uuid PRIMARY KEY,
  email_opt_in boolean DEFAULT true
);

CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  title text
);

CREATE TABLE public.accounting_invoice_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid REFERENCES public.notifications(id)
);

CREATE TABLE public.push_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_notification_id uuid REFERENCES public.notifications(id)
);

CREATE TABLE public.user_avatars (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  image_url text
);

CREATE TABLE public.user_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  url text
);

CREATE TABLE public.user_albums (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  title text
);

-- ---- Daily bonus + promo code tables ----------------------------------------

CREATE TABLE public.ca_daily_bonus_days (
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  bonus_date date NOT NULL,
  streak integer NOT NULL DEFAULT 1,
  cycle_day integer NOT NULL DEFAULT 1,
  tiles jsonb NOT NULL,
  first_claimed_at timestamptz,
  PRIMARY KEY (user_id, bonus_date)
);

CREATE TABLE public.ca_daily_bonus_claims (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  bonus_date date NOT NULL,
  slot integer NOT NULL,
  request_id uuid NOT NULL,
  tile jsonb NOT NULL,
  granted jsonb NOT NULL,
  result jsonb NOT NULL,
  claimed_from jsonb,
  UNIQUE (user_id, request_id),
  UNIQUE (user_id, bonus_date, slot)
);

CREATE TABLE public.diamond_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  amount integer NOT NULL,
  reference_id text NOT NULL UNIQUE,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.feature_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  feature text NOT NULL,
  cost integer NOT NULL,
  usage_type text NOT NULL,
  uses_remaining integer NOT NULL,
  expires_at timestamptz,
  source text
);

CREATE TABLE public.diamond_bonus_spin_tickets (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  bonus_date date NOT NULL,
  streak integer NOT NULL
);

CREATE TABLE public.player_boosts (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  kind text NOT NULL,
  factor numeric NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  source text,
  claim_id uuid
);

CREATE TABLE public.promo_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  description text,
  reward_type text NOT NULL DEFAULT 'diamonds',
  reward_value numeric NOT NULL DEFAULT 100,
  is_active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  max_uses integer,
  times_used integer NOT NULL DEFAULT 0
);

CREATE TABLE public.promo_code_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  promo_code_id uuid NOT NULL REFERENCES public.promo_codes(id),
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (promo_code_id, user_id)
);

-- ---- Trigger target for fn_tournament_fee_names_its_player ------------------

CREATE TABLE public.rake_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid,
  is_tournament boolean DEFAULT false,
  rake_amount numeric DEFAULT 0,
  player_contributions jsonb,
  rake_method text,
  metadata jsonb DEFAULT '{}'::jsonb
);

CREATE TABLE public.social_posts (id uuid PRIMARY KEY);
CREATE TABLE public.social_reels (id uuid PRIMARY KEY);

CREATE OR REPLACE FUNCTION public.fn_tournament_fee_names_its_player()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid text := NEW.metadata->>'user_id';
  v_pc  jsonb;
BEGIN
  IF v_uid ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    NEW.player_contributions := jsonb_build_object(v_uid, NEW.rake_amount);
  ELSIF NEW.tournament_id IS NOT NULL THEN
    SELECT jsonb_object_agg(tp.user_id::text, NEW.rake_amount) INTO v_pc
      FROM public.tournament_players tp
     WHERE tp.tournament_id = NEW.tournament_id AND tp.user_id IS NOT NULL;
    IF v_pc IS NOT NULL THEN
      NEW.player_contributions := v_pc;
    END IF;
  END IF;
  IF NEW.player_contributions IS NOT NULL THEN
    NEW.rake_method := COALESCE(NEW.rake_method, 'DEALT_EQUAL');
  END IF;
  RETURN NEW;
END;
$function$;
-- Deliberately mirror pre-migration production ACL (anon + PUBLIC granted).
GRANT EXECUTE ON FUNCTION public.fn_tournament_fee_names_its_player() TO PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_tournament_fee_names_its_player
  BEFORE INSERT ON public.rake_records
  FOR EACH ROW
  WHEN ((NEW.is_tournament IS TRUE) AND (NEW.player_contributions IS NULL) AND (NEW.rake_amount > (0)::numeric))
  EXECUTE FUNCTION public.fn_tournament_fee_names_its_player();

-- ---- Stubs of anon-executable functions tested for search_path & PUBLIC revoke

CREATE OR REPLACE FUNCTION public.check_username_available(p_username text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$ SELECT true $$;
GRANT EXECUTE ON FUNCTION public.check_username_available(text) TO anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.check_username_available(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.fn_global_leaderboard_period(
  p_metric text, p_period text, p_limit integer, p_offset integer
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT '[]'::jsonb $$;
GRANT EXECUTE ON FUNCTION public.fn_global_leaderboard_period(text, text, integer, integer) TO PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_user_rank_global_period(
  p_user_id uuid, p_metric text, p_period text
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$ SELECT '{}'::jsonb $$;
GRANT EXECUTE ON FUNCTION public.fn_user_rank_global_period(uuid, text, text) TO PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_daily_challenge()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$ SELECT '{}'::jsonb $$;
GRANT EXECUTE ON FUNCTION public.get_daily_challenge() TO PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_home_is_group_staff(p_caller uuid, p_group_id uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT false $$;
GRANT EXECUTE ON FUNCTION public.fn_home_is_group_staff(uuid, uuid) TO PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_club_leaderboard_period_v2(
  p_club_id uuid, p_metric text, p_period text, p_limit integer, p_offset integer
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT '[]'::jsonb $$;
GRANT EXECUTE ON FUNCTION public.fn_club_leaderboard_period_v2(uuid, text, text, integer, integer) TO PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_club_tournament_leaderboard_folded(p_club_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT '[]'::jsonb $$;
GRANT EXECUTE ON FUNCTION public.fn_club_tournament_leaderboard_folded(uuid) TO PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_home_group_public_detail(
  p_slug_or_id text, p_viewer_id uuid, p_inactivity_days integer
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$ SELECT '{}'::jsonb $$;
GRANT EXECUTE ON FUNCTION public.get_home_group_public_detail(text, uuid, integer) TO PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_venue_public_detail(
  p_venue_slug text, p_venue_id integer, p_caller_user_id uuid
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$ SELECT '{}'::jsonb $$;
GRANT EXECUTE ON FUNCTION public.get_venue_public_detail(text, integer, uuid) TO PUBLIC, anon, authenticated, service_role;

-- ---- Minimal helpers needed by real production RPC bodies -------------------

CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT auth.role() = 'service_role' OR current_user = 'postgres'
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_require_second_factor() RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
CREATE OR REPLACE FUNCTION public.fn_ca_launch_accounting_accepts(p_club uuid, p_ts timestamptz) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE OR REPLACE FUNCTION public.fn_club_bank_role(p_club_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT role FROM public.club_members WHERE club_id = p_club_id AND user_id = auth.uid() LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.fn_club_cashier_can_transact(p_club_id uuid, p_actor uuid, p_to uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE OR REPLACE FUNCTION public.fn_ca_declare_ledger(
  p_cat text, p_from text, p_club uuid, p_other uuid, p_key text, p_skip text[]
) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
CREATE OR REPLACE FUNCTION public.fn_ensure_agent_row(p_club uuid, p_user uuid, p_role text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO public.agents (club_id, user_id) VALUES (p_club, p_user)
  ON CONFLICT (club_id, user_id) DO UPDATE SET updated_at = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
CREATE OR REPLACE FUNCTION public.fn_ca_gdpr_financial_precheck(p_user_id uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('clear', true, 'blockers', '[]'::jsonb)
$$;

-- Daily bonus helpers matching production contracts
CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_claimed_from(p_client jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT COALESCE(p_client, '{}'::jsonb)
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_eligibility(p_uid uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'ok' $$;
CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_refuse(
  p_uid uuid, p_today date, p_slot integer, p_reason text, p_detail jsonb, p_from jsonb
) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('success', false, 'reason', p_reason, 'slot', p_slot)
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_open_day(p_uid uuid, p_today date)
RETURNS public.ca_daily_bonus_days LANGUAGE plpgsql AS $$
DECLARE v_row public.ca_daily_bonus_days;
BEGIN
  INSERT INTO public.ca_daily_bonus_days (user_id, bonus_date, streak, cycle_day, tiles)
  VALUES (
    p_uid, p_today, 1, 1,
    jsonb_build_array(jsonb_build_object('slot', 1, 'kind', 'diamonds', 'diamonds', 50, 'vip_only', false))
  )
  ON CONFLICT (user_id, bonus_date) DO NOTHING;
  SELECT * INTO v_row FROM public.ca_daily_bonus_days WHERE user_id = p_uid AND bonus_date = p_today;
  RETURN v_row;
END $$;
CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_roll_lucky() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_velocity_check(p_today date, p_from jsonb) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_budget_check(p_today date) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;

CREATE OR REPLACE FUNCTION public.award_diamonds_v2(
  p_user_id uuid, p_source text, p_ref text, p_other uuid, p_meta jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_amt integer := COALESCE((p_meta ->> 'bonus_diamonds')::integer, 0);
  v_after bigint;
BEGIN
  INSERT INTO public.diamond_transactions (user_id, amount, reference_id, metadata)
  VALUES (p_user_id, v_amt, p_ref, p_meta);
  UPDATE public.profiles SET diamonds = diamonds + v_amt WHERE id = p_user_id RETURNING diamonds INTO v_after;
  RETURN jsonb_build_object('success', true, 'awarded', v_amt, 'balance_after', v_after);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'reason', 'duplicate_reference');
END $$;

GRANT EXECUTE ON FUNCTION public.fn_caller_session_is_live(), public.fn_caller_is_engine() TO anon, authenticated, service_role;
