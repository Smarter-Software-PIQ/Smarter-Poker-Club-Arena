import { expect, it } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';
import { stalePinGuardSQL } from '../../scripts/ci/migration-stale-pins.mjs';

const PREIMAGE_FIXTURE = 'tests/unit/fixtures/single-winner-satellite-lifecycle-preimages.sql';
const MIG_NAME = '20261227093500_satellite_promo_settlement_and_lifecycle_hardening.sql';
const MIG_PATH = `supabase/migrations/${MIG_NAME}`;
const M_RECEIPT =
  'supabase/migrations/20261031211736_single_winner_satellite_fallback_is_a_reusable_value_ticket.sql';
const M_LEFT_OVER =
  'supabase/migrations/20261209012814_a_satellite_pays_its_place_and_left_over_at_the_bust.sql';

const UNION = 'fade0000-0000-0000-0000-000000000001';
const CLUB = 'c1000000-0000-0000-0000-000000000001';
const WINNER = '11111111-1111-4111-8111-111111111111';
const RUNNER_UP = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';

function findPgBinDir(): string {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/lib/postgresql/15/bin',
    '/usr/local/opt/postgresql@17/bin',
    '/usr/local/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(join(dir, name))));
  if (!bin) {
    throw new Error('PostgreSQL binaries (initdb, pg_ctl, psql) are required');
  }
  return bin;
}

function sliceSql(file: string, startMarker: string, endMarker: string): string {
  const text = readFileSync(resolve(file), 'utf8');
  const s = text.indexOf(startMarker);
  if (s < 0) throw new Error(`Missing start marker in ${file}: ${startMarker}`);
  const e = text.indexOf(endMarker, s);
  if (e < 0) throw new Error(`Missing end marker in ${file}: ${endMarker}`);
  return text.slice(s, e);
}

