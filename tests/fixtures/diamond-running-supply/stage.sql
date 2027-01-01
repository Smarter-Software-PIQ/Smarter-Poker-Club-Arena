-- What the six Diamond writers touch beyond the tournament lane schema
-- (tests/sql/diamond-tournament-lane-schema.sql). Isolated PostgreSQL 17 only.
-- Columns are production's (read 2027-01-01). The small functions the writers
-- call are fixture reductions; the writers themselves are production's own text.
CREATE SCHEMA smarter_private;
ALTER TABLE public.profiles ADD diamond_balance numeric, ADD created_at timestamptz DEFAULT now();
ALTER TABLE public.ca_mint_ledger ALTER supply_after SET NOT NULL, ADD performed_by uuid,
  ADD performed_by_label text, ADD chip_ledger_id uuid, ADD origin text;
CREATE INDEX ON public.ca_mint_ledger (holder_id);
CREATE INDEX ON public.ca_mint_ledger (created_at) WHERE origin = 'baseline';
CREATE TABLE public.diamond_spin_days (
  owner_id uuid, day date, status text NOT NULL DEFAULT 'open', pending_diamonds bigint NOT NULL DEFAULT 0,
  entry_diamonds bigint NOT NULL DEFAULT 0, bonus_diamonds bigint NOT NULL DEFAULT 0,
  mint_entry_diamonds bigint NOT NULL DEFAULT 0, diamond_prizes bigint NOT NULL DEFAULT 0,
  throwables bigint NOT NULL DEFAULT 0, time_banks bigint NOT NULL DEFAULT 0, rabbit_hunts bigint NOT NULL DEFAULT 0,
  other_expenses bigint NOT NULL DEFAULT 0, movement_count bigint NOT NULL DEFAULT 0, settled_net bigint,
  wallet_transaction_id uuid, notification_id uuid, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz, profit_burn_bps integer NOT NULL DEFAULT 0, profit_burn bigint NOT NULL DEFAULT 0,
  credited_net bigint, PRIMARY KEY (owner_id, day));
CREATE TABLE public.diamond_spin_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), operation_id text NOT NULL UNIQUE, owner_id uuid NOT NULL,
  day date NOT NULL, club_id uuid NOT NULL, host_id uuid NOT NULL, host_kind text NOT NULL, player_id uuid NOT NULL,
  kind text NOT NULL, amount bigint NOT NULL, description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE public.ca_diamond_rake_accrual (
  id bigserial PRIMARY KEY, table_id uuid NOT NULL, hand_number bigint NOT NULL, arena_id uuid NOT NULL,
  user_id uuid NOT NULL, kind text NOT NULL, amount bigint NOT NULL, swept_at timestamptz, sweep_id uuid,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.ca_profile_deletions (
  id bigserial PRIMARY KEY, profile_id uuid NOT NULL, username text, is_horse boolean, diamonds numeric,
  diamond_balance numeric, profile_created_at timestamptz, deleted_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.ca_diamond_journal_archive (
  id uuid PRIMARY KEY, user_id uuid, type text, amount bigint, balance_after bigint, description text,
  reference_id text, created_at timestamptz, transaction_type text, source text, metadata jsonb, counterparty text,
  issuance_class text, archived_at timestamptz NOT NULL DEFAULT now(), deleted_profile_id uuid, deletion_reason text);
CREATE TABLE public.notifications (
  id uuid PRIMARY KEY, user_id uuid, type text, title text, message text, data jsonb, action_url text, link text);

CREATE FUNCTION public.fn_ca_mint_supply(p_asset text) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0)
    FROM public.ca_mint_ledger WHERE asset = p_asset $$;
-- The arena float: what entries hold, what Diamond Spins days hold, and rake not swept yet.
CREATE OR REPLACE FUNCTION public.fn_ca_arena_diamonds() RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT (SELECT COALESCE(sum(balance), 0) FROM public.poker_diamond_custody WHERE state <> 'released')
       + (SELECT COALESCE(sum(pending_diamonds), 0) FROM public.diamond_spin_days WHERE status = 'open')
       + (SELECT COALESCE(sum(amount), 0) FROM public.ca_diamond_rake_accrual WHERE swept_at IS NULL) $$;
CREATE FUNCTION public.fn_wheel_host(p_club uuid) RETURNS TABLE(host_id uuid, host_kind text) LANGUAGE sql STABLE AS $$
  SELECT p_club, 'club' $$;
CREATE FUNCTION public.fn_diamond_game_owner(uuid, text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT '00000000-0000-0000-0000-00000000000d'::uuid $$;
CREATE FUNCTION public.fn_diamond_spin_profit_burn_bps() RETURNS integer LANGUAGE sql STABLE AS $$ SELECT 2000 $$;
CREATE FUNCTION public.fn_diamond_spin_profit_burn(p_net bigint, p_bps integer) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT greatest(p_net, 0) * p_bps / 10000 $$;
CREATE FUNCTION public.fn_diamond_spin_statement_message(date, numeric, numeric, numeric, numeric, numeric, integer, numeric, numeric)
  RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'statement' $$;
CREATE FUNCTION public.fn_diamond_spin_chip_payouts(uuid, date) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0::numeric $$;
CREATE FUNCTION public.fn_is_service_context() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.fn_wheel_repay_owner_advance(uuid, date) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_ca_diamond_economic_text(text, text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'ca_diamond_house' $$;
CREATE FUNCTION public.fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_diamond_incident(text, text, uuid, numeric, text, jsonb) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.add_diamonds_to_balance(p_user uuid, p_amount bigint, p_type text, p_description text, p_reference text, p_from uuid)
RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v_after bigint; v_id uuid;
BEGIN
  UPDATE public.profiles SET diamonds = diamonds + p_amount WHERE id = p_user RETURNING diamonds INTO v_after;
  INSERT INTO public.diamond_transactions(user_id, type, transaction_type, amount, balance_after, reference_id, description)
  VALUES (p_user, p_type, p_type, p_amount, v_after, p_reference, p_description) RETURNING id INTO v_id;
  RETURN jsonb_build_object('success', true, 'transaction_id', v_id);
END $f$;
