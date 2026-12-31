-- Phase 5: Hot-Path Covering Indexes + Enterprise Floor, Cage, Webhook, Hardware & World Hub Tables
-- All tables enforce RLS with explicit service_role grants and zero unindexed foreign keys.

-- 1. P5-03: Eliminate hot-polling sequential scans on 4 high-traffic Commander tables
CREATE INDEX IF NOT EXISTS idx_p5_cmd_print_jobs_venue_status_created
  ON public.commander_print_jobs (venue_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_p5_cmd_tournament_points_leaderboard_points
  ON public.commander_tournament_points (leaderboard_id, points DESC);

CREATE INDEX IF NOT EXISTS idx_p5_cmd_tournament_points_tournament
  ON public.commander_tournament_points (tournament_id);

CREATE INDEX IF NOT EXISTS idx_p5_cmd_notifications_player_unread
  ON public.commander_notifications (player_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_p5_cmd_notifications_venue_created
  ON public.commander_notifications (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_p5_cmd_player_sessions_venue_status
  ON public.commander_player_sessions (venue_id, status, check_in_at DESC);

-- 2. P5-02: Unclaimed Prize Escrow (closes tournament closeout variance without losing penny-exact accounting)
CREATE TABLE IF NOT EXISTS public.commander_unclaimed_prize_escrow (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  tournament_id uuid NOT NULL REFERENCES public.commander_tournaments(id) ON DELETE CASCADE,
  entry_id uuid,
  member_id uuid REFERENCES public.commander_members(id) ON DELETE SET NULL,
  player_name text NOT NULL,
  finish_position integer,
  amount_dollars numeric(12,2) NOT NULL CHECK (amount_dollars > 0),
  status text NOT NULL DEFAULT 'escrowed' CHECK (status IN ('escrowed', 'claimed', 'escheated', 'voided')),
  escrowed_by uuid,
  escrowed_at timestamptz NOT NULL DEFAULT now(),
  claimed_by uuid,
  claimed_at timestamptz,
  payout_transaction_id uuid,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_p5_unclaimed_escrow_venue_status ON public.commander_unclaimed_prize_escrow (venue_id, status, escrowed_at DESC);
CREATE INDEX IF NOT EXISTS idx_p5_unclaimed_escrow_tournament ON public.commander_unclaimed_prize_escrow (tournament_id);
CREATE INDEX IF NOT EXISTS idx_p5_unclaimed_escrow_member ON public.commander_unclaimed_prize_escrow (member_id);
ALTER TABLE public.commander_unclaimed_prize_escrow ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_unclaimed_prize_escrow FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_unclaimed_prize_escrow TO service_role;
DROP POLICY IF EXISTS service_role_all_unclaimed_escrow ON public.commander_unclaimed_prize_escrow;
CREATE POLICY service_role_all_unclaimed_escrow ON public.commander_unclaimed_prize_escrow FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 3. P5-11: Cash-Game Chip-Runner Custody Pipeline (Seat -> Runner PIN -> Cage Fill -> Dealer Confirm)
CREATE TABLE IF NOT EXISTS public.commander_chip_runner_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  table_number integer NOT NULL CHECK (table_number > 0),
  seat_number integer CHECK (seat_number IS NULL OR (seat_number >= 1 AND seat_number <= 12)),
  member_id uuid REFERENCES public.commander_members(id) ON DELETE SET NULL,
  player_name text NOT NULL,
  amount_dollars numeric(12,2) NOT NULL CHECK (amount_dollars > 0),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency IN ('USD', 'CAD', 'EUR', 'GBP')),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'picked_up', 'cage_filled', 'delivered', 'cancelled')),
  requested_by uuid,
  requested_at timestamptz NOT NULL DEFAULT now(),
  runner_staff_id uuid,
  runner_name text,
  picked_up_at timestamptz,
  cage_staff_id uuid,
  cage_filled_at timestamptz,
  cash_transaction_id uuid,
  delivered_confirmed_by uuid,
  delivered_at timestamptz,
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text,
  idempotency_key text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_p5_chip_runner_venue_status ON public.commander_chip_runner_tickets (venue_id, status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_p5_chip_runner_member ON public.commander_chip_runner_tickets (member_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_p5_chip_runner_idempotency ON public.commander_chip_runner_tickets (venue_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE public.commander_chip_runner_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_chip_runner_tickets FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_chip_runner_tickets TO service_role;
DROP POLICY IF EXISTS service_role_all_chip_runner ON public.commander_chip_runner_tickets;
CREATE POLICY service_role_all_chip_runner ON public.commander_chip_runner_tickets FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 4. P5-12: Front-Money / Wire Sub-Ledgers & Multi-Currency FX Cage Support
CREATE TABLE IF NOT EXISTS public.commander_front_money_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES public.commander_members(id) ON DELETE CASCADE,
  balance_usd numeric(14,2) NOT NULL DEFAULT 0 CHECK (balance_usd >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, member_id)
);
CREATE INDEX IF NOT EXISTS idx_p5_front_money_acct_member ON public.commander_front_money_accounts (member_id);
ALTER TABLE public.commander_front_money_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_front_money_accounts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_front_money_accounts TO service_role;
DROP POLICY IF EXISTS service_role_all_front_money_acct ON public.commander_front_money_accounts;
CREATE POLICY service_role_all_front_money_acct ON public.commander_front_money_accounts FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE TABLE IF NOT EXISTS public.commander_front_money_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.commander_front_money_accounts(id) ON DELETE CASCADE,
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES public.commander_members(id) ON DELETE CASCADE,
  entry_type text NOT NULL CHECK (entry_type IN ('wire_deposit', 'cash_deposit', 'fx_deposit', 'draw_buyin', 'draw_tournament', 'wire_return', 'cash_return', 'adjustment')),
  source_currency text NOT NULL DEFAULT 'USD' CHECK (source_currency IN ('USD', 'CAD', 'EUR', 'GBP')),
  source_amount numeric(14,2) NOT NULL CHECK (source_amount > 0),
  fx_rate_to_usd numeric(12,6) NOT NULL DEFAULT 1.000000 CHECK (fx_rate_to_usd > 0),
  usd_amount numeric(14,2) NOT NULL CHECK (usd_amount > 0),
  balance_after_usd numeric(14,2) NOT NULL CHECK (balance_after_usd >= 0),
  reference_number text,
  counts_toward_title31 boolean NOT NULL DEFAULT true,
  processed_by uuid,
  approved_by uuid,
  idempotency_key text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_p5_fm_ledger_account ON public.commander_front_money_ledger (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_p5_fm_ledger_venue_created ON public.commander_front_money_ledger (venue_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_p5_fm_ledger_member ON public.commander_front_money_ledger (member_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_p5_fm_ledger_idempotency ON public.commander_front_money_ledger (venue_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE public.commander_front_money_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_front_money_ledger FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_front_money_ledger TO service_role;
DROP POLICY IF EXISTS service_role_all_front_money_ledger ON public.commander_front_money_ledger;
CREATE POLICY service_role_all_front_money_ledger ON public.commander_front_money_ledger FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 5. P5-17: Hardware Fleet Telemetry (Rail Tablet Battery & Star CloudPRNT Paper/Jam Watchdog)
CREATE TABLE IF NOT EXISTS public.commander_hardware_telemetry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  device_key text NOT NULL,
  device_type text NOT NULL CHECK (device_type IN ('dealer_tablet', 'table_tablet', 'tv_display', 'kiosk', 'thermal_printer', 'id_scanner', 'lan_bridge')),
  label text NOT NULL,
  battery_pct integer CHECK (battery_pct IS NULL OR (battery_pct >= 0 AND battery_pct <= 100)),
  is_charging boolean,
  printer_status text CHECK (printer_status IS NULL OR printer_status IN ('ready', 'paper_low', 'paper_out', 'cover_open', 'jammed', 'offline')),
  scanner_connected boolean,
  app_version text,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  alert_active boolean NOT NULL DEFAULT false,
  alert_reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, device_key)
);
CREATE INDEX IF NOT EXISTS idx_p5_hw_telemetry_venue_seen ON public.commander_hardware_telemetry (venue_id, last_seen_at DESC);
ALTER TABLE public.commander_hardware_telemetry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_hardware_telemetry FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_hardware_telemetry TO service_role;
DROP POLICY IF EXISTS service_role_all_hw_telemetry ON public.commander_hardware_telemetry;
CREATE POLICY service_role_all_hw_telemetry ON public.commander_hardware_telemetry FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 6. P5-19: Outbound Partner Webhooks (HMAC-SHA256 signed + dead-letter replay)
CREATE TABLE IF NOT EXISTS public.commander_partner_webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  name text NOT NULL,
  endpoint_url text NOT NULL,
  signing_secret_encrypted text NOT NULL,
  subscribed_events text[] NOT NULL DEFAULT '{}'::text[],
  is_active boolean NOT NULL DEFAULT true,
  consecutive_failures integer NOT NULL DEFAULT 0,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_p5_webhooks_venue_active ON public.commander_partner_webhooks (venue_id, is_active);
ALTER TABLE public.commander_partner_webhooks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_partner_webhooks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_partner_webhooks TO service_role;
DROP POLICY IF EXISTS service_role_all_partner_webhooks ON public.commander_partner_webhooks;
CREATE POLICY service_role_all_partner_webhooks ON public.commander_partner_webhooks FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE TABLE IF NOT EXISTS public.commander_webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_id uuid NOT NULL REFERENCES public.commander_partner_webhooks(id) ON DELETE CASCADE,
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  event_id uuid NOT NULL DEFAULT gen_random_uuid(),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'retrying', 'dead_letter')),
  attempt_count integer NOT NULL DEFAULT 0,
  http_status integer,
  last_error text,
  next_retry_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_p5_webhook_deliv_webhook ON public.commander_webhook_deliveries (webhook_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_p5_webhook_deliv_venue_status ON public.commander_webhook_deliveries (venue_id, status, created_at DESC);
ALTER TABLE public.commander_webhook_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_webhook_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_webhook_deliveries TO service_role;
DROP POLICY IF EXISTS service_role_all_webhook_deliv ON public.commander_webhook_deliveries;
CREATE POLICY service_role_all_webhook_deliv ON public.commander_webhook_deliveries FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 7. P5-22: Multi-Day Tournament Series / Festival Hub
CREATE TABLE IF NOT EXISTS public.commander_tournament_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  description text,
  start_date date NOT NULL,
  end_date date NOT NULL,
  total_guaranteed_dollars numeric(14,2) DEFAULT 0,
  banner_url text,
  is_published boolean NOT NULL DEFAULT true,
  tournament_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_p5_series_venue_dates ON public.commander_tournament_series (venue_id, start_date DESC);
ALTER TABLE public.commander_tournament_series ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_tournament_series FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_tournament_series TO service_role;
DROP POLICY IF EXISTS service_role_all_series ON public.commander_tournament_series;
CREATE POLICY service_role_all_series ON public.commander_tournament_series FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 8. P5-25: Opt-In Game-Start & Mutual-Friend Seated Push Alerts (with RG suppression)
CREATE TABLE IF NOT EXISTS public.commander_game_start_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  alert_kind text NOT NULL CHECK (alert_kind IN ('game_start', 'mutual_friend_seated')),
  game_type text,
  stakes text,
  min_players integer NOT NULL DEFAULT 4 CHECK (min_players >= 1 AND min_players <= 10),
  friend_user_id uuid,
  is_active boolean NOT NULL DEFAULT true,
  last_triggered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_p5_game_alerts_user_active ON public.commander_game_start_alerts (user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_p5_game_alerts_venue_active ON public.commander_game_start_alerts (venue_id, alert_kind, is_active);
ALTER TABLE public.commander_game_start_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_game_start_alerts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_game_start_alerts TO service_role;
DROP POLICY IF EXISTS service_role_all_game_alerts ON public.commander_game_start_alerts;
CREATE POLICY service_role_all_game_alerts ON public.commander_game_start_alerts FOR ALL TO service_role USING (true) WITH CHECK (true);