const SCRATCH_SCHEMA = `
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    CREATE ROLE postgres SUPERUSER LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $roles$;

CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE SCHEMA IF NOT EXISTS smarter_private;

CREATE TABLE public.clubs (
  id uuid PRIMARY KEY,
  union_id uuid,
  asset text DEFAULT 'chips',
  is_platform boolean DEFAULT false,
  lifecycle_status text DEFAULT 'active',
  guarantee_enforcement_enabled boolean DEFAULT false,
  guarantee_treasury_floor numeric DEFAULT 0,
  chip_treasury numeric DEFAULT 0,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.union_clubs (
  union_id uuid NOT NULL,
  club_id uuid NOT NULL,
  PRIMARY KEY (union_id, club_id)
);

CREATE TABLE public.union_wallets (
  union_id uuid PRIMARY KEY,
  chip_balance numeric DEFAULT 0,
  promo_wallet numeric DEFAULT 0,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY,
  name text NOT NULL DEFAULT 'Event',
  club_id uuid REFERENCES public.clubs(id),
  union_id uuid,
  is_private boolean DEFAULT false,
  status text NOT NULL DEFAULT 'REGISTERING',
  format_contract text DEFAULT 'mtt-v2',
  variant text DEFAULT 'nlh',
  tournament_type text DEFAULT 'MTT',
  buy_in_amount numeric DEFAULT 0,
  buy_in_fee numeric DEFAULT 0,
  bounty_amount numeric DEFAULT 0,
  guaranteed_prize numeric DEFAULT 0,
  prize_pool numeric DEFAULT 0,
  prize_pool_finalized boolean DEFAULT false,
  bounty_pool numeric DEFAULT 0,
  bounty_pool_paid numeric DEFAULT 0,
  total_rake numeric DEFAULT 0,
  is_bounty boolean DEFAULT false,
  is_pko boolean DEFAULT false,
  is_mystery_bounty boolean DEFAULT false,
  is_premium_spin boolean DEFAULT false,
  free_buy boolean DEFAULT false,
  satellite_target_id uuid,
  satellite_target uuid,
  satellite_seats integer DEFAULT 0,
  max_players integer,
  min_players integer DEFAULT 3,
  current_players integer DEFAULT 0,
  current_level integer DEFAULT 0,
  starting_chips integer DEFAULT 10000,
  late_reg_levels integer DEFAULT 0,
  rebuy_levels integer DEFAULT 0,
  late_reg_mins integer DEFAULT 0,
  is_rebuy boolean DEFAULT false,
  is_reentry boolean DEFAULT false,
  add_on_available boolean DEFAULT false,
  addon_from_start boolean DEFAULT false,
  addon_period_started_at timestamptz,
  addon_period_ends_at timestamptz,
  addon_period_triggered boolean DEFAULT false,
  blind_structure jsonb DEFAULT '[{"level":1,"smallBlind":50,"bigBlind":100,"ante":0,"duration":600}]'::jsonb,
  payout_structure jsonb DEFAULT '[{"place":1,"percentage":100}]'::jsonb,
  start_time timestamptz DEFAULT (now() + interval '1 hour'),
  started_at timestamptz,
  ended_at timestamptz,
  level_started_at timestamptz,
  on_break boolean DEFAULT false,
  break_started_at timestamptz,
  break_ends_at timestamptz,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.tournament_launch_receipts (
  tournament_id uuid PRIMARY KEY,
  completed_at timestamptz
);

CREATE TABLE public.tournament_players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL,
  club_id uuid,
  user_id uuid NOT NULL,
  username text DEFAULT 'Player',
  chips numeric DEFAULT 0,
  status text DEFAULT 'playing',
  position integer,
  prize numeric,
  rebuys integer DEFAULT 0,
  current_bounty numeric DEFAULT 0,
  mystery_bounty_value numeric DEFAULT 0,
  bounties_collected integer DEFAULT 0,
  bounty_winnings numeric DEFAULT 0,
  is_satellite_qualifier boolean DEFAULT false,
  source_satellite_id uuid,
  registered_at timestamptz DEFAULT now(),
  eliminated_at timestamptz,
  elimination_sequence bigint,
  rebuy_prompt_until timestamptz,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid,
  club_id uuid,
  cluster_id uuid,
  status text DEFAULT 'running',
  lifecycle text DEFAULT 'open',
  current_players integer DEFAULT 0,
  terminal_closed_at timestamptz,
  action_deadline timestamptz,
  bomb_pot_next_due_at timestamptz,
  break_eligible_since timestamptz,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.table_seats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid NOT NULL REFERENCES public.tables(id),
  user_id uuid NOT NULL,
  seat_number integer NOT NULL,
  stack numeric DEFAULT 0,
  status text DEFAULT 'active',
  left_at timestamptz,
  leave_pending boolean DEFAULT false,
  is_sitting_out boolean DEFAULT false,
  is_away boolean DEFAULT false,
  sit_out_at timestamptz,
  scheduled_leave_hands integer,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.tournament_escrow (
  tournament_id uuid PRIMARY KEY,
  enforced boolean DEFAULT true,
  gross_in numeric DEFAULT 0,
  fee_entries_in numeric DEFAULT 0,
  satellite_fee_in numeric DEFAULT 0,
  bounty_in numeric DEFAULT 0,
  overlay_in numeric DEFAULT 0,
  satellite_in numeric DEFAULT 0,
  prize_out numeric DEFAULT 0,
  bounty_out numeric DEFAULT 0,
  fee_out numeric DEFAULT 0,
  refund_prize numeric DEFAULT 0,
  refund_bounty numeric DEFAULT 0,
  refund_fee numeric DEFAULT 0,
  reserve_out numeric DEFAULT 0,
  reserve_in numeric DEFAULT 0,
  prize_balance numeric DEFAULT 0,
  bounty_balance numeric DEFAULT 0,
  fee_balance numeric DEFAULT 0,
  opened_at timestamptz DEFAULT now(),
  opened_from text DEFAULT 'test',
  closed_at timestamptz,
  close_note text,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.tournament_obligations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL,
  kind text NOT NULL,
  place integer,
  user_id uuid NOT NULL,
  amount_owed numeric NOT NULL,
  amount_paid numeric NOT NULL DEFAULT 0,
  source text NOT NULL,
  settled_at timestamptz,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.tournament_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL,
  user_id uuid NOT NULL,
  "position" integer,
  amount numeric NOT NULL,
  source text,
  idempotency_key text UNIQUE,
  paid_at timestamptz DEFAULT now(),
  tournament_type text,
  field_size integer,
  prize_pool numeric,
  payout_structure jsonb,
  recorded_by text,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.wallet_credit_idempotency (
  key text PRIMARY KEY,
  user_id uuid NOT NULL,
  amount numeric NOT NULL,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.tournament_satellite_settlements (
  tournament_id uuid PRIMARY KEY,
  target_id uuid NOT NULL,
  target_was_missing boolean NOT NULL DEFAULT false,
  target_contract_version integer,
  winner_id uuid NOT NULL,
  qualifier_ids uuid[] DEFAULT ARRAY[]::uuid[],
  receipt_version integer NOT NULL DEFAULT 2,
  field_size integer NOT NULL,
  advertised_seats integer NOT NULL,
  pool numeric NOT NULL,
  target_buy_in numeric NOT NULL,
  target_fee numeric NOT NULL,
  ticket_cost numeric NOT NULL,
  ticket_award_count integer NOT NULL,
  seat_count integer NOT NULL,
  cash_ticket_count integer NOT NULL,
  entry_ticket_count integer NOT NULL,
  remainder numeric NOT NULL DEFAULT 0,
  bubble_user_id uuid,
  bubble_position integer,
  source_table_count integer NOT NULL DEFAULT 0,
  source_table_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  source_seat_count integer NOT NULL DEFAULT 0,
  source_seat_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  released_seat_count integer NOT NULL DEFAULT 0,
  released_seat_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  source_closed_at timestamptz NOT NULL,
  source_escrow_closed_at timestamptz NOT NULL,
  source_escrow_close_note text NOT NULL,
  settled_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.tournament_satellite_awards (
  tournament_id uuid NOT NULL,
  place integer NOT NULL,
  user_id uuid NOT NULL,
  amount numeric NOT NULL,
  delivery_kind text NOT NULL,
  payout_id uuid NOT NULL,
  payout_source text NOT NULL,
  idempotency_key text NOT NULL,
  registration_id uuid,
  obligation_id uuid,
  obligation_kind text,
  ticket_id uuid,
  PRIMARY KEY (tournament_id, place)
);

CREATE TABLE public.tournament_satellite_remainders (
  tournament_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  place integer NOT NULL,
  amount numeric NOT NULL,
  evidence_kind text NOT NULL,
  payout_id uuid NOT NULL,
  payout_position integer,
  payout_source text NOT NULL,
  obligation_id uuid NOT NULL,
  obligation_kind text NOT NULL,
  obligation_place integer,
  idempotency_key text NOT NULL
);

CREATE TABLE public.tournament_satellite_economic_snapshots (
  tournament_id uuid PRIMARY KEY,
  target_tournament_id uuid NOT NULL,
  configured_seats integer NOT NULL,
  ticket_value numeric NOT NULL,
  promised_seat_value numeric NOT NULL,
  funded_source_pool numeric,
  source_contract_hash text NOT NULL,
  target_contract_hash text NOT NULL,
  source_started_at timestamptz NOT NULL DEFAULT now(),
  capture_source text NOT NULL
);

CREATE TABLE public.tournament_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issued_by uuid,
  holder_id uuid NOT NULL,
  club_id uuid,
  value numeric NOT NULL,
  status text NOT NULL DEFAULT 'issued',
  note text,
  redemption_mode text NOT NULL DEFAULT 'tournament_entry_only',
  source_tournament_id uuid,
  source_satellite_id uuid,
  source_refund_entitlement_id uuid,
  source_satellite_award_place integer,
  entry_prize numeric DEFAULT 0,
  entry_bounty numeric DEFAULT 0,
  entry_fee numeric DEFAULT 0,
  expires_at timestamptz,
  redeemed_at timestamptz,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.chip_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  performed_by uuid,
  from_type text,
  from_entity_id uuid,
  from_label text,
  to_type text,
  to_entity_id uuid,
  to_label text,
  amount numeric NOT NULL,
  category text NOT NULL,
  club_id uuid,
  tournament_id uuid,
  settlement_id text,
  actor_service text,
  pre_from_balance numeric,
  post_from_balance numeric,
  pre_to_balance numeric,
  post_to_balance numeric,
  idempotency_key text UNIQUE,
  description text,
  metadata jsonb DEFAULT '{}'::jsonb,
  status text DEFAULT 'posted',
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.chip_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid,
  from_user_id uuid,
  to_user_id uuid,
  amount numeric NOT NULL,
  transaction_type text NOT NULL,
  notes text,
  balance_after numeric,
  reversible_until timestamptz,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.rake_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid,
  table_id uuid,
  tournament_id uuid,
  hand_id uuid,
  rake_amount numeric NOT NULL DEFAULT 0,
  pot_size numeric DEFAULT 0,
  num_players integer DEFAULT 0,
  bbj_contribution numeric DEFAULT 0,
  is_tournament boolean DEFAULT true,
  source text,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.tournament_rake_settlements (
  tournament_id uuid PRIMARY KEY,
  amount numeric NOT NULL DEFAULT 0,
  settled_at timestamptz,
  attributed_at timestamptz
);

CREATE TABLE public.ca_bounty_only_final_two (
  tournament_id uuid PRIMARY KEY,
  winner_user_id uuid NOT NULL,
  runner_up_user_id uuid NOT NULL,
  winner_chips numeric NOT NULL,
  runner_up_chips numeric NOT NULL,
  winner_head numeric NOT NULL,
  runner_up_head numeric NOT NULL,
  receipt jsonb NOT NULL,
  settled_at timestamptz DEFAULT now()
);

CREATE TABLE public.tournament_bounty_awards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL,
  reveal_deadline_at timestamptz,
  settled_at timestamptz
);

CREATE TABLE public.tournament_knockout_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL,
  state text DEFAULT 'pending',
  status text DEFAULT 'pending'
);

CREATE TABLE public.poker_diamond_tournament_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid,
  kind text,
  user_id uuid,
  amount numeric,
  prize_part numeric,
  bounty_part numeric,
  fee_part numeric,
  registration_id uuid,
  wallet_journal_id uuid,
  custody_id uuid,
  idempotency_key text UNIQUE
);

CREATE TABLE public.poker_diamond_custody (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  purpose text,
  target_id uuid,
  entry_key text
);

-- Promo Play Through enforcement tables + real trigger simulation
CREATE TABLE public.ca_promo_play_through_settings (
  id integer PRIMARY KEY DEFAULT 1,
  enforced_from timestamptz
);
INSERT INTO public.ca_promo_play_through_settings (id, enforced_from) VALUES (1, now() - interval '1 day');

CREATE TABLE public.ca_member_promo_principal (
  user_id uuid PRIMARY KEY,
  principal numeric NOT NULL DEFAULT 0
);

CREATE TABLE public.ca_promo_play_through_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  club_id uuid,
  status text DEFAULT 'active',
  closed_at timestamptz,
  expires_at timestamptz
);

-- Thaw tables so fn_credit_maintenance_thaw_targets and fn_thaw_platform_checkpointed compile and execute
CREATE TABLE public.engine_maintenance_thaws (
  freeze_started_at timestamptz PRIMARY KEY,
  frozen_seconds numeric NOT NULL,
  shifted jsonb DEFAULT '{}'::jsonb,
  thawed_by text,
  thawed_at timestamptz DEFAULT now()
);

CREATE TABLE public.engine_maintenance_thaw_targets (
  freeze_started_at timestamptz NOT NULL,
  step text NOT NULL,
  target_id uuid NOT NULL,
  credited_seconds numeric NOT NULL DEFAULT 0,
  PRIMARY KEY (freeze_started_at, step, target_id)
);

CREATE TABLE public.table_waitlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid,
  hold_expires_at timestamptz
);
CREATE TABLE public.hand_state_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid,
  disconnect_states jsonb,
  is_complete boolean DEFAULT false,
  turn_deadline_at timestamptz,
  updated_at timestamptz
);
CREATE TABLE public.cash_games (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, closed_at timestamptz, closes_at timestamptz);
CREATE TABLE public.cash_player_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid,
  closed_at timestamptz,
  stay_running boolean DEFAULT false,
  stay_last_tick_at timestamptz,
  expires_at timestamptz,
  rejoin_until timestamptz
);
CREATE TABLE public.cash_rejoin_constraints (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, expires_at timestamptz);
CREATE TABLE public.cash_seat_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid,
  table_id uuid,
  from_table_id uuid,
  to_table_id uuid,
  state text DEFAULT 'pending',
  expires_at timestamptz
);
CREATE TABLE public.cash_cluster_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid,
  club_id uuid,
  kind text,
  payload jsonb,
  request_id uuid,
  expires_at timestamptz
);
CREATE TABLE public.lightning_cluster_drain (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid,
  club_id uuid,
  request_id uuid,
  completed_at timestamptz,
  deadline_at timestamptz
);
CREATE TABLE public.engine_presence_parked (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid,
  disconnect_states jsonb,
  parked_at timestamptz,
  parked_until timestamptz
);
CREATE TABLE smarter_private.nov3_tournament_attendance (
  tournament_id uuid PRIMARY KEY,
  attendance_floor integer NOT NULL DEFAULT 0
);

-- Promo Play Through earning-source binding checks (exact production contract:
-- throws P0002 when enforced_from IS NOT NULL, recipient has promo principal > 0,
-- and the earning GUC was not bound by the caller!)
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_prepare_tournament_credit(
  p_obligation uuid, p_operation text, p_amount numeric
) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT gen_random_uuid()
$$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_prepare_nonwallet_earning(
  p_event uuid, p_user uuid, p_amount numeric, p_operation text, p_destination text,
  p_entity uuid, p_registration uuid DEFAULT NULL::uuid, p_payout uuid DEFAULT NULL::uuid
) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT gen_random_uuid()
$$;

CREATE OR REPLACE FUNCTION public.trg_test_promo_nonwallet_earning_check()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_enforced timestamptz;
  v_user_id uuid;
  v_bound text;
BEGIN
  SELECT enforced_from INTO v_enforced FROM public.ca_promo_play_through_settings WHERE id = 1;
  IF v_enforced IS NULL THEN RETURN NEW; END IF;
  IF NEW.from_type = 'prize_liability' AND NEW.category IN ('tournament_buyin', 'ticket_issue') THEN
    v_user_id := NULLIF(COALESCE(NEW.metadata->>'user_id', ''), '')::uuid;
    IF v_user_id IS NULL AND NEW.metadata ? 'registration_id' THEN
      SELECT tp.user_id INTO v_user_id
        FROM public.tournament_players tp
       WHERE tp.id = (NEW.metadata->>'registration_id')::uuid;
    END IF;
    IF v_user_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.ca_member_promo_principal p WHERE p.user_id = v_user_id AND p.principal > 0
    ) THEN
      v_bound := COALESCE(current_setting('app.ca_promo_profit_nonwallet_source', true), '');
      IF v_bound = '' THEN
        RAISE EXCEPTION 'PROMO_PROFIT_EARNING_SOURCE_REQUIRED: non-wallet earning for % lacks app.ca_promo_profit_nonwallet_source', v_user_id
          USING ERRCODE = 'P0002';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER z_test_promo_nonwallet_earning_check
  BEFORE INSERT ON public.chip_ledger
  FOR EACH ROW EXECUTE FUNCTION public.trg_test_promo_nonwallet_earning_check();

-- Supporting deterministic callees matching production behavior
CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
      OR current_user = 'postgres'
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_read_mtt_admission_contract() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT 'unlimited-mtt-v2'::text
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_lock_mtt_admission_contract() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT 'unlimited-mtt-v2'::text
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_tournament_is_unlimited(p_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE((SELECT format_contract IN ('mtt-v1', 'mtt-v2') FROM public.tournaments WHERE id = p_id), true)
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_tournament_recorded_seat_first(p_id uuid, p_default boolean DEFAULT false) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE((
    SELECT lower(COALESCE(variant, '')) = 'spin'
        OR upper(COALESCE(tournament_type, '')) = 'SPIN'
        OR (upper(COALESCE(tournament_type, '')) = 'SNG' AND COALESCE(max_players, 0) = 2)
      FROM public.tournaments WHERE id = p_id
  ), COALESCE(p_default, false))
$$;
CREATE OR REPLACE FUNCTION public.fn_poker_diamond_tournament(p_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE((
    SELECT c.asset = 'diamonds' OR COALESCE(c.is_platform, false)
      FROM public.tournaments t JOIN public.clubs c ON c.id = t.club_id
     WHERE t.id = p_id
  ), false)
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_diamond_earmark_open(p_key text) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT 0::bigint $$;
CREATE OR REPLACE FUNCTION public.fn_poker_diamond_tournament_escrow(p_id uuid)
  RETURNS TABLE(prize_balance numeric, fee_balance numeric, bounty_balance numeric)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT 0::numeric, 0::numeric, 0::numeric
$$;
CREATE OR REPLACE FUNCTION public.fn_poker_diamond_tournament_custody(p_id uuid) RETURNS numeric
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT 0::numeric $$;
CREATE OR REPLACE FUNCTION public.fn_ca_assert_satellite_asset(p_satellite_id uuid, p_target_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT public.fn_poker_diamond_tournament(p_satellite_id)
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_tournament_unit_cents(p_id uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT 1 $$;
CREATE OR REPLACE FUNCTION public.fn_ca_unit_floor_cents(p_val numeric, p_unit integer) RETURNS numeric
  LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$ SELECT round(p_val, 2) $$;
CREATE OR REPLACE FUNCTION public.fn_safe_jsonb_array(p_val text) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_parsed jsonb;
BEGIN
  IF p_val IS NULL OR btrim(p_val) = '' THEN RETURN '[]'::jsonb; END IF;
  v_parsed := p_val::jsonb;
  RETURN CASE WHEN jsonb_typeof(v_parsed) = 'array' THEN v_parsed ELSE '[]'::jsonb END;
EXCEPTION WHEN OTHERS THEN
  RETURN '[]'::jsonb;
END $$;
CREATE OR REPLACE FUNCTION public.fn_managed_game_contract_document(p_kind text, p_row jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$ SELECT COALESCE(p_row, '{}'::jsonb) $$;
CREATE OR REPLACE FUNCTION public.fn_managed_game_contract_hash(p_row jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$ SELECT md5(COALESCE(p_row::text, '')) $$;
CREATE OR REPLACE FUNCTION public.fn_concurrent_game_load(uuid, uuid, uuid, uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT 0
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_lock_settlement_lane_for_satellite_finish(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM set_config('ca.finish_lane_tournament', p_id::text, true);
END $$;
CREATE OR REPLACE FUNCTION public.fn_ca_lock_settlement_lane_for_event(p_id uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT $$;
CREATE OR REPLACE FUNCTION public.fn_lock_accounting_tournament_recognition_week(p_tournament_id uuid, p_recognized_at timestamptz) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT $$;
CREATE OR REPLACE FUNCTION public.fn_accounting_tournament_terminal_fee_receipt(p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT jsonb_build_object('status', 'recognized', 'tournament_id', p_id)
$$;
CREATE OR REPLACE FUNCTION public.fn_tournament_entry_split(
  p_buy_in numeric, p_fee numeric, p_bounty numeric, p_is_bounty boolean
) RETURNS TABLE(prize numeric, bounty numeric, fee numeric)
  LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT
    round(COALESCE(p_buy_in, 0) - CASE WHEN COALESCE(p_is_bounty, false) THEN COALESCE(p_bounty, 0) ELSE 0 END, 2),
    round(CASE WHEN COALESCE(p_is_bounty, false) THEN COALESCE(p_bounty, 0) ELSE 0 END, 2),
    round(COALESCE(p_fee, 0), 2)
$$;
CREATE OR REPLACE FUNCTION public.fn_tournament_club_for_user(
  p_user_id uuid, p_tournament_id uuid, p_preferred_club uuid DEFAULT NULL::uuid
) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(p_preferred_club, (SELECT club_id FROM public.tournaments WHERE id = p_tournament_id))
$$;
CREATE OR REPLACE FUNCTION public.fn_seat_late_registrant(p_tid uuid, p_uid uuid) RETURNS jsonb
  LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT jsonb_build_object('ok', true, 'seated', false)
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_satellite_value_ticket_marked(p_ticket_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS(
    SELECT 1 FROM public.tournament_tickets t
    JOIN public.tournament_payouts p ON p.tournament_id = t.source_satellite_id
    WHERE t.id = p_ticket_id AND p.source = 'satellite_ticket'
      AND p.metadata->>'ticket_id' = p_ticket_id::text
      AND p.metadata->>'ticket_contract' = 'same_value_entry_v1'
  )
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_assert_satellite_value_ticket(p_ticket_id uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT 'chips'::text $$;
CREATE OR REPLACE FUNCTION public.fn_raise_server_financial_alert(text, text, text, jsonb, text) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT $$;
CREATE OR REPLACE FUNCTION public.fn_thaw_reconnect_states(p_states jsonb, p_start_ms numeric, p_end_ms numeric) RETURNS jsonb
  LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT COALESCE(p_states, '{}'::jsonb) $$;

CREATE OR REPLACE FUNCTION public.fn_tournament_late_registration_open(p_tid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE((
    SELECT status = 'RUNNING'
       AND NOT COALESCE(prize_pool_finalized, false)
       AND GREATEST(COALESCE(late_reg_levels, 0), COALESCE(rebuy_levels, 0)) > COALESCE(current_level, 0)
      FROM public.tournaments
     WHERE id = p_tid
  ), false)
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_guarantee_entry_period_ended(p_tid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT NOT public.fn_tournament_late_registration_open(p_tid)
$$;
CREATE OR REPLACE FUNCTION public.fn_tournament_has_unsettled_bounties(p_tid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT false $$;
CREATE OR REPLACE FUNCTION public.fn_ca_tournament_bust_at(p_tournament_id uuid, p_user_id uuid) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$ SELECT NULL::timestamptz $$;

CREATE OR REPLACE FUNCTION public.fn_finalize_tournament_entry_pool_locked(
  p_tid uuid, p_source text, p_mode text DEFAULT 'if_closed'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_t public.tournaments%ROWTYPE;
BEGIN
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tid FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  IF COALESCE(v_t.prize_pool_finalized, false) THEN
    RETURN jsonb_build_object('ok', true, 'already_finalized', true, 'prize_pool', v_t.prize_pool);
  END IF;
  IF p_mode = 'if_closed' AND NOT public.fn_ca_guarantee_entry_period_ended(p_tid) THEN
    RETURN jsonb_build_object('ok', false, 'entry_closed', false, 'finalization_deferred', true);
  END IF;
  UPDATE public.tournaments SET prize_pool_finalized = true WHERE id = p_tid;
  RETURN jsonb_build_object('ok', true, 'entry_closed', true, 'prize_pool', v_t.prize_pool);
END $$;

CREATE OR REPLACE FUNCTION public.fn_ca_escrow_apply(
  p_tournament_id uuid,
  p_what text,
  p_gross_in numeric DEFAULT 0,
  p_fee_entries_in numeric DEFAULT 0,
  p_satellite_fee_in numeric DEFAULT 0,
  p_bounty_in numeric DEFAULT 0,
  p_overlay_in numeric DEFAULT 0,
  p_satellite_in numeric DEFAULT 0,
  p_prize_out numeric DEFAULT 0,
  p_bounty_out numeric DEFAULT 0,
  p_fee_out numeric DEFAULT 0,
  p_refund numeric DEFAULT 0,
  p_reserve_out numeric DEFAULT 0,
  p_reserve_in numeric DEFAULT 0
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  INSERT INTO public.tournament_escrow (tournament_id, enforced, opened_from)
  VALUES (p_tournament_id, true, COALESCE(p_what, 'test'))
  ON CONFLICT (tournament_id) DO NOTHING;

  UPDATE public.tournament_escrow
     SET gross_in = gross_in + COALESCE(p_gross_in, 0),
         fee_entries_in = fee_entries_in + COALESCE(p_fee_entries_in, 0),
         satellite_fee_in = satellite_fee_in + COALESCE(p_satellite_fee_in, 0),
         bounty_in = bounty_in + COALESCE(p_bounty_in, 0),
         overlay_in = overlay_in + COALESCE(p_overlay_in, 0),
         satellite_in = satellite_in + COALESCE(p_satellite_in, 0),
         prize_out = prize_out + COALESCE(p_prize_out, 0),
         bounty_out = bounty_out + COALESCE(p_bounty_out, 0),
         fee_out = fee_out + COALESCE(p_fee_out, 0),
         refund_prize = refund_prize + COALESCE(p_refund, 0),
         reserve_out = reserve_out + COALESCE(p_reserve_out, 0),
         reserve_in = reserve_in + COALESCE(p_reserve_in, 0),
         prize_balance = prize_balance + COALESCE(p_gross_in, 0) + COALESCE(p_overlay_in, 0)
           + COALESCE(p_satellite_in, 0) - COALESCE(p_prize_out, 0) - COALESCE(p_refund, 0)
           - COALESCE(p_reserve_out, 0) + COALESCE(p_reserve_in, 0),
         bounty_balance = bounty_balance + COALESCE(p_bounty_in, 0)
           - COALESCE(p_bounty_out, 0),
         fee_balance = fee_balance + COALESCE(p_fee_entries_in, 0) + COALESCE(p_satellite_fee_in, 0)
           - COALESCE(p_fee_out, 0),
         updated_at = now()
   WHERE tournament_id = p_tournament_id;
END $$;

CREATE OR REPLACE FUNCTION public.fn_ca_escrow_on_seat_transfer_leg()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NEW.metadata->>'entry_split_version' = '2' THEN
    PERFORM public.fn_ca_escrow_apply(
      NEW.to_entity_id, 'satellite split entry',
      p_gross_in => round(NEW.amount - (NEW.metadata->>'entry_fee')::numeric, 2),
      p_bounty_in => (NEW.metadata->>'entry_bounty')::numeric
    );
    RETURN NULL;
  END IF;
  PERFORM public.fn_ca_escrow_apply(NEW.to_entity_id, 'satellite seat in', p_satellite_in => round(NEW.amount, 2));
  RETURN NULL;
END $$;

CREATE TRIGGER zz_ca_escrow_seat_transfer_leg
  AFTER INSERT ON public.chip_ledger
  FOR EACH ROW
  WHEN (NEW.to_type = 'prize_liability' AND NEW.idempotency_key LIKE 'tourney:%:seat:%:pool_transfer')
  EXECUTE FUNCTION public.fn_ca_escrow_on_seat_transfer_leg();

CREATE OR REPLACE FUNCTION public.fn_ca_escrow_on_rake_record()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_fee numeric := round(COALESCE(NEW.rake_amount, 0), 2);
BEGIN
  IF NOT COALESCE(NEW.is_tournament, false) OR NEW.tournament_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NEW.source = 'fn_award_satellite_seat' THEN
    PERFORM public.fn_ca_escrow_apply(
      NEW.tournament_id, 'satellite seat fee',
      p_satellite_fee_in => v_fee,
      p_satellite_in => CASE WHEN NEW.metadata->>'entry_split_version' = '2' THEN 0 ELSE -v_fee END
    );
  ELSE
    PERFORM public.fn_ca_escrow_apply(NEW.tournament_id, 'entry fee', p_fee_entries_in => v_fee);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER zz_ca_escrow_rake_record
  AFTER INSERT ON public.rake_records
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_escrow_on_rake_record();

CREATE OR REPLACE FUNCTION public.fn_ca_escrow_on_seat_payout()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM public.fn_ca_escrow_apply(
    NEW.tournament_id, 'satellite seat out', p_prize_out => round(COALESCE(NEW.amount, 0), 2)
  );
  RETURN NULL;
END $$;

CREATE TRIGGER zz_ca_escrow_seat_payout
  AFTER INSERT ON public.tournament_payouts
  FOR EACH ROW
  WHEN (NEW.source = 'satellite_seat')
  EXECUTE FUNCTION public.fn_ca_escrow_on_seat_payout();

CREATE OR REPLACE FUNCTION public.fn_stamp_entry_club()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NEW.club_id IS NULL THEN
    SELECT club_id INTO NEW.club_id FROM public.tournaments WHERE id = NEW.tournament_id;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_tournament_players_stamp_club
  BEFORE INSERT ON public.tournament_players
  FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_entry_club();

CREATE OR REPLACE FUNCTION public.fn_credit_and_log(
  p_user_id uuid, p_amount numeric, p_idempotency_key text, p_category text,
  p_description text, p_related_entity_id uuid, p_wallet_type text DEFAULT 'PLAYER',
  p_table_id uuid DEFAULT NULL, p_hand_id uuid DEFAULT NULL,
  p_payout_position integer DEFAULT NULL, p_payout_source text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_enforced timestamptz;
  v_bound text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.wallet_credit_idempotency WHERE key = p_idempotency_key) THEN
    RETURN false;
  END IF;
  SELECT enforced_from INTO v_enforced FROM public.ca_promo_play_through_settings WHERE id = 1;
  IF v_enforced IS NOT NULL
     AND p_category IN ('prize', 'bounty')
     AND EXISTS (SELECT 1 FROM public.ca_member_promo_principal p WHERE p.user_id = p_user_id AND p.principal > 0) THEN
    v_bound := COALESCE(current_setting('app.ca_promo_profit_earning_source', true), '');
    IF v_bound = '' THEN
      RAISE EXCEPTION 'PROMO_PROFIT_EARNING_SOURCE_REQUIRED: wallet earning credit for % lacks app.ca_promo_profit_earning_source', p_user_id
        USING ERRCODE = 'P0002';
    END IF;
  END IF;
  INSERT INTO public.wallet_credit_idempotency (key, user_id, amount)
  VALUES (p_idempotency_key, p_user_id, p_amount);
  IF p_related_entity_id IS NOT NULL AND p_payout_source IS NOT NULL THEN
    INSERT INTO public.tournament_payouts (tournament_id, user_id, "position", amount, source, idempotency_key)
    VALUES (p_related_entity_id, p_user_id, p_payout_position, p_amount, p_payout_source, p_idempotency_key);
    PERFORM public.fn_ca_escrow_apply(
      p_related_entity_id, 'fn_credit_and_log',
      p_prize_out => CASE WHEN p_category = 'bounty' THEN 0 ELSE p_amount END,
      p_bounty_out => CASE WHEN p_category = 'bounty' THEN p_amount ELSE 0 END
    );
  END IF;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.fn_settle_tournament_obligation(
  p_tournament_id uuid, p_kind text, p_place integer, p_user_id uuid,
  p_amount numeric, p_source text, p_description text DEFAULT NULL::text,
  p_adjustment_id uuid DEFAULT NULL::uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_o public.tournament_obligations%ROWTYPE;
  v_delta numeric;
  v_key text;
  v_cat text;
  v_credited boolean;
  v_payout_id uuid;
  v_promo_prior text;
BEGIN
  SELECT * INTO v_o
    FROM public.tournament_obligations o
   WHERE o.tournament_id = p_tournament_id
     AND o.kind = p_kind
     AND o.place IS NOT DISTINCT FROM p_place
     AND o.user_id = p_user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.tournament_obligations (tournament_id, kind, place, user_id, amount_owed, amount_paid, source)
    VALUES (p_tournament_id, p_kind, p_place, p_user_id, p_amount, 0, p_source)
    RETURNING * INTO v_o;
  END IF;
  v_delta := round(p_amount - COALESCE(v_o.amount_paid, 0), 2);
  v_key := 'tourney:' || p_tournament_id::text || ':obl:' || v_o.id::text || ':' || p_amount::text;
  v_cat := CASE WHEN p_kind LIKE 'bounty%' THEN 'bounty' ELSE 'prize' END;
  v_promo_prior := current_setting('app.ca_promo_profit_earning_source', true);
  PERFORM set_config(
    'app.ca_promo_profit_earning_source',
    COALESCE(public.fn_ca_promo_profit_prepare_tournament_credit(v_o.id, v_key, v_delta)::text, ''),
    true
  );
  BEGIN
    v_credited := public.fn_credit_and_log(
      p_user_id, v_delta, v_key, v_cat,
      COALESCE(p_description, p_kind), p_tournament_id, 'PLAYER', NULL, NULL, p_place, p_kind
    );
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.ca_promo_profit_earning_source', COALESCE(v_promo_prior, ''), true);
    RAISE;
  END;
  PERFORM set_config('app.ca_promo_profit_earning_source', COALESCE(v_promo_prior, ''), true);
  UPDATE public.tournament_obligations
     SET amount_owed = p_amount, amount_paid = p_amount, settled_at = now(), updated_at = now()
   WHERE id = v_o.id;
  SELECT id INTO v_payout_id FROM public.tournament_payouts WHERE idempotency_key = v_key;
  RETURN jsonb_build_object('ok', true, 'credited', v_credited, 'paid', v_delta, 'payout_id', v_payout_id);
END $$;

CREATE OR REPLACE FUNCTION public.fn_settle_tournament_rake(p_tid uuid, p_source text DEFAULT 'engine'::text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rake numeric;
BEGIN
  SELECT round(COALESCE(sum(rake_amount), 0), 2) INTO v_rake
    FROM public.rake_records WHERE tournament_id = p_tid AND is_tournament;
  PERFORM public.fn_ca_escrow_apply(p_tid, 'fn_settle_tournament_rake', p_fee_out => v_rake);
  INSERT INTO public.tournament_rake_settlements (tournament_id, amount, settled_at, attributed_at)
  VALUES (p_tid, v_rake, now(), CASE WHEN v_rake > 0 THEN now() ELSE NULL END)
  ON CONFLICT (tournament_id) DO UPDATE SET amount = EXCLUDED.amount, settled_at = EXCLUDED.settled_at, attributed_at = EXCLUDED.attributed_at;
  RETURN jsonb_build_object('ok', true, 'amount', v_rake, 'attributed', v_rake > 0);
END $$;
`;

it(
  'proves fail-before and pass-after on isolated PG17 for single-winner promo/prepaid satellite settlement and all 11 lifecycle functions',
  { timeout: 120_000 },
  () => {
    const bin = findPgBinDir();
    const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const serverUser = 'nobody';
    const baseTmp = process.env.TMPDIR || tmpdir();
    const pgDir = mkdtempSync(join(baseTmp, 'pg-sat-single-'));
    if (asRoot) chmodSync(pgDir, 0o777);
    const sockDir = scratchPostgresSocket();
    const dataDir = join(pgDir, 'data');
    const logFile = join(pgDir, 'pg.log');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LC_ALL: process.env.LC_ALL || 'C',
      PGSSLMODE: 'disable',
    };
    delete env.PGSERVICE;
    delete env.PGSERVICEFILE;
    let started = false;

    const runPgServer = (cmd: 'initdb' | 'pg_ctl', args: string[]) =>
      asRoot
        ? execFileSync('runuser', ['-u', serverUser, '--', join(bin, cmd), ...args], {
            cwd: pgDir,
            env,
            stdio: 'ignore',
          })
        : execFileSync(join(bin, cmd), args, { env, stdio: 'ignore' });

    const psql = (sql: string): string =>
      execFileSync(
        join(bin, 'psql'),
        [
          '-X',
          '-qAt',
          '-v',
          'ON_ERROR_STOP=1',
          '-h',
          sockDir,
          '-p',
          SCRATCH_POSTGRES_PORT,
          '-U',
          'postgres',
          '-d',
          'postgres',
        ],
        { env, input: sql, encoding: 'utf8' }
      ).trim();

    const psqlExpectError = (sql: string): string => {
      try {
        psql(sql);
        throw new Error('Expected psql command to fail, but it succeeded');
      } catch (err: unknown) {
        const stderr = (err as { stderr?: Buffer | string })?.stderr;
        return stderr ? String(stderr) : String(err);
      }
    };

    try {
      runPgServer('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale', '-N']);
      showServerLogWhenStartFails(logFile, () => {
        runPgServer('pg_ctl', [
          '-D',
          dataDir,
          '-l',
          logFile,
          '-o',
          scratchPostgresListenOptions(sockDir),
          '-w',
          'start',
        ]);
      });
      started = true;

      const receiptFnSql = sliceSql(
        M_RECEIPT,
        'CREATE OR REPLACE FUNCTION public.fn_ca_satellite_settlement_receipt(p_tournament_id uuid, p_observed_winner_id uuid)',
        'REVOKE ALL ON FUNCTION public.fn_settle_satellite_tournament_pre_money_path_gate'
      );
      const leftOverFnsSql = sliceSql(
        M_LEFT_OVER,
        'CREATE OR REPLACE FUNCTION public.fn_ca_satellite_pay_left_over_locked(',
        '-- 1. The bust commit of a satellite whose plan is frozen.'
      );
      const preimageSql = readFileSync(resolve(PREIMAGE_FIXTURE), 'utf8');

      psql(SCRATCH_SCHEMA);
      psql(receiptFnSql);
      psql(leftOverFnsSql);
      psql(preimageSql);

      // Attach triggers that run in production
      psql(`
        CREATE TRIGGER tournament_start_time_locked_during_launch
          BEFORE UPDATE OF start_time ON public.tournaments
          FOR EACH ROW EXECUTE FUNCTION public.trg_lock_tournament_start_time_during_launch();
        CREATE TRIGGER trg_tournaments_publish_readiness
          BEFORE INSERT OR UPDATE ON public.tournaments
          FOR EACH ROW EXECUTE FUNCTION public.fn_guard_tournament_publish_readiness();
        CREATE TRIGGER zzzz_capture_satellite_economics_on_start
          BEFORE UPDATE ON public.tournaments
          FOR EACH ROW
          WHEN (OLD.status IS DISTINCT FROM 'RUNNING' AND NEW.status = 'RUNNING')
          EXECUTE FUNCTION public.trg_capture_satellite_economics_on_start();
      `);

      // Seed club, union, and promo-bound players
      psql(`
        INSERT INTO public.clubs (id, union_id, asset, is_platform, lifecycle_status, guarantee_enforcement_enabled, guarantee_treasury_floor, chip_treasury)
        VALUES ('${CLUB}', '${UNION}', 'chips', false, 'active', true, 100, 5000);
        INSERT INTO public.union_clubs (union_id, club_id) VALUES ('${UNION}', '${CLUB}');
        INSERT INTO public.union_wallets (union_id, chip_balance, promo_wallet) VALUES ('${UNION}', 0, 0);
        INSERT INTO public.ca_member_promo_principal (user_id, principal) VALUES
          ('${WINNER}', 50),
          ('${RUNNER_UP}', 50),
          ('${THIRD}', 0);
      `);

      // =========================================================================
      // PHASE A: PROVE FAIL-BEFORE ON EXACT PRODUCTION PRE-IMAGES
      // =========================================================================

      // 1A. Promo Play Through P0002 failure on single-winner v2 chip satellite (live target seat + remainder)
      const promoSeatErr = psqlExpectError(`
        BEGIN;
        INSERT INTO public.tournaments (
          id, name, club_id, union_id, status, format_contract, variant, tournament_type,
          buy_in_amount, buy_in_fee, prize_pool, prize_pool_finalized, start_time
        ) VALUES (
          'a0000000-0000-4000-8000-000000000001', 'Target 100', '${CLUB}', '${UNION}',
          'REGISTERING', 'mtt-v2', 'nlh', 'MTT', 90, 10, 0, false, now() + interval '2 hours'
        );
        INSERT INTO public.tournaments (
          id, name, club_id, union_id, status, format_contract, variant, tournament_type,
          buy_in_amount, buy_in_fee, satellite_target_id, satellite_seats,
          prize_pool, prize_pool_finalized, current_players, start_time, started_at
        ) VALUES (
          'a0000000-0000-4000-8000-000000000002', 'Sat 1 Seat', '${CLUB}', '${UNION}',
          'RUNNING', 'mtt-v2', 'satellite', 'MTT', 40, 4,
          'a0000000-0000-4000-8000-000000000001', 1, 125, true, 1,
          now() - interval '30 minutes', now() - interval '30 minutes'
        );
        INSERT INTO public.tournament_escrow (tournament_id, enforced, gross_in, prize_balance)
        VALUES ('a0000000-0000-4000-8000-000000000002', true, 125, 125);
        INSERT INTO public.rake_records (tournament_id, club_id, rake_amount, is_tournament, source)
        VALUES ('a0000000-0000-4000-8000-000000000002', '${CLUB}', 12, true, 'entry');
        INSERT INTO public.tables (tournament_id, club_id, status, lifecycle, current_players)
        VALUES ('a0000000-0000-4000-8000-000000000002', '${CLUB}', 'running', 'open', 1);
        INSERT INTO public.tournament_players (tournament_id, club_id, user_id, chips, status, position, eliminated_at, elimination_sequence)
        VALUES
          ('a0000000-0000-4000-8000-000000000002', '${CLUB}', '${WINNER}', 30000, 'playing', NULL, NULL, NULL),
          ('a0000000-0000-4000-8000-000000000002', '${CLUB}', '${RUNNER_UP}', 0, 'eliminated', 2, now() - interval '2 minutes', 2),
          ('a0000000-0000-4000-8000-000000000002', '${CLUB}', '${THIRD}', 0, 'eliminated', 3, now() - interval '5 minutes', 1);
        SELECT public.fn_ca_lock_settlement_lane_for_satellite_finish('a0000000-0000-4000-8000-000000000002');
        SELECT public.fn_settle_satellite_tournament_pre_money_path_gate('a0000000-0000-4000-8000-000000000002', '${WINNER}');
        ROLLBACK;
      `);
      expect(promoSeatErr).toContain('PROMO_PROFIT_EARNING_SOURCE_REQUIRED');

      // 1B. Bust-prepaid 2nd-place remainder P0403 failure on pre-image
      const bustPrepaidErr = psqlExpectError(`
        BEGIN;
        UPDATE public.ca_promo_play_through_settings SET enforced_from = NULL WHERE id = 1;
        INSERT INTO public.tournaments (
          id, name, club_id, union_id, status, format_contract, variant, tournament_type,
          buy_in_amount, buy_in_fee, prize_pool, prize_pool_finalized, start_time
        ) VALUES (
          'b0000000-0000-4000-8000-000000000001', 'Target 100', '${CLUB}', '${UNION}',
          'REGISTERING', 'mtt-v2', 'nlh', 'MTT', 90, 10, 0, false, now() + interval '2 hours'
        );
        INSERT INTO public.tournaments (
          id, name, club_id, union_id, status, format_contract, variant, tournament_type,
          buy_in_amount, buy_in_fee, satellite_target_id, satellite_seats,
          prize_pool, prize_pool_finalized, current_players, start_time, started_at
        ) VALUES (
          'b0000000-0000-4000-8000-000000000002', 'Sat Prepaid', '${CLUB}', '${UNION}',
          'RUNNING', 'mtt-v2', 'satellite', 'MTT', 40, 4,
          'b0000000-0000-4000-8000-000000000001', 1, 125, true, 1,
          now() - interval '30 minutes', now() - interval '30 minutes'
        );
        INSERT INTO public.tournament_escrow (tournament_id, enforced, gross_in, prize_balance)
        VALUES ('b0000000-0000-4000-8000-000000000002', true, 125, 125);
        INSERT INTO public.rake_records (tournament_id, club_id, rake_amount, is_tournament, source)
        VALUES ('b0000000-0000-4000-8000-000000000002', '${CLUB}', 12, true, 'entry');
        INSERT INTO public.tables (tournament_id, club_id, status, lifecycle, current_players)
        VALUES ('b0000000-0000-4000-8000-000000000002', '${CLUB}', 'running', 'open', 1);
        INSERT INTO public.tournament_players (tournament_id, club_id, user_id, chips, status, position, prize, eliminated_at, elimination_sequence)
        VALUES
          ('b0000000-0000-4000-8000-000000000002', '${CLUB}', '${WINNER}', 30000, 'playing', NULL, NULL, NULL, NULL),
          ('b0000000-0000-4000-8000-000000000002', '${CLUB}', '${RUNNER_UP}', 0, 'eliminated', 2, 25, now() - interval '2 minutes', 2),
          ('b0000000-0000-4000-8000-000000000002', '${CLUB}', '${THIRD}', 0, 'eliminated', 3, 0, now() - interval '5 minutes', 1);
        -- Simulate fn_ca_satellite_record_bust_places prepaying 2nd-place remainder at bust
        SELECT public.fn_ca_satellite_pay_left_over_locked('b0000000-0000-4000-8000-000000000002', '${RUNNER_UP}', 2, 25);
        SELECT public.fn_ca_lock_settlement_lane_for_satellite_finish('b0000000-0000-4000-8000-000000000002');
        SELECT public.fn_settle_satellite_tournament_pre_money_path_gate('b0000000-0000-4000-8000-000000000002', '${WINNER}');
        ROLLBACK;
      `);
      expect(bustPrepaidErr).toContain('escrow does not hold exactly its locked pool');

      // 2. Bounty-only PKO final-two refused before async pool finalization on pre-image
      const preBountyTwo = JSON.parse(
        psql(`
          BEGIN;
          SELECT set_config('request.jwt.claim.role', 'service_role', true);
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, variant, tournament_type,
            buy_in_amount, buy_in_fee, bounty_amount, is_bounty, is_pko,
            prize_pool, prize_pool_finalized, bounty_pool, current_level, late_reg_levels,
            current_players, start_time, started_at
          ) VALUES (
            'c0000000-0000-4000-8000-000000000001', 'Bounty Only PKO', '${CLUB}', '${UNION}',
            'RUNNING', 'mtt-v2', 'nlh', 'MTT', 0, 2, 20, true, true,
            0, false, 60, 4, 2, 2, now() - interval '20 minutes', now() - interval '20 minutes'
          );
          INSERT INTO public.tournament_escrow (tournament_id, enforced, bounty_in, bounty_balance)
          VALUES ('c0000000-0000-4000-8000-000000000001', true, 60, 60);
          INSERT INTO public.tournament_players (tournament_id, club_id, user_id, chips, status, current_bounty, position, eliminated_at, elimination_sequence)
          VALUES
            ('c0000000-0000-4000-8000-000000000001', '${CLUB}', '${WINNER}', 20000, 'playing', 40, NULL, NULL, NULL),
            ('c0000000-0000-4000-8000-000000000001', '${CLUB}', '${RUNNER_UP}', 10000, 'playing', 20, NULL, NULL, NULL),
            ('c0000000-0000-4000-8000-000000000001', '${CLUB}', '${THIRD}', 0, 'eliminated', 0, 3, now() - interval '1 minute', 1);
          SELECT public.fn_ca_bounty_only_pko_final_two('c0000000-0000-4000-8000-000000000001')::text;
          ROLLBACK;
        `)
          .split('\n')
          .filter(Boolean)
          .at(-1)!
      );
      expect(preBountyTwo).toMatchObject({ ok: false, reason: 'not_running_with_a_final_field' });

      // 3. 0-value Free Buy target falsely accepted by fn_ca_satellite_target_accepts_new_feeder on pre-image
      const preZeroTargetAccepted = psql(`
        BEGIN;
        INSERT INTO public.tournaments (
          id, name, club_id, union_id, status, format_contract, variant, tournament_type,
          buy_in_amount, buy_in_fee, free_buy, guaranteed_prize, start_time
        ) VALUES (
          'd0000000-0000-4000-8000-000000000001', 'Free Buy 500 GTD', '${CLUB}', '${UNION}',
          'REGISTERING', 'mtt-v2', 'nlh', 'MTT', 0, 0, true, 0, now() + interval '3 hours'
        );
        SELECT public.fn_ca_satellite_target_accepts_new_feeder('d0000000-0000-4000-8000-000000000001')::text;
        ROLLBACK;
      `)
        .split('\n')
        .filter(Boolean)
        .at(-1);
      expect(preZeroTargetAccepted).toBe('true');

      // 4. Free Buy 60s closing add-on minute stretched > 60s on pre-image thaw
      const preThawMinuteSeconds = Number(
        psql(`
          BEGIN;
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, free_buy, add_on_available, addon_from_start,
            addon_period_started_at, addon_period_ends_at, start_time, started_at
          ) VALUES (
            'e0000000-0000-4000-8000-000000000001', 'Free Buy Closing Minute', '${CLUB}', '${UNION}',
            'RUNNING', 'mtt-v2', true, true, true,
            '2026-12-27T04:00:00Z'::timestamptz, '2026-12-27T04:01:00Z'::timestamptz,
            '2026-12-27T03:00:00Z'::timestamptz, '2026-12-27T03:00:00Z'::timestamptz
          );
          SELECT public.fn_thaw_platform_checkpointed('2026-12-27T04:00:10Z'::timestamptz, 300, 'test');
          SELECT EXTRACT(EPOCH FROM (addon_period_ends_at - addon_period_started_at))::int::text
            FROM public.tournaments WHERE id = 'e0000000-0000-4000-8000-000000000001';
          ROLLBACK;
        `)
          .split('\n')
          .filter(Boolean)
          .at(-1)!
      );
      expect(preThawMinuteSeconds).toBe(360);

      // =========================================================================
      // PHASE B: APPLY FULL MIGRATION WITH APPLIER STALE-PIN & PREIMAGE GUARD
      // =========================================================================
      const migrationRaw = readFileSync(resolve(MIG_PATH), 'utf8');
      const liveProofMatch = migrationRaw.match(/^--\s*@live-proof:\s*(.+)$/m);
      expect(liveProofMatch).not.toBeNull();

      const beginIdx = migrationRaw.search(/^\s*BEGIN\s*;/m);
      expect(beginIdx).toBeGreaterThan(0);
      const atomicBody = migrationRaw.slice(beginIdx);
      const applierWrapped = stalePinGuardSQL(MIG_NAME, migrationRaw, atomicBody);
      psql(applierWrapped);

      // Verify exact -- @live-proof: expression evaluates to true
      const liveProofOk = psql(`SELECT (${liveProofMatch![1]})::text;`);
      expect(liveProofOk).toBe('true');

      // =========================================================================
      // PHASE C: PROVE PASS-AFTER ACROSS ALL 11 HARDENED SQL AUTHORITIES
      // =========================================================================

      // 1A-after: Promo Play Through enforced -> single-winner v2 chip satellite (live target seat + remainder)
      // settles cleanly AND passes strict fn_ca_satellite_settlement_receipt(v2)!
      const promoSeatRes = JSON.parse(
        psql(`
          BEGIN;
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, variant, tournament_type,
            buy_in_amount, buy_in_fee, prize_pool, prize_pool_finalized, start_time
          ) VALUES (
            'a1000000-0000-4000-8000-000000000001', 'Target 100', '${CLUB}', '${UNION}',
            'REGISTERING', 'mtt-v2', 'nlh', 'MTT', 90, 10, 0, false, now() + interval '2 hours'
          );
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, variant, tournament_type,
            buy_in_amount, buy_in_fee, satellite_target_id, satellite_seats,
            prize_pool, prize_pool_finalized, current_players, start_time, started_at
          ) VALUES (
            'a1000000-0000-4000-8000-000000000002', 'Sat 1 Seat', '${CLUB}', '${UNION}',
            'RUNNING', 'mtt-v2', 'satellite', 'MTT', 40, 4,
            'a1000000-0000-4000-8000-000000000001', 1, 125, true, 1,
            now() - interval '30 minutes', now() - interval '30 minutes'
          );
          INSERT INTO public.tournament_escrow (tournament_id, enforced, gross_in, prize_balance)
          VALUES ('a1000000-0000-4000-8000-000000000002', true, 125, 125);
          INSERT INTO public.rake_records (tournament_id, club_id, rake_amount, is_tournament, source)
          VALUES ('a1000000-0000-4000-8000-000000000002', '${CLUB}', 12, true, 'entry');
          INSERT INTO public.tables (tournament_id, club_id, status, lifecycle, current_players)
          VALUES ('a1000000-0000-4000-8000-000000000002', '${CLUB}', 'running', 'open', 1);
          INSERT INTO public.tournament_players (tournament_id, club_id, user_id, chips, status, position, eliminated_at, elimination_sequence)
          VALUES
            ('a1000000-0000-4000-8000-000000000002', '${CLUB}', '${WINNER}', 30000, 'playing', NULL, NULL, NULL),
            ('a1000000-0000-4000-8000-000000000002', '${CLUB}', '${RUNNER_UP}', 0, 'eliminated', 2, now() - interval '2 minutes', 2),
            ('a1000000-0000-4000-8000-000000000002', '${CLUB}', '${THIRD}', 0, 'eliminated', 3, now() - interval '5 minutes', 1);
          SELECT public.fn_ca_lock_settlement_lane_for_satellite_finish('a1000000-0000-4000-8000-000000000002');
          SELECT public.fn_settle_satellite_tournament_pre_money_path_gate('a1000000-0000-4000-8000-000000000002', '${WINNER}')::text;
          ROLLBACK;
        `)
          .split('\n')
          .filter(Boolean)
          .at(-1)!
      );
      expect(promoSeatRes).toMatchObject({
        ok: true,
        fully_settled: true,
        status: 'COMPLETED',
        receipt_version: 2,
        seat_count: 1,
        entry_ticket_count: 0,
        remainder: { user_id: RUNNER_UP, position: 2, amount: 25 },
      });

      // 1A2-after: Promo Play Through enforced -> fallback value-ticket (target already RUNNING & late-reg closed) + remainder
      const promoTicketRes = JSON.parse(
        psql(`
          BEGIN;
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, variant, tournament_type,
            buy_in_amount, buy_in_fee, prize_pool, prize_pool_finalized, current_level, late_reg_levels, start_time, started_at
          ) VALUES (
            'a2000000-0000-4000-8000-000000000001', 'Closed Target 100', '${CLUB}', '${UNION}',
            'RUNNING', 'mtt-v2', 'nlh', 'MTT', 90, 10, 500, true, 5, 2, now() - interval '2 hours', now() - interval '2 hours'
          );
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, variant, tournament_type,
            buy_in_amount, buy_in_fee, satellite_target_id, satellite_seats,
            prize_pool, prize_pool_finalized, current_players, start_time, started_at
          ) VALUES (
            'a2000000-0000-4000-8000-000000000002', 'Sat Ticket Fallback', '${CLUB}', '${UNION}',
            'RUNNING', 'mtt-v2', 'satellite', 'MTT', 40, 4,
            'a2000000-0000-4000-8000-000000000001', 1, 125, true, 1,
            now() - interval '30 minutes', now() - interval '30 minutes'
          );
          INSERT INTO public.tournament_escrow (tournament_id, enforced, gross_in, prize_balance)
          VALUES ('a2000000-0000-4000-8000-000000000002', true, 125, 125);
          INSERT INTO public.rake_records (tournament_id, club_id, rake_amount, is_tournament, source)
          VALUES ('a2000000-0000-4000-8000-000000000002', '${CLUB}', 12, true, 'entry');
          INSERT INTO public.tables (tournament_id, club_id, status, lifecycle, current_players)
          VALUES ('a2000000-0000-4000-8000-000000000002', '${CLUB}', 'running', 'open', 1);
          INSERT INTO public.tournament_players (tournament_id, club_id, user_id, chips, status, position, eliminated_at, elimination_sequence)
          VALUES
            ('a2000000-0000-4000-8000-000000000002', '${CLUB}', '${WINNER}', 30000, 'playing', NULL, NULL, NULL),
            ('a2000000-0000-4000-8000-000000000002', '${CLUB}', '${RUNNER_UP}', 0, 'eliminated', 2, now() - interval '2 minutes', 2),
            ('a2000000-0000-4000-8000-000000000002', '${CLUB}', '${THIRD}', 0, 'eliminated', 3, now() - interval '5 minutes', 1);
          SELECT public.fn_ca_lock_settlement_lane_for_satellite_finish('a2000000-0000-4000-8000-000000000002');
          SELECT public.fn_settle_satellite_tournament_pre_money_path_gate('a2000000-0000-4000-8000-000000000002', '${WINNER}')::text;
          ROLLBACK;
        `)
          .split('\n')
          .filter(Boolean)
          .at(-1)!
      );
      expect(promoTicketRes).toMatchObject({
        ok: true,
        fully_settled: true,
        status: 'COMPLETED',
        receipt_version: 2,
        seat_count: 0,
        entry_ticket_count: 1,
        remainder: { user_id: RUNNER_UP, position: 2, amount: 25 },
      });

      // 1B-after: Bust-prepaid 2nd-place remainder adopted idempotently AND passes strict v2 receipt!
      const bustPrepaidRes = JSON.parse(
        psql(`
          BEGIN;
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, variant, tournament_type,
            buy_in_amount, buy_in_fee, prize_pool, prize_pool_finalized, start_time
          ) VALUES (
            'b1000000-0000-4000-8000-000000000001', 'Target 100', '${CLUB}', '${UNION}',
            'REGISTERING', 'mtt-v2', 'nlh', 'MTT', 90, 10, 0, false, now() + interval '2 hours'
          );
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, variant, tournament_type,
            buy_in_amount, buy_in_fee, satellite_target_id, satellite_seats,
            prize_pool, prize_pool_finalized, current_players, start_time, started_at
          ) VALUES (
            'b1000000-0000-4000-8000-000000000002', 'Sat Prepaid', '${CLUB}', '${UNION}',
            'RUNNING', 'mtt-v2', 'satellite', 'MTT', 40, 4,
            'b1000000-0000-4000-8000-000000000001', 1, 125, true, 1,
            now() - interval '30 minutes', now() - interval '30 minutes'
          );
          INSERT INTO public.tournament_escrow (tournament_id, enforced, gross_in, prize_balance)
          VALUES ('b1000000-0000-4000-8000-000000000002', true, 125, 125);
          INSERT INTO public.rake_records (tournament_id, club_id, rake_amount, is_tournament, source)
          VALUES ('b1000000-0000-4000-8000-000000000002', '${CLUB}', 12, true, 'entry');
          INSERT INTO public.tables (tournament_id, club_id, status, lifecycle, current_players)
          VALUES ('b1000000-0000-4000-8000-000000000002', '${CLUB}', 'running', 'open', 1);
          INSERT INTO public.tournament_players (tournament_id, club_id, user_id, chips, status, position, prize, eliminated_at, elimination_sequence)
          VALUES
            ('b1000000-0000-4000-8000-000000000002', '${CLUB}', '${WINNER}', 30000, 'playing', NULL, NULL, NULL, NULL),
            ('b1000000-0000-4000-8000-000000000002', '${CLUB}', '${RUNNER_UP}', 0, 'eliminated', 2, 25, now() - interval '2 minutes', 2),
            ('b1000000-0000-4000-8000-000000000002', '${CLUB}', '${THIRD}', 0, 'eliminated', 3, 0, now() - interval '5 minutes', 1);
          SELECT public.fn_ca_satellite_pay_left_over_locked('b1000000-0000-4000-8000-000000000002', '${RUNNER_UP}', 2, 25);
          SELECT public.fn_ca_lock_settlement_lane_for_satellite_finish('b1000000-0000-4000-8000-000000000002');
          SELECT public.fn_settle_satellite_tournament_pre_money_path_gate('b1000000-0000-4000-8000-000000000002', '${WINNER}')::text;
          ROLLBACK;
        `)
          .split('\n')
          .filter(Boolean)
          .at(-1)!
      );
      expect(bustPrepaidRes).toMatchObject({
        ok: true,
        fully_settled: true,
        status: 'COMPLETED',
        receipt_version: 2,
        seat_count: 1,
        remainder: { user_id: RUNNER_UP, position: 2, amount: 25 },
      });

      // 2-after: Bounty-only PKO final-two atomically finalizes expired entry period and settles runner-up head!
      const postBountyTwo = JSON.parse(
        psql(`
          BEGIN;
          SELECT set_config('request.jwt.claim.role', 'service_role', true);
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, variant, tournament_type,
            buy_in_amount, buy_in_fee, bounty_amount, is_bounty, is_pko,
            prize_pool, prize_pool_finalized, bounty_pool, current_level, late_reg_levels,
            current_players, start_time, started_at
          ) VALUES (
            'c1000000-0000-4000-8000-000000000001', 'Bounty Only PKO', '${CLUB}', '${UNION}',
            'RUNNING', 'mtt-v2', 'nlh', 'MTT', 0, 2, 20, true, true,
            0, false, 60, 4, 2, 2, now() - interval '20 minutes', now() - interval '20 minutes'
          );
          INSERT INTO public.tournament_escrow (tournament_id, enforced, bounty_in, bounty_balance)
          VALUES ('c1000000-0000-4000-8000-000000000001', true, 60, 60);
          INSERT INTO public.tournament_players (tournament_id, club_id, user_id, chips, status, current_bounty, position, eliminated_at, elimination_sequence)
          VALUES
            ('c1000000-0000-4000-8000-000000000001', '${CLUB}', '${WINNER}', 20000, 'playing', 40, NULL, NULL, NULL),
            ('c1000000-0000-4000-8000-000000000001', '${CLUB}', '${RUNNER_UP}', 10000, 'playing', 20, NULL, NULL, NULL),
            ('c1000000-0000-4000-8000-000000000001', '${CLUB}', '${THIRD}', 0, 'eliminated', 0, 3, now() - interval '1 minute', 1);
          SELECT public.fn_ca_bounty_only_pko_final_two('c1000000-0000-4000-8000-000000000001')::text;
          ROLLBACK;
        `)
          .split('\n')
          .filter(Boolean)
          .at(-1)!
      );
      expect(postBountyTwo).toMatchObject({
        ok: true,
        winner_user_id: WINNER,
        runner_up_user_id: RUNNER_UP,
        runner_up_head: 20,
      });

      // 3-after: 0-value Free Buy target refused, legacy satellite_target normalized on start, start_time ordering enforced, incomplete publish refused!
      const postZeroTargetAccepted = psql(`
        BEGIN;
        INSERT INTO public.tournaments (
          id, name, club_id, union_id, status, format_contract, variant, tournament_type,
          buy_in_amount, buy_in_fee, free_buy, guaranteed_prize, start_time
        ) VALUES (
          'd1000000-0000-4000-8000-000000000001', 'Free Buy 500 GTD', '${CLUB}', '${UNION}',
          'REGISTERING', 'mtt-v2', 'nlh', 'MTT', 0, 0, true, 0, now() + interval '3 hours'
        );
        SELECT public.fn_ca_satellite_target_accepts_new_feeder('d1000000-0000-4000-8000-000000000001')::text;
        ROLLBACK;
      `)
        .split('\n')
        .filter(Boolean)
        .at(-1);
      expect(postZeroTargetAccepted).toBe('false');

      // Incomplete satellite publish (satellite_seats = 0) refused at INSERT
      const incompletePublishErr = psqlExpectError(`
        BEGIN;
        INSERT INTO public.tournaments (
          id, name, club_id, union_id, status, format_contract, variant, tournament_type,
          buy_in_amount, buy_in_fee, prize_pool, prize_pool_finalized, start_time
        ) VALUES (
          'd2000000-0000-4000-8000-000000000001', 'Target 100', '${CLUB}', '${UNION}',
          'REGISTERING', 'mtt-v2', 'nlh', 'MTT', 90, 10, 0, false, now() + interval '4 hours'
        );
        INSERT INTO public.tournaments (
          id, name, club_id, union_id, status, format_contract, variant, tournament_type,
          buy_in_amount, buy_in_fee, satellite_target_id, satellite_seats, start_time
        ) VALUES (
          'd2000000-0000-4000-8000-000000000002', 'Bad Sat', '${CLUB}', '${UNION}',
          'REGISTERING', 'mtt-v2', 'satellite', 'MTT', 10, 1,
          'd2000000-0000-4000-8000-000000000001', 0, now() + interval '1 hour'
        );
        ROLLBACK;
      `);
      expect(incompletePublishErr).toContain(
        'Tournament cannot be published because its satellite contract is incomplete'
      );

      // Pre-start start_time update pushing feeder >= target refused by trg_lock_tournament_start_time_during_launch,
      // and union seat-only satellite backed by host club_treasury (5000 >= 100 + 200) is ready + legacy satellite_target normalizes on start!
      const legacyAndSchedule = JSON.parse(
        psql(`
          BEGIN;
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, variant, tournament_type,
            buy_in_amount, buy_in_fee, prize_pool, prize_pool_finalized, start_time
          ) VALUES (
            'd3000000-0000-4000-8000-000000000001', 'Target 200', '${CLUB}', '${UNION}',
            'REGISTERING', 'mtt-v2', 'nlh', 'MTT', 180, 20, 0, false, now() + interval '4 hours'
          );
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, variant, tournament_type,
            buy_in_amount, buy_in_fee, satellite_target, satellite_seats, late_reg_levels, prize_pool, start_time
          ) VALUES (
            'd3000000-0000-4000-8000-000000000002', 'Legacy Sat', '${CLUB}', '${UNION}',
            'REGISTERING', 'mtt-v2', 'satellite', 'MTT', 22.5, 2.5,
            'd3000000-0000-4000-8000-000000000001', 1, 6, 45, now() + interval '1 hour'
          );
          UPDATE public.tournaments
             SET status = 'RUNNING', started_at = now()
           WHERE id = 'd3000000-0000-4000-8000-000000000002';
          SELECT jsonb_build_object(
            'normalized_target_id', t.satellite_target_id,
            'readiness_state', (public.fn_tournament_management_readiness_for_row(to_jsonb(t))->>'state'),
            'sat_complete', (public.fn_tournament_management_readiness_for_row(to_jsonb(t))->>'satellite_contract_complete')::boolean
          )::text
            FROM public.tournaments t
           WHERE t.id = 'd3000000-0000-4000-8000-000000000002';
          ROLLBACK;
        `)
          .split('\n')
          .filter(Boolean)
          .at(-1)!
      );
      expect(legacyAndSchedule).toEqual({
        normalized_target_id: 'd3000000-0000-4000-8000-000000000001',
        readiness_state: 'ready',
        sat_complete: true,
      });

      const scheduleOrderErr = psqlExpectError(`
        BEGIN;
        INSERT INTO public.tournaments (
          id, name, club_id, union_id, status, format_contract, variant, tournament_type,
          buy_in_amount, buy_in_fee, prize_pool, prize_pool_finalized, start_time
        ) VALUES (
          'd4000000-0000-4000-8000-000000000001', 'Target 200', '${CLUB}', '${UNION}',
          'REGISTERING', 'mtt-v2', 'nlh', 'MTT', 180, 20, 0, false, now() + interval '2 hours'
        );
        INSERT INTO public.tournaments (
          id, name, club_id, union_id, status, format_contract, variant, tournament_type,
          buy_in_amount, buy_in_fee, satellite_target_id, satellite_seats, start_time
        ) VALUES (
          'd4000000-0000-4000-8000-000000000002', 'Feeder Sat', '${CLUB}', '${UNION}',
          'REGISTERING', 'mtt-v2', 'satellite', 'MTT', 22.5, 2.5,
          'd4000000-0000-4000-8000-000000000001', 1, now() + interval '1 hour'
        );
        UPDATE public.tournaments
           SET start_time = now() + interval '3 hours'
         WHERE id = 'd4000000-0000-4000-8000-000000000002';
        ROLLBACK;
      `);
      expect(scheduleOrderErr).toContain('SATELLITE_NEW_TARGET_SCHEDULE_UNAVAILABLE');

      // 4-after: fn_overlay_at_risk excludes finalized pools and keeps RUNNING late-reg events visible past 30m
      const overlayIds = JSON.parse(
        psql(`
          BEGIN;
          UPDATE public.union_wallets SET chip_balance = 5000 WHERE union_id = '${UNION}';
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, buy_in_amount, buy_in_fee,
            guaranteed_prize, prize_pool, prize_pool_finalized, current_players, start_time
          ) VALUES
            ('f1000000-0000-4000-8000-000000000001', 'Finalized Already', '${CLUB}', '${UNION}',
             'RUNNING', 'mtt-v2', 20, 2, 500, 100, true, 5, now() - interval '10 minutes'),
            ('f1000000-0000-4000-8000-000000000002', 'Running Late Reg 45m', '${CLUB}', '${UNION}',
             'RUNNING', 'mtt-v2', 20, 2, 500, 100, false, 5, now() - interval '45 minutes');
          SELECT COALESCE(jsonb_agg(tournament_id ORDER BY tournament_id), '[]'::jsonb)::text
            FROM public.fn_overlay_at_risk('${UNION}');
          ROLLBACK;
        `)
          .split('\n')
          .filter(Boolean)
          .at(-1)!
      );
      expect(overlayIds).toEqual(['f1000000-0000-4000-8000-000000000002']);

      // 5-after: Free Buy 60s closing add-on minute stays 60s across BOTH checkpointed and batch-target thaws,
      // while a multi-level from-start period (> 90s) only shifts addon_period_ends_at!
      const postThawLengths = JSON.parse(
        psql(`
          BEGIN;
          INSERT INTO public.tournaments (
            id, name, club_id, union_id, status, format_contract, free_buy, add_on_available, addon_from_start,
            addon_period_started_at, addon_period_ends_at, start_time, started_at
          ) VALUES
            ('e1000000-0000-4000-8000-000000000001', 'Closing Minute Checkpointed', '${CLUB}', '${UNION}',
             'RUNNING', 'mtt-v2', true, true, true,
             '2026-12-27T04:00:00Z'::timestamptz, '2026-12-27T04:01:00Z'::timestamptz,
             '2026-12-27T03:00:00Z'::timestamptz, '2026-12-27T03:00:00Z'::timestamptz),
            ('e1000000-0000-4000-8000-000000000002', 'Open Entry From Start', '${CLUB}', '${UNION}',
             'RUNNING', 'mtt-v2', true, true, true,
             '2026-12-27T03:00:00Z'::timestamptz, '2026-12-27T04:00:00Z'::timestamptz,
             '2026-12-27T03:00:00Z'::timestamptz, '2026-12-27T03:00:00Z'::timestamptz),
            ('e1000000-0000-4000-8000-000000000003', 'Closing Minute Batch Credit', '${CLUB}', '${UNION}',
             'RUNNING', 'mtt-v2', true, true, true,
             '2026-12-27T05:00:00Z'::timestamptz, '2026-12-27T05:01:00Z'::timestamptz,
             '2026-12-27T04:00:00Z'::timestamptz, '2026-12-27T04:00:00Z'::timestamptz);

          SELECT public.fn_thaw_platform_checkpointed('2026-12-27T03:59:30Z'::timestamptz, 300, 'test');

          INSERT INTO public.engine_maintenance_thaws (freeze_started_at, frozen_seconds, shifted)
          VALUES ('2026-12-27T05:00:10Z'::timestamptz, 180, '{"_targets_snapshotted": true}'::jsonb);
          INSERT INTO public.engine_maintenance_thaw_targets (freeze_started_at, step, target_id, credited_seconds)
          VALUES ('2026-12-27T05:00:10Z'::timestamptz, 'addon_period_ends_at', 'e1000000-0000-4000-8000-000000000003', 0);
          SELECT public.fn_credit_maintenance_thaw_targets('2026-12-27T05:00:10Z'::timestamptz, 180);

          SELECT jsonb_build_object(
            'closing_checkpointed_secs', (SELECT EXTRACT(EPOCH FROM (addon_period_ends_at - addon_period_started_at))::int FROM public.tournaments WHERE id = 'e1000000-0000-4000-8000-000000000001'),
            'open_entry_checkpointed_secs', (SELECT EXTRACT(EPOCH FROM (addon_period_ends_at - addon_period_started_at))::int FROM public.tournaments WHERE id = 'e1000000-0000-4000-8000-000000000002'),
            'closing_batch_secs', (SELECT EXTRACT(EPOCH FROM (addon_period_ends_at - addon_period_started_at))::int FROM public.tournaments WHERE id = 'e1000000-0000-4000-8000-000000000003')
          )::text;
          ROLLBACK;
        `)
          .split('\n')
          .filter(Boolean)
          .at(-1)!
      );
      expect(postThawLengths).toEqual({
        closing_checkpointed_secs: 60,
        open_entry_checkpointed_secs: 3900,
        closing_batch_secs: 60,
      });
    } finally {
      if (started) {
        runPgServer('pg_ctl', ['-D', dataDir, '-m', 'immediate', 'stop']);
      }
      rmSync(pgDir, { recursive: true, force: true });
      rmSync(sockDir, { recursive: true, force: true });
    }
  }
);
