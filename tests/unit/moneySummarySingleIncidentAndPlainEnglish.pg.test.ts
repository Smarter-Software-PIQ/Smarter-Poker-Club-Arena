/**
 * REAL ISOLATED POSTGRESQL 17 FAIL-BEFORE / PASS-AFTER PROOF FOR DEC 29, 2026
 * MONEY INTEGRITY DAILY SUMMARY ROOT-CAUSE FIXES.
 *
 * Loads the authentic pre-fix production function definitions from
 * tests/fixtures/money-summary-dec29/preimages.sql, verifies their exact
 * pre-image MD5s match production before our migration, reproduces every
 * single Dec 29 failure (fail-before), installs the authoritative migration
 * 20261229171800_money_summary_single_incident_scope_and_plain_english.sql
 * (verifying all pre-image guards, rolled-back probes, post-image MD5 guards,
 * and @live-proof), and proves every defect is eliminated (pass-after).
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const ROOT = resolve(__dirname, '../..');
const PREIMAGES = readFileSync(
  resolve(ROOT, 'tests/fixtures/money-summary-dec29/preimages.sql'),
  'utf8'
);
const MIGRATION_PATH = resolve(
  ROOT,
  'supabase/migrations/20261229171800_money_summary_single_incident_scope_and_plain_english.sql'
);

const LIVE_PROOF = readFileSync(MIGRATION_PATH, 'utf8')
  .split('\n')
  .find((line) => line.startsWith('-- @live-proof: '))!
  .slice('-- @live-proof: '.length)
  .trim();

const SCHEMA_SQL = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS smarter_private;

CREATE TABLE public.unions (
  id uuid PRIMARY KEY,
  name text
);

CREATE TABLE public.clubs (
  id uuid PRIMARY KEY,
  name text,
  union_id uuid,
  bbj_rake_enabled boolean DEFAULT true,
  lifecycle_status text DEFAULT 'active',
  asset text DEFAULT 'chips'
);

CREATE TABLE public.union_clubs (
  union_id uuid NOT NULL,
  club_id uuid NOT NULL,
  PRIMARY KEY (union_id, club_id)
);

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY,
  display_name text,
  username text
);

CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY,
  name text,
  club_id uuid
);

CREATE TABLE public.tables (
  id uuid PRIMARY KEY,
  name text,
  club_id uuid,
  tournament_id uuid,
  small_blind numeric DEFAULT 0.05,
  big_blind numeric DEFAULT 0.10,
  game_variant text DEFAULT 'nlh'
);

CREATE TABLE public.hand_history (
  id uuid PRIMARY KEY,
  table_id uuid,
  tournament_id uuid,
  hand_number bigint,
  game_variant text DEFAULT 'nlh',
  pot_size numeric DEFAULT 15,
  rake_amount numeric DEFAULT 0.25,
  bbj_amount numeric DEFAULT 0,
  players jsonb DEFAULT '[{"id":"1"},{"id":"2"},{"id":"3"},{"id":"4"}]'::jsonb,
  community_cards text[] DEFAULT ARRAY['As','Kd','Qc','Jh','Ts'],
  cash_rake_policy jsonb,
  created_at timestamptz DEFAULT now() - interval '20 minutes'
);

CREATE TABLE public.ca_rake_rules (
  id integer PRIMARY KEY,
  bbj_min_players_dealt integer DEFAULT 3,
  bbj_ineligible_variants text[] DEFAULT ARRAY[]::text[]
);
INSERT INTO public.ca_rake_rules (id, bbj_min_players_dealt, bbj_ineligible_variants)
VALUES (1, 3, ARRAY['ofc']);

CREATE TABLE public.rake_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hand_id uuid,
  table_id uuid,
  rake_amount numeric DEFAULT 0.25,
  bbj_contribution numeric DEFAULT 0,
  pot_size numeric DEFAULT 15,
  num_players integer DEFAULT 4,
  rake_method text DEFAULT 'WEIGHTED_CONTRIBUTED',
  player_contributions jsonb,
  source text DEFAULT 'atomic_distribute_rake',
  is_tournament boolean DEFAULT false,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now() - interval '20 minutes'
);

CREATE TABLE public.bbj_contributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hand_id uuid,
  amount numeric
);

CREATE TABLE public.hand_bank_obligation_pending (
  hand_id uuid,
  table_id uuid,
  hand_number bigint,
  kind text,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.rake_attributions (
  hand_id uuid,
  weighted_rake_credit numeric
);

CREATE TABLE public.ca_diamond_rake_accrual (
  table_id uuid,
  hand_number bigint,
  kind text,
  amount numeric
);

CREATE TABLE public.hand_atomic_commits (
  hand_id uuid PRIMARY KEY,
  table_id uuid,
  hand_number bigint,
  post_commit_payload jsonb,
  post_commit_completed_at timestamptz,
  committed_at timestamptz DEFAULT now()
);

CREATE TABLE public.cash_rake_pending (
  hand_id uuid PRIMARY KEY,
  table_id uuid,
  hand_number bigint,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.ledger_reconcile_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_date date DEFAULT CURRENT_DATE,
  run_ts timestamptz DEFAULT now(),
  entity_type text NOT NULL,
  entity_id uuid,
  ledger_balance numeric,
  stored_balance numeric,
  drift numeric,
  severity text NOT NULL,
  metadata jsonb DEFAULT '{}'::jsonb,
  notes text,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.ca_drift_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  classification text NOT NULL,
  severity text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  dedupe_key text,
  discrepancy_amount numeric,
  expected_amount numeric,
  actual_amount numeric,
  layer text,
  entity_type text,
  entity_id uuid,
  club_id uuid,
  union_id uuid,
  table_id uuid,
  tournament_id uuid,
  hand_id uuid,
  suspected_cause text,
  metadata jsonb DEFAULT '{}'::jsonb,
  occurrences integer DEFAULT 1,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.financial_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  severity text NOT NULL,
  message text,
  context jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.operational_alert_events (
  id bigint PRIMARY KEY,
  source text NOT NULL,
  event_key text NOT NULL,
  alertname text NOT NULL,
  status text NOT NULL,
  severity text NOT NULL,
  payload jsonb DEFAULT '{}'::jsonb,
  investigation_status text DEFAULT 'new',
  delivery_count bigint DEFAULT 1,
  received_at timestamptz DEFAULT now(),
  last_received_at timestamptz DEFAULT now()
);

CREATE TABLE public.push_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id uuid,
  title text,
  body text,
  url text,
  event text,
  tag text,
  status text DEFAULT 'pending',
  related_entity_id uuid,
  failure_reason text
);

CREATE TABLE smarter_private.reliability_settings (
  id boolean PRIMARY KEY DEFAULT true,
  notify_mode text DEFAULT 'critical_only',
  owner_user_id uuid DEFAULT '47965354-0e56-43ef-931c-ddaab82af765'::uuid,
  system_sender_id uuid DEFAULT '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid,
  max_dm_per_hour integer DEFAULT 4,
  reminder_hours integer DEFAULT 4,
  reminder_minutes integer[] DEFAULT ARRAY[30, 120, 360, 1440]
);
INSERT INTO smarter_private.reliability_settings DEFAULT VALUES;

CREATE TABLE smarter_private.reliability_legal_transitions (
  from_status text NOT NULL,
  to_status text NOT NULL,
  PRIMARY KEY (from_status, to_status)
);
INSERT INTO smarter_private.reliability_legal_transitions (from_status, to_status)
SELECT a, b
  FROM unnest(ARRAY['investigating', 'recovering', 'contained', 'escalated', 'verifying', 'recovered', 'stale_unverified']) a
 CROSS JOIN unnest(ARRAY['investigating', 'recovering', 'contained', 'escalated', 'verifying', 'recovered', 'stale_unverified', 'closed']) b
 WHERE a <> b;

CREATE TABLE smarter_private.reliability_alert_classes (
  id bigserial PRIMARY KEY,
  priority integer NOT NULL DEFAULT 200,
  source_pattern text NOT NULL DEFAULT '%',
  alertname_pattern text NOT NULL DEFAULT '%',
  job_pattern text NOT NULL DEFAULT '%',
  severity_pattern text NOT NULL DEFAULT '%',
  incident_class text NOT NULL,
  default_severity text NOT NULL DEFAULT 'warning',
  escalate_immediately boolean NOT NULL DEFAULT false,
  is_incident boolean NOT NULL DEFAULT true,
  hold_down_seconds integer,
  hold_down_flaps integer,
  hold_down_flap_window_seconds integer,
  quiet_window_seconds integer DEFAULT 1800,
  enabled boolean NOT NULL DEFAULT true
);

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, incident_class, default_severity, is_incident)
VALUES
  (150, 'owner-operational-push', 'financial_incident%', 'money_integrity', 'critical', true),
  (150, 'owner-operational-notifications', 'financial_incident%', 'money_integrity', 'critical', true),
  (200, '%', '%chip drift%', 'money_integrity', 'critical', true),
  (200, '%', 'ServerTableEngine.authoritative_hand_semantic_refusal', 'money_integrity', 'critical', true),
  (200, '%', 'WeeklyPayout%', 'money_integrity', 'critical', true),
  (200, 'weekly-payout', '%', 'money_integrity', 'critical', true),
  (200, '%', 'fn_ca_ledger_replay', 'money_integrity', 'critical', true),
  (200, '%', 'ledger_invariant.%', 'money_integrity', 'critical', true),
  (200, '%', 'TournamentBountyRecoveryLaneFailing', 'money_integrity', 'critical', true),
  (400, 'financial-alerts-%', '%', 'money_integrity', 'warning', true),
  (400, 'drift-incidents-%', '%', 'money_integrity', 'warning', true);

CREATE TABLE smarter_private.reliability_sources_without_resolve (
  source text PRIMARY KEY
);
INSERT INTO smarter_private.reliability_sources_without_resolve (source)
VALUES ('owner-operational-notifications'), ('daily-window'), ('install-queue');

CREATE TABLE smarter_private.reliability_producer_hosts (
  source text PRIMARY KEY,
  host text NOT NULL
);

CREATE TABLE smarter_private.host_heartbeats (
  host text PRIMARY KEY,
  expected boolean DEFAULT true,
  silence_event_key text
);

CREATE TABLE smarter_private.reliability_runbooks (
  id text PRIMARY KEY,
  enabled boolean DEFAULT false,
  eligibility jsonb DEFAULT '{}'::jsonb
);

CREATE TABLE smarter_private.reliability_alert_members (
  member_key text PRIMARY KEY,
  fingerprint text NOT NULL,
  status text NOT NULL,
  resolvable boolean NOT NULL DEFAULT true,
  episode text,
  episode_at timestamptz,
  last_event_at timestamptz,
  last_received_at timestamptz,
  last_firing_at timestamptz,
  last_firing_received_at timestamptz
);

CREATE TABLE smarter_private.reliability_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint text NOT NULL,
  incident_class text NOT NULL,
  title text NOT NULL,
  severity text NOT NULL,
  status text NOT NULL DEFAULT 'investigating',
  escalation_state text NOT NULL DEFAULT 'none',
  escalation_reason text,
  resolution_state text NOT NULL DEFAULT 'none',
  closure_basis text,
  source text NOT NULL,
  alertname text NOT NULL,
  group_key text NOT NULL,
  related_incident_id uuid,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_firing_at timestamptz,
  last_firing_received_at timestamptz,
  last_resolved_at timestamptz,
  firing_since timestamptz,
  class_rule_id bigint,
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status_changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  escalated_at timestamptz,
  recovered_at timestamptz,
  closed_at timestamptz,
  occurrence_count bigint NOT NULL DEFAULT 1,
  recurrence_count integer NOT NULL DEFAULT 0,
  reminder_count integer NOT NULL DEFAULT 0,
  awaiting_live_delivery boolean NOT NULL DEFAULT false,
  latest_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  engine_release text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX reliability_incidents_open_fp_idx
  ON smarter_private.reliability_incidents (fingerprint)
  WHERE status <> 'closed';

CREATE TABLE smarter_private.reliability_observations (
  id bigserial PRIMARY KEY,
  inbox_event_id bigint NOT NULL,
  delivery_count bigint NOT NULL,
  status text NOT NULL,
  severity text NOT NULL,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  incident_id uuid,
  disposition text,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (inbox_event_id, delivery_count, status)
);

CREATE TABLE smarter_private.reliability_incident_events (
  id bigserial PRIMARY KEY,
  incident_id uuid NOT NULL,
  kind text NOT NULL,
  from_status text,
  to_status text,
  reason text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE smarter_private.reliability_notifications (
  id bigserial PRIMARY KEY,
  incident_id uuid,
  seq integer NOT NULL DEFAULT 1,
  request_id uuid,
  group_key text,
  kind text NOT NULL,
  state text NOT NULL DEFAULT 'suppressed_observe',
  body text,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  message_id uuid,
  sent_at timestamptz,
  push_outbox_id uuid,
  push_state text,
  push_detail text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE smarter_private.reliability_notification_incidents (
  notification_id bigint NOT NULL,
  incident_id uuid NOT NULL,
  PRIMARY KEY (notification_id, incident_id)
);

CREATE TABLE smarter_private.reliability_incident_claims (
  incident_id uuid PRIMARY KEY,
  expires_at timestamptz NOT NULL
);

CREATE TABLE smarter_private.reliability_owner_money_summaries (
  summary_date date PRIMARY KEY,
  notification_ids bigint[],
  incident_ids uuid[],
  body text,
  message_id uuid,
  push_outbox_id uuid,
  created_at timestamptz DEFAULT clock_timestamp()
);

CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_conversation()
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT 'aaaaaaaa-0000-4000-8000-000000000001'::uuid
$$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_render_escalation(uuid, text, bigint)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT 'handoff'
$$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_proved_source_resolution(uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT false
$$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_episode_count(text, timestamptz)
RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT 1
$$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_engine_episode_identity(text, jsonb)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT NULL::jsonb
$$;

CREATE OR REPLACE FUNCTION public.fn_send_message_once(uuid, uuid, uuid, text, text, jsonb)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('message_id', gen_random_uuid())
$$;

CREATE OR REPLACE FUNCTION public.fn_rake_spec_checksum()
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'spec-v1'
$$;

CREATE OR REPLACE FUNCTION public.fn_rake_law_violations(p_window interval DEFAULT '02:00:00'::interval)
RETURNS TABLE(
  kind text,
  hand_id uuid,
  table_id uuid,
  occurred_at timestamptz,
  small_blind numeric,
  big_blind numeric,
  pot numeric,
  rake numeric,
  allowed numeric
) LANGUAGE sql STABLE AS $$
  SELECT NULL::text, NULL::uuid, NULL::uuid, NULL::timestamptz,
         NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric
   WHERE false
$$;

CREATE OR REPLACE FUNCTION public.fn_club_bbj_switch_allows_drop(p_club_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_bbj boolean;
  v_life text;
BEGIN
  IF p_club_id IS NULL THEN RETURN true; END IF;
  SELECT c.bbj_rake_enabled, c.lifecycle_status INTO v_bbj, v_life FROM public.clubs c WHERE c.id = p_club_id;
  IF v_bbj IS FALSE AND COALESCE(v_life, '') <> 'retired' THEN RETURN false; END IF;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.fn_effective_bbj_drop(
  p_bb numeric, p_dealt integer, p_saw_flop boolean, p_club_id uuid,
  p_table_id uuid, p_variant text, p_sb numeric, p_pot numeric, p_rake numeric
) RETURNS numeric LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF NOT p_saw_flop OR COALESCE(p_dealt, 0) < 3 THEN RETURN 0; END IF;
  IF NOT public.fn_club_bbj_switch_allows_drop(p_club_id) THEN RETURN 0; END IF;
  RETURN 0.06;
END $$;

CREATE OR REPLACE FUNCTION public.fn_ca_remeasure_entity(p_entity_type text, p_entity_id uuid)
RETURNS TABLE(measurable boolean, severity text, ledger_balance numeric, stored_balance numeric)
LANGUAGE sql STABLE AS $$
  SELECT true, 'critical'::text, 0.00::numeric, 0.06::numeric
$$;

-- Authentic scope-enforcing raiser matching production fn_ca_raise_drift_incident's
-- fn_ca_is_midway_scope gate and column persistence.
CREATE OR REPLACE FUNCTION public.fn_ca_raise_drift_incident(
  p_source text,
  p_classification text,
  p_severity text,
  p_dedupe_key text,
  p_discrepancy numeric DEFAULT NULL::numeric,
  p_expected numeric DEFAULT NULL::numeric,
  p_actual numeric DEFAULT NULL::numeric,
  p_layer text DEFAULT NULL::text,
  p_entity_type text DEFAULT NULL::text,
  p_entity_id uuid DEFAULT NULL::uuid,
  p_club_id uuid DEFAULT NULL::uuid,
  p_union_id uuid DEFAULT NULL::uuid,
  p_table_id uuid DEFAULT NULL::uuid,
  p_tournament_id uuid DEFAULT NULL::uuid,
  p_hand_id uuid DEFAULT NULL::uuid,
  p_settlement_id text DEFAULT NULL::text,
  p_wallet_ids uuid[] DEFAULT NULL::uuid[],
  p_transaction_ids uuid[] DEFAULT NULL::uuid[],
  p_suspected_cause text DEFAULT NULL::text,
  p_ledger_balanced boolean DEFAULT NULL::boolean,
  p_metadata jsonb DEFAULT NULL::jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_id uuid;
BEGIN
  IF NOT public.fn_ca_is_midway_scope(p_union_id, p_club_id, p_table_id, p_tournament_id, COALESCE(p_metadata, '{}'::jsonb)) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.ca_drift_incidents (
    source, classification, severity, dedupe_key, discrepancy_amount, expected_amount, actual_amount,
    layer, entity_type, entity_id, club_id, union_id, table_id, tournament_id, hand_id, suspected_cause, metadata
  ) VALUES (
    p_source, p_classification, p_severity, p_dedupe_key, p_discrepancy, p_expected, p_actual,
    p_layer, p_entity_type, p_entity_id, p_club_id, p_union_id, p_table_id, p_tournament_id, p_hand_id, p_suspected_cause, COALESCE(p_metadata, '{}'::jsonb)
  ) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
`;

describe('Dec 29 Money Integrity Daily Summary fail-before / pass-after proof (isolated PG17)', () => {
  it('reproduces all four failure classes on pre-fix SQL and proves the migration fixes and hardens every single one', () => {
    const bin = [
      '/opt/homebrew/opt/postgresql@17/bin',
      '/opt/homebrew/bin',
      '/usr/lib/postgresql/17/bin',
      '/usr/lib/postgresql/18/bin',
      '/usr/lib/postgresql/16/bin',
      '/usr/bin',
    ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
    if (!bin) throw new Error('PostgreSQL binaries are required for Dec 29 PG17 proof');

    const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
    mkdirSync(cache, { recursive: true });
    const scratch = mkdtempSync(resolve(cache, 'money-summary-dec29-'));
    if (asRoot) chmodSync(scratch, 0o777);
    const socket = scratchPostgresSocket();
    const data = resolve(scratch, 'data');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LC_ALL: 'C',
      PGHOST: socket,
      PGPORT: SCRATCH_POSTGRES_PORT,
      PGDATABASE: 'postgres',
      PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
      PGSSLMODE: 'disable',
    };
    delete env.PGSERVICE;
    delete env.PGSERVICEFILE;

    const run = (cmd: string, args: string[], input?: string) => {
      const drop = asRoot && cmd !== 'psql';
      return execFileSync(
        drop ? 'su' : `${bin}/${cmd}`,
        drop
          ? [
              '-s',
              '/bin/sh',
              'nobody',
              '-c',
              `"${bin}/${cmd}" ${args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ')}`,
            ]
          : args,
        { env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
      );
    };
    const execSql = (q: string) => run('psql', ['-q', '-X', '-v', 'ON_ERROR_STOP=1'], q);
    const queryOne = (q: string) =>
      run('psql', ['-q', '-X', '-v', 'ON_ERROR_STOP=1', '-tA'], q).trim();

    let started = false;
    try {
      run('initdb', ['-D', data, '--auth=trust', '--encoding=UTF8', '--locale=C']);
      const log = resolve(scratch, 'pg.log');
      showServerLogWhenStartFails(log, () =>
        run('pg_ctl', ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socket), 'start'])
      );
      started = true;

      execSql(SCHEMA_SQL);
      execSql(PREIMAGES);
      execSql(`
        CREATE TRIGGER trg_ca_reconcile_log_incident
        AFTER INSERT ON public.ledger_reconcile_log
        FOR EACH ROW EXECUTE FUNCTION public.fn_ca_reconcile_log_to_incident();
      `);

      // Seed entities matching exact Dec 29 production shapes:
      // 1. Midway Union + Midway Club + Midway Table + Hand 63688933
      // 2. Standalone non-Midway certification fixture club "Cert RH 04306263" + Table "Cert RH"
      // 3. Retired club with bbj_rake_enabled = false + active club with snapshot false
      execSql(`
        INSERT INTO public.unions VALUES ('fade0000-0000-0000-0000-000000000001', 'Midway Union');
        INSERT INTO public.clubs (id, name, union_id, bbj_rake_enabled, lifecycle_status) VALUES
          ('fade0000-0000-0000-0000-000000000001', 'Midway Union', 'fade0000-0000-0000-0000-000000000001', true, 'active'),
          ('c1000000-0000-4000-8000-000000000001', 'Club JAQK', 'fade0000-0000-0000-0000-000000000001', true, 'active'),
          ('259f734d-31a8-4c3c-a136-d835558af808', 'Cert RH 04306263', NULL, false, 'retired'),
          ('c2000000-0000-4000-8000-000000000002', 'Retired Cash Club', NULL, false, 'retired');
        INSERT INTO public.tables (id, name, club_id, small_blind, big_blind, game_variant) VALUES
          ('a0522fac-c559-4a95-91bd-a64b8446a9ee', 'Cert RH', '259f734d-31a8-4c3c-a136-d835558af808', 0.05, 0.10, 'nlh'),
          ('b0522fac-c559-4a95-91bd-a64b8446a9ee', 'NLH 0.05/0.10 Midway', 'c1000000-0000-4000-8000-000000000001', 0.05, 0.10, 'nlh'),
          ('c0522fac-c559-4a95-91bd-a64b8446a9ee', 'Retired NLH Table', 'c2000000-0000-4000-8000-000000000002', 0.05, 0.10, 'nlh');
        INSERT INTO public.hand_history (id, table_id, hand_number, cash_rake_policy) VALUES
          ('d90b1f23-d0af-448e-9484-8e84bd2a22ed', 'a0522fac-c559-4a95-91bd-a64b8446a9ee', 63688933, NULL),
          ('e90b1f23-d0af-448e-9484-8e84bd2a22ed', 'b0522fac-c559-4a95-91bd-a64b8446a9ee', 63688934, NULL),
          ('f10b1f23-d0af-448e-9484-8e84bd2a22ed', 'c0522fac-c559-4a95-91bd-a64b8446a9ee', 63688935, NULL),
          ('f20b1f23-d0af-448e-9484-8e84bd2a22ed', 'b0522fac-c559-4a95-91bd-a64b8446a9ee', 63688936, '{"bbj_rake_enabled":false}'::jsonb),
          ('f30b1f23-d0af-448e-9484-8e84bd2a22ed', 'b0522fac-c559-4a95-91bd-a64b8446a9ee', 63688937, '{"bbj_rake_enabled":true}'::jsonb);
        INSERT INTO public.rake_records (hand_id, table_id, rake_amount, bbj_contribution, pot_size, num_players) VALUES
          ('f10b1f23-d0af-448e-9484-8e84bd2a22ed', 'c0522fac-c559-4a95-91bd-a64b8446a9ee', 0.25, 0, 15, 4),
          ('f20b1f23-d0af-448e-9484-8e84bd2a22ed', 'b0522fac-c559-4a95-91bd-a64b8446a9ee', 0.25, 0, 15, 4),
          ('f30b1f23-d0af-448e-9484-8e84bd2a22ed', 'b0522fac-c559-4a95-91bd-a64b8446a9ee', 0.25, 0, 15, 4);
      `);

      // =====================================================================
      // PHASE 1: FAIL-BEFORE REPRODUCTION ON PRE-FIX PRODUCTION FUNCTIONS
      // =====================================================================

      // Fail-before 1: Cert RH (non-Midway fixture club!) leaks onto Midway drift board
      // with NULL club_id/table_id/hand_id because fn_ca_reconcile_log_to_incident
      // never extracted dimensions for rake_law.
      execSql(`
        INSERT INTO public.ledger_reconcile_log (entity_type, entity_id, ledger_balance, stored_balance, drift, severity, metadata)
        VALUES ('rake_law', 'a0522fac-c559-4a95-91bd-a64b8446a9ee', 0.00, 0.06, 0.06, 'critical',
                '{"kind":"bbj_over_spec","hand_id":"d90b1f23-d0af-448e-9484-8e84bd2a22ed"}'::jsonb);
      `);
      expect(
        JSON.parse(
          queryOne(`
            SELECT json_build_object(
              'count', count(*),
              'club_id', max(club_id::text),
              'table_id', max(table_id::text),
              'hand_id', max(hand_id::text)
            )::text FROM public.ca_drift_incidents
          `)
        )
      ).toEqual({ count: 1, club_id: null, table_id: null, hand_id: null });

      // Fail-before 2: fn_rake_bbj_invariants I4 flags retired club (f10b...) and
      // snapshot-off hand (f20b...) alongside the one real violation (f30b...) -> 3 violations!
      expect(
        queryOne(
          "SELECT violations FROM public.fn_rake_bbj_invariants(2) WHERE check_name = 'I4_eligible_flop_no_drop'"
        )
      ).toBe('3');

      // Fail-before 3 & 4: Replaying the exact Dec 28/29 3-mirror burst creates THREE
      // separate critical reliability_incidents and prints raw code names three times!
      const leakedDriftId = queryOne('SELECT id::text FROM public.ca_drift_incidents LIMIT 1');
      execSql(`
        SELECT smarter_private.reliability_ingest_alert(
          465231, 'drift-incidents-backfill', '${leakedDriftId}',
          'ledger_reconcile_log:bbj_over_spec', 'firing', 'critical',
          jsonb_build_object('original_incident', jsonb_build_object('id', '${leakedDriftId}', 'source', 'ledger_reconcile_log:bbj_over_spec', 'metadata', jsonb_build_object('kind', 'bbj_over_spec', 'hand_id', 'd90b1f23-d0af-448e-9484-8e84bd2a22ed'))),
          '2026-12-29 00:40:00+00'::timestamptz, '2026-12-29 00:40:00+00'::timestamptz, 1, 'new', 'INSERT'
        );
        SELECT smarter_private.reliability_ingest_alert(
          465232, 'financial-alerts-backfill', '55b3a943-9f13-4e7a-a936-6d27fe9eabb8',
          'drift_incident:ledger_reconcile_log:bbj_over_spec', 'firing', 'critical',
          jsonb_build_object('original_event', jsonb_build_object('id', '55b3a943-9f13-4e7a-a936-6d27fe9eabb8', 'message', 'reporting_mismatch drift 0.06 chips', 'context', jsonb_build_object('incident_id', '${leakedDriftId}', 'kind', 'bbj_over_spec', 'hand_id', 'd90b1f23-d0af-448e-9484-8e84bd2a22ed'))),
          '2026-12-29 00:40:00.1+00'::timestamptz, '2026-12-29 00:40:00.1+00'::timestamptz, 1, 'informational', 'INSERT'
        );
        SELECT smarter_private.reliability_ingest_alert(
          465233, 'owner-operational-notifications', 'c06d432b-a2d2-4c91-ba22-d35380488f5b',
          'financial_incident:0.06 chip drift: reporting_mismatch', 'firing', 'critical',
          jsonb_build_object('original_notification', jsonb_build_object('id', 'c06d432b-a2d2-4c91-ba22-d35380488f5b', 'title', '0.06 chip drift: reporting_mismatch', 'data', jsonb_build_object('incident_id', '${leakedDriftId}', 'classification', 'reporting_mismatch', 'discrepancy', 0.06))),
          '2026-12-29 00:40:00.2+00'::timestamptz, '2026-12-29 00:40:00.2+00'::timestamptz, 1, 'new', 'INSERT'
        );
        UPDATE smarter_private.reliability_incidents SET status = 'recovered';
        SELECT smarter_private.reliability_owner_money_summary('2026-12-29 14:00:00+00'::timestamptz);
      `);

      expect(queryOne('SELECT count(*) FROM smarter_private.reliability_incidents')).toBe('3');
      const beforeSummary = queryOne(
        "SELECT body FROM smarter_private.reliability_owner_money_summaries WHERE summary_date = DATE '2026-12-29'"
      );
      expect(beforeSummary).toBe(
        [
          'MONEY INTEGRITY DAILY SUMMARY, Dec 29, 2026 (Chicago)',
          '3 new critical money-integrity incidents since the last summary:',
          '- ledger_reconcile_log:bbj_over_spec. First seen Dec 28 6:40 PM. It has cleared.',
          '- ledger_reconcile_log:bbj_over_spec. First seen Dec 28 6:40 PM. It has cleared.',
          '- 0.06 chip drift: reporting_mismatch. First seen Dec 28 6:40 PM. It has cleared.',
        ].join('\n')
      );

      // =====================================================================
      // PHASE 2: INSTALL AUTHORITATIVE MIGRATION ON EMPTY SCHEMA-ONLY DB FIRST
      //          (reproducing CI's pg_dump --schema-only rehearsal container
      //          where reliability_alert_classes / reliability_legal_transitions
      //          / reliability_settings have 0 rows), THEN RE-SEED FOR PHASE 3
      // =====================================================================
      execSql(`
        CREATE TABLE saved_alert_classes AS SELECT * FROM smarter_private.reliability_alert_classes;
        CREATE TABLE saved_legal_transitions AS SELECT * FROM smarter_private.reliability_legal_transitions;
        CREATE TABLE saved_settings AS SELECT * FROM smarter_private.reliability_settings;
        TRUNCATE public.ledger_reconcile_log, public.ca_drift_incidents, public.financial_alerts,
                 public.operational_alert_events, public.push_outbox,
                 smarter_private.reliability_alert_classes, smarter_private.reliability_legal_transitions,
                 smarter_private.reliability_settings,
                 smarter_private.reliability_alert_members, smarter_private.reliability_incidents,
                 smarter_private.reliability_observations, smarter_private.reliability_incident_events,
                 smarter_private.reliability_notifications, smarter_private.reliability_notification_incidents,
                 smarter_private.reliability_owner_money_summaries;
      `);

      execSql(readFileSync(MIGRATION_PATH, 'utf8'));
      expect(queryOne(`SELECT ${LIVE_PROOF}`)).toBe('t');
      expect(queryOne('SELECT count(*) FROM smarter_private.reliability_alert_classes')).toBe('0');

      execSql(`
        INSERT INTO smarter_private.reliability_alert_classes SELECT * FROM saved_alert_classes;
        INSERT INTO smarter_private.reliability_legal_transitions SELECT * FROM saved_legal_transitions;
        INSERT INTO smarter_private.reliability_settings SELECT * FROM saved_settings;
        DROP TABLE saved_alert_classes, saved_legal_transitions, saved_settings;
      `);

      // Confirm browser roles cannot execute private or service-only functions.
      for (const role of ['anon', 'authenticated']) {
        expect(
          queryOne(
            `SELECT has_function_privilege('${role}', 'smarter_private.ca_owner_money_incident_line(uuid)', 'EXECUTE')`
          )
        ).toBe('f');
        expect(
          queryOne(
            `SELECT has_function_privilege('${role}', 'public.fn_ca_escalate_reconcile_criticals(interval)', 'EXECUTE')`
          )
        ).toBe('f');
      }

      // =====================================================================
      // PHASE 3: PASS-AFTER VERIFICATION OF EVERY SINGLE ROOT CAUSE & SIBLING
      // =====================================================================

      // Pass-after 1A: Non-Midway certification club Cert RH 04306263 is now
      // rejected by fn_ca_is_midway_scope on BOTH trigger and escalator!
      execSql(`
        INSERT INTO public.ledger_reconcile_log (entity_type, entity_id, ledger_balance, stored_balance, drift, severity, metadata)
        VALUES ('rake_law', 'a0522fac-c559-4a95-91bd-a64b8446a9ee', 0.00, 0.06, 0.06, 'critical',
                '{"kind":"bbj_over_spec","hand_id":"d90b1f23-d0af-448e-9484-8e84bd2a22ed"}'::jsonb);
      `);
      expect(queryOne('SELECT count(*) FROM public.ca_drift_incidents')).toBe('0');
      expect(
        queryOne("SELECT filed FROM public.fn_ca_escalate_reconcile_criticals('36 hours')")
      ).toBe('0');

      // Pass-after 1B: Real Midway Union table rake_law finding files with FULL
      // club_id, union_id, table_id, hand_id, classification='reporting_mismatch',
      // and layer='reporting' from both trigger and escalator!
      execSql(`
        TRUNCATE public.ledger_reconcile_log;
        INSERT INTO public.ledger_reconcile_log (entity_type, entity_id, ledger_balance, stored_balance, drift, severity, metadata)
        VALUES ('rake_law', 'b0522fac-c559-4a95-91bd-a64b8446a9ee', 0.00, 0.06, 0.06, 'critical',
                '{"kind":"bbj_over_spec","hand_id":"e90b1f23-d0af-448e-9484-8e84bd2a22ed"}'::jsonb);
      `);
      const midwayDrift = JSON.parse(
        queryOne(`
          SELECT json_build_object(
            'id', id,
            'club_id', club_id,
            'union_id', union_id,
            'table_id', table_id,
            'hand_id', hand_id,
            'classification', classification,
            'layer', layer
          )::text FROM public.ca_drift_incidents
        `)
      );
      expect(midwayDrift).toMatchObject({
        club_id: 'c1000000-0000-4000-8000-000000000001',
        union_id: 'fade0000-0000-0000-0000-000000000001',
        table_id: 'b0522fac-c559-4a95-91bd-a64b8446a9ee',
        hand_id: 'e90b1f23-d0af-448e-9484-8e84bd2a22ed',
        classification: 'reporting_mismatch',
        layer: 'reporting',
      });

      // Pass-after 2: fn_rake_bbj_invariants I4 ignores retired club bbj=0 and
      // hand-time cash_rake_policy bbj_rake_enabled=false, catching ONLY the 1
      // real active-club violation (f30b1f23...).
      expect(
        JSON.parse(
          queryOne(
            "SELECT json_build_object('violations', violations, 'detail', detail)::text FROM public.fn_rake_bbj_invariants(2) WHERE check_name = 'I4_eligible_flop_no_drop'"
          )
        )
      ).toEqual({
        violations: 1,
        detail: [
          {
            hand: 'f30b1f23-d0af-448e-9484-8e84bd2a22ed',
            n: 4,
            board: 5,
            expected: 0.06,
          },
        ],
      });

      // Pass-after 3 & 4: Replaying the 3-mirror burst on the Midway drift row
      // opens EXACTLY ONE reliability_incidents row (occurrence_count = 3,
      // resolvable = true preserved!), transitions to verifying on resolve, and
      // prints ONE crisp plain-English line with table, club, and hand number!
      execSql(`
        SELECT smarter_private.reliability_ingest_alert(
          500001, 'drift-incidents-backfill', '${midwayDrift.id}',
          'ledger_reconcile_log:bbj_over_spec', 'firing', 'critical',
          jsonb_build_object('original_incident', jsonb_build_object('id', '${midwayDrift.id}', 'source', 'ledger_reconcile_log:bbj_over_spec', 'metadata', jsonb_build_object('kind', 'bbj_over_spec', 'hand_id', 'e90b1f23-d0af-448e-9484-8e84bd2a22ed'))),
          '2026-12-29 00:40:00+00'::timestamptz, '2026-12-29 00:40:00+00'::timestamptz, 1, 'new', 'INSERT'
        );
        SELECT smarter_private.reliability_ingest_alert(
          500002, 'financial-alerts-backfill', '55b3a943-9f13-4e7a-a936-6d27fe9eabb8',
          'drift_incident:ledger_reconcile_log:bbj_over_spec', 'firing', 'critical',
          jsonb_build_object('original_event', jsonb_build_object('id', '55b3a943-9f13-4e7a-a936-6d27fe9eabb8', 'message', 'reporting_mismatch drift 0.06 chips', 'context', jsonb_build_object('incident_id', '${midwayDrift.id}', 'kind', 'bbj_over_spec', 'hand_id', 'e90b1f23-d0af-448e-9484-8e84bd2a22ed'))),
          '2026-12-29 00:40:00.1+00'::timestamptz, '2026-12-29 00:40:00.1+00'::timestamptz, 1, 'informational', 'INSERT'
        );
        SELECT smarter_private.reliability_ingest_alert(
          500003, 'owner-operational-notifications', 'c06d432b-a2d2-4c91-ba22-d35380488f5b',
          'financial_incident:0.06 chip drift: reporting_mismatch', 'firing', 'critical',
          jsonb_build_object('original_notification', jsonb_build_object('id', 'c06d432b-a2d2-4c91-ba22-d35380488f5b', 'title', '0.06 chip drift: reporting_mismatch', 'data', jsonb_build_object('incident_id', '${midwayDrift.id}', 'classification', 'reporting_mismatch', 'discrepancy', 0.06))),
          '2026-12-29 00:40:00.2+00'::timestamptz, '2026-12-29 00:40:00.2+00'::timestamptz, 1, 'new', 'INSERT'
        );
      `);

      expect(
        JSON.parse(
          queryOne(`
            SELECT json_build_object(
              'incidents', (SELECT count(*) FROM smarter_private.reliability_incidents),
              'occurrences', (SELECT occurrence_count FROM smarter_private.reliability_incidents LIMIT 1),
              'resolvable', (SELECT resolvable FROM smarter_private.reliability_alert_members LIMIT 1),
              'queued_notifications', (SELECT count(*) FROM smarter_private.reliability_notifications WHERE state = 'queued')
            )::text
          `)
        )
      ).toEqual({
        incidents: 1,
        occurrences: 3,
        resolvable: true,
        queued_notifications: 1,
      });

      // Resolve via drift-incidents-updates and confirm it transitions to verifying -> recovered.
      execSql(`
        SELECT smarter_private.reliability_ingest_alert(
          500004, 'drift-incidents-updates', '${midwayDrift.id}:resolved1',
          'ledger_reconcile_log:bbj_over_spec', 'resolved', 'critical',
          jsonb_build_object('original_incident', jsonb_build_object('id', '${midwayDrift.id}', 'source', 'ledger_reconcile_log:bbj_over_spec')),
          '2026-12-29 01:35:00+00'::timestamptz, '2026-12-29 01:35:00+00'::timestamptz, 1, 'informational', 'INSERT'
        );
      `);
      expect(queryOne('SELECT status FROM smarter_private.reliability_incidents LIMIT 1')).toBe(
        'verifying'
      );

      execSql(`
        UPDATE smarter_private.reliability_incidents SET status = 'recovered';
        SELECT smarter_private.reliability_owner_money_summary('2026-12-29 14:00:00+00'::timestamptz);
      `);

      const afterSummary = queryOne(
        "SELECT body FROM smarter_private.reliability_owner_money_summaries WHERE summary_date = DATE '2026-12-29'"
      );
      expect(afterSummary).toBe(
        [
          'MONEY INTEGRITY DAILY SUMMARY, Dec 29, 2026 (Chicago)',
          '1 new critical money-integrity incident since the last summary:',
          '- Rake audit flagged a 0.06-chip BBJ drop above spec (recorded 0.06, spec 0.00) (table NLH 0.05/0.10 Midway, Club JAQK, hand 63688934). First seen Dec 28 6:40 PM. It has cleared.',
        ].join('\n')
      );

      // Pass-after 3B: Also verify financial_alerts -> ca_drift_incidents ->
      // owner-operational-notifications (the Nov 30 7afab1ba/6a530715 topology!)
      // collapses all 3 onto ONE incident!
      execSql(`
        INSERT INTO public.financial_alerts (id, source, severity, message, context, created_at)
        VALUES ('eb64846d-0000-4000-8000-000000000001', 'ServerTableEngine.authoritative_hand_semantic_refusal', 'critical',
                'Table b0522fac-c559-4a95-91bd-a64b8446a9ee hand #63688934 was refused', '{"table_id":"b0522fac-c559-4a95-91bd-a64b8446a9ee","hand_number":63688934}'::jsonb,
                '2026-12-29 02:00:00+00'::timestamptz);
        INSERT INTO public.ca_drift_incidents (id, source, classification, severity, table_id, club_id, metadata, created_at)
        VALUES ('0bd7f9a6-0000-4000-8000-000000000001', 'financial_alerts:ServerTableEngine.authoritative_hand_semantic_refusal', 'unknown', 'critical',
                'b0522fac-c559-4a95-91bd-a64b8446a9ee', 'c1000000-0000-4000-8000-000000000001',
                '{"alert_id":"eb64846d-0000-4000-8000-000000000001","table_id":"b0522fac-c559-4a95-91bd-a64b8446a9ee"}'::jsonb,
                '2026-12-29 02:00:00+00'::timestamptz);
        SELECT smarter_private.reliability_ingest_alert(
          600001, 'financial-alerts-backfill', 'eb64846d-0000-4000-8000-000000000001',
          'ServerTableEngine.authoritative_hand_semantic_refusal', 'firing', 'critical',
          '{"original_event":{"id":"eb64846d-0000-4000-8000-000000000001","context":{"table_id":"b0522fac-c559-4a95-91bd-a64b8446a9ee"}}}'::jsonb,
          '2026-12-29 02:00:00+00'::timestamptz, '2026-12-29 02:00:00+00'::timestamptz, 1, 'new', 'INSERT'
        );
        SELECT smarter_private.reliability_ingest_alert(
          600002, 'drift-incidents-backfill', '0bd7f9a6-0000-4000-8000-000000000001',
          'financial_alerts:ServerTableEngine.authoritative_hand_semantic_refusal', 'firing', 'critical',
          '{"original_incident":{"id":"0bd7f9a6-0000-4000-8000-000000000001","metadata":{"alert_id":"eb64846d-0000-4000-8000-000000000001","table_id":"b0522fac-c559-4a95-91bd-a64b8446a9ee"}}}'::jsonb,
          '2026-12-29 02:00:00.1+00'::timestamptz, '2026-12-29 02:00:00.1+00'::timestamptz, 1, 'informational', 'INSERT'
        );
        SELECT smarter_private.reliability_ingest_alert(
          600003, 'owner-operational-notifications', 'c16d432b-0000-4000-8000-000000000001',
          'financial_incident:0.09 chip drift: unknown', 'firing', 'critical',
          '{"original_notification":{"data":{"incident_id":"0bd7f9a6-0000-4000-8000-000000000001"}}}'::jsonb,
          '2026-12-29 02:00:00.2+00'::timestamptz, '2026-12-29 02:00:00.2+00'::timestamptz, 1, 'new', 'INSERT'
        );
      `);
      expect(queryOne('SELECT count(*) FROM smarter_private.reliability_incidents')).toBe('2');

      // Pass-after 4B: Sibling non-financial_alerts detectors (WeeklyPayout*,
      // MondayCloseCheckMismatch, fn_ca_ledger_replay, ledger_invariant.refused,
      // standalone chip drift, and 15-decimal Prometheus float rates) render clean
      // plain English with zero raw code names!
      const siblingLines = JSON.parse(
        queryOne(`
          INSERT INTO public.operational_alert_events (id, source, event_key, alertname, status, severity, payload) VALUES
            (700001, 'weekly-payout', 'wp-1', 'MondayCloseCheckMismatch', 'firing', 'critical',
             '{"summary":"Monday close check: Rakeback Payouts for Midway Union, week of Dec 21 To Dec 27, do not add up (3 finding(s)).","union_id":"fade0000-0000-0000-0000-000000000001"}'::jsonb),
            (700002, 'weekly-payout', 'wp-2', 'WeeklyPayoutNotReadyHalfHourBefore', 'firing', 'critical',
             '{"scopes":[{"scope":{"id":"fade0000-0000-0000-0000-000000000001","kind":"union"}}]}'::jsonb);
          INSERT INTO smarter_private.reliability_incidents (id, fingerprint, incident_class, title, severity, status, source, alertname, group_key, opened_at, latest_evidence) VALUES
            ('71000000-0000-4000-8000-000000000001', 'fp-wp1', 'money_integrity', 'MondayCloseCheckMismatch (money integrity)', 'critical', 'recovered', 'weekly-payout', 'MondayCloseCheckMismatch', 'money_integrity|MondayCloseCheckMismatch', '2026-12-28 11:00:00+00', '{"inbox_event_id":700001}'::jsonb),
            ('71000000-0000-4000-8000-000000000002', 'fp-wp2', 'money_integrity', 'WeeklyPayoutNotReadyHalfHourBefore (money integrity)', 'critical', 'recovered', 'weekly-payout', 'WeeklyPayoutNotReadyHalfHourBefore', 'money_integrity|WeeklyPayoutNotReadyHalfHourBefore', '2026-11-23 09:30:00+00', '{"inbox_event_id":700002}'::jsonb),
            ('71000000-0000-4000-8000-000000000003', 'fp-lr', 'money_integrity', 'fn_ca_ledger_replay (money integrity)', 'critical', 'recovered', 'drift-incidents', 'fn_ca_ledger_replay', 'money_integrity|fn_ca_ledger_replay', '2026-11-15 06:40:00+00', '{"labels":{"discrepancy":"180.00","column":"agents.promo_wallet_balance"}}'::jsonb),
            ('71000000-0000-4000-8000-000000000004', 'fp-li', 'money_integrity', 'ledger_invariant.refused (money integrity)', 'critical', 'recovered', 'drift-incidents', 'ledger_invariant.refused', 'money_integrity|ledger_invariant.refused', '2026-11-12 18:40:00+00', '{"labels":{"store":"ticket_escrow"}}'::jsonb),
            ('71000000-0000-4000-8000-000000000005', 'fp-fl', 'money_integrity', 'TournamentBountyRecoveryLaneFailing (money integrity)', 'critical', 'recovered', 'alertmanager', 'TournamentBountyRecoveryLaneFailing', 'money_integrity|TournamentBountyRecoveryLaneFailing', '2026-12-17 03:35:00+00', '{"summary":"Tournament bounty recovery failed 8.205128205128204 times in ten minutes."}'::jsonb),
            ('71000000-0000-4000-8000-000000000006', 'fp-cd', 'money_integrity', '0.06 chip drift: reporting_mismatch (money integrity)', 'critical', 'recovered', 'owner-operational-notifications', 'financial_incident:0.06 chip drift: reporting_mismatch', 'money_integrity|0.06 chip drift: reporting_mismatch', '2026-12-29 00:40:00+00', '{}'::jsonb),
            ('71000000-0000-4000-8000-000000000007', 'fp-bnr', 'money_integrity', 'ledger_reconcile_log:board_not_recorded (money integrity)', 'critical', 'recovered', 'drift-incidents', 'ledger_reconcile_log:board_not_recorded', 'money_integrity|board_not_recorded', '2026-12-29 00:40:00+00', '{}'::jsonb);
          SELECT json_build_array(
            smarter_private.ca_owner_money_incident_line('71000000-0000-4000-8000-000000000001'),
            smarter_private.ca_owner_money_incident_line('71000000-0000-4000-8000-000000000002'),
            smarter_private.ca_owner_money_incident_line('71000000-0000-4000-8000-000000000003'),
            smarter_private.ca_owner_money_incident_line('71000000-0000-4000-8000-000000000004'),
            smarter_private.ca_owner_money_incident_line('71000000-0000-4000-8000-000000000005'),
            smarter_private.ca_owner_money_incident_line('71000000-0000-4000-8000-000000000006'),
            smarter_private.ca_owner_money_incident_line('71000000-0000-4000-8000-000000000007')
          )::text;
        `)
      ) as string[];

      expect(siblingLines[0]).toContain(
        'Monday close check: Rakeback Payouts for Midway Union, week of Dec 21 To Dec 27, do not add up'
      );
      expect(siblingLines[1]).toContain(
        'Weekly rakeback payouts were not certified 30 minutes before close (Midway Union).'
      );
      expect(siblingLines[2]).toContain(
        'Ledger replay found 180.00 chips of unexplained balance movement on agents.promo wallet balance.'
      );
      expect(siblingLines[3]).toContain(
        'The chip ledger guard refused an unbalanced ticket escrow write (no chips persisted).'
      );
      expect(siblingLines[4]).toContain(
        'Tournament bounty recovery failed 8.20 times in ten minutes.'
      );
      expect(siblingLines[4]).not.toContain('8.205128');
      expect(siblingLines[5]).toContain(
        'An audit flagged a 0.06-chip reporting mismatch against the spec.'
      );
      expect(siblingLines[6]).toContain(
        'Rake audit could not verify rake because the board cards were not recorded.'
      );
      for (const ln of siblingLines) {
        expect(ln).not.toMatch(/ledger_reconcile_log:|chip drift: [a-z_]+/);
      }

      // Pass-after 4C: Pre-existing public.messenger_send_requests row for the day's
      // request_id is adopted cleanly without calling fn_send_message_once or failing 23505.
      execSql(`
        CREATE TABLE public.messenger_send_requests (
          sender_id uuid NOT NULL,
          request_id uuid NOT NULL,
          conversation_id uuid,
          payload_hash text,
          message_id uuid,
          created_at timestamptz DEFAULT now(),
          PRIMARY KEY (sender_id, request_id)
        );
        INSERT INTO public.messenger_send_requests (sender_id, request_id, payload_hash, message_id)
        SELECT s.system_sender_id,
               md5('reliability-money-summary:2026-12-30')::uuid,
               'prior-hand-sent-payload-hash',
               '99999999-0000-4000-8000-000000000030'::uuid
          FROM smarter_private.reliability_settings s WHERE s.id;
        INSERT INTO smarter_private.reliability_notifications (id, incident_id, kind, state)
        VALUES (800001, '71000000-0000-4000-8000-000000000001', 'escalation', 'queued');
        INSERT INTO smarter_private.reliability_notification_incidents (notification_id, incident_id)
        VALUES (800001, '71000000-0000-4000-8000-000000000001');
      `);
      const preSentSummary = JSON.parse(
        queryOne(
          `SELECT smarter_private.reliability_owner_money_summary('2026-12-30 14:00:00+00'::timestamptz)::text`
        )
      );
      expect(preSentSummary.sent).toBe(1);
      expect(preSentSummary.message_id).toBe('99999999-0000-4000-8000-000000000030');

      // The Dec 30 digest ran between two bounded quiet-window batches.
      execSql(
        readFileSync(
          resolve(ROOT, 'tests/fixtures/money-summary-dec29/grouped-recovery.sql'),
          'utf8'
        )
      );
      const line = (n: number) =>
        queryOne(`select smarter_private.ca_owner_money_incident_line(md5('recovery${n}')::uuid)`);
      expect(line(3)).toContain('promo_job:unlock_recount (player Player 6)');
      expect(line(2)).toContain('Still open');
      const digest = `select smarter_private.reliability_owner_money_summary('2026-12-31 19:11:03Z')`;
      expect(JSON.parse(queryOne('begin; ' + digest + '; rollback;')).incidents).toBe(2);

      const scopedSql = readFileSync(
        resolve(
          ROOT,
          'supabase/migrations/20261230191606_money_summary_names_the_affected_scope_and_latest_resolution.sql'
        ),
        'utf8'
      );
      execSql(scopedSql);
      const proof = scopedSql
        .split('\n')
        .find((line) => line.startsWith('-- @live-proof: '))!
        .slice('-- @live-proof: '.length);
      expect(queryOne('select ' + proof)).toBe('t');
      expect(JSON.parse(queryOne(digest)).incidents).toBe(3);
      const body = queryOne(
        `select body from smarter_private.reliability_owner_money_summaries where summary_date='2026-12-31'`
      );
      expect(body).toContain('As of 1:11 PM Chicago time.');
      expect(body).toContain('peak p95 18.71 s) (table PLO4 Lightning)');
      expect(body).toContain('peak p95 19.80 s) (table NLH Lightning)');
      expect(body).toContain('for 6 players (21.00 chips total)');
      expect(body).toContain('Player 1, Player 2, Player 3, Player 4, Player 5, Player 6');
      expect(body).not.toMatch(/Player 7|Still open|promo_job|\.\.\./);
      expect(line(1)).toContain('It has cleared.');
      expect(line(2)).toContain('Source cleared. Verification pending.');
      expect(line(3)).toContain('Source cleared. Verification pending.');
      expect(JSON.parse(queryOne(digest)).sent).toBe(0);
      execSql(
        `update smarter_private.reliability_alert_members set status='firing' where fingerprint='recovery3'`
      );
      expect(line(3)).not.toContain('cleared');
      execSql(
        `update smarter_private.reliability_incidents set status='escalated' where fingerprint='recovery2'`
      );
      expect(line(2)).toContain('Still open');
      execSql(
        `insert into smarter_private.reliability_incident_claims values(md5('recovery2')::uuid,now()+interval '1 hour')`
      );
      expect(line(2)).toContain('An agent is working on it.');

      // Real hand -> posting -> player and jackpot receipts. Opposite errors
      // cancel at table level. Neither may disappear from the per-hand audit.
      execSql(`
        TRUNCATE hand_history, rake_records, rake_attributions, bbj_contributions;
        ALTER TABLE rake_attributions ADD COLUMN rake_amount numeric;
        ALTER TABLE rake_records ADD COLUMN club_id uuid DEFAULT 'c1000000-0000-4000-8000-000000000001';
        CREATE TABLE accounting_cash_bank_receipts(rake_record_id uuid primary key,club_id uuid,amount numeric);
        INSERT INTO hand_history(id,table_id,hand_number,game_variant,bbj_amount)
          SELECT md5(n::text)::uuid,'b0522fac-c559-4a95-91bd-a64b8446a9ee',n,
                 (array['nlh','plo4','plo5','plo6'])[1+n%4],0.05
          FROM generate_series(1,12) n;
        INSERT INTO rake_records(hand_id,table_id,rake_amount,bbj_contribution,player_contributions)
          SELECT id,table_id,case hand_number when 4 then .24 when 5 then .26 else .25 end,
                 case when hand_number=6 then 0 else .05 end,
                 case when hand_number<>8 then '{}'::jsonb end
          FROM hand_history WHERE hand_number<=10;
        INSERT INTO accounting_cash_bank_receipts SELECT id,club_id,rake_amount FROM rake_records;
        INSERT INTO bbj_contributions(hand_id,amount)
          SELECT id,case hand_number when 1 then .04 when 2 then .06 else .05 end
          FROM hand_history WHERE hand_number NOT IN (6,9,11,12);
        INSERT INTO bbj_contributions(hand_id,amount) VALUES(md5('3')::uuid,.05);
        INSERT INTO rake_attributions(hand_id,weighted_rake_credit,rake_amount)
          SELECT hand_id,rake_amount,rake_amount FROM rake_records WHERE hand_id NOT IN (md5('7')::uuid,md5('8')::uuid);
        INSERT INTO rake_attributions VALUES (md5('7')::uuid,.10,.11),(md5('7')::uuid,.15,.14);
        INSERT INTO hand_bank_obligation_pending(hand_id,kind) VALUES(md5('9')::uuid,'bbj_contribution');
        INSERT INTO cash_rake_pending(hand_id) VALUES(md5('11')::uuid);
        UPDATE rake_records SET metadata='{"hand_number":12}' WHERE hand_id=md5('10')::uuid;
      `);
      const audit = () =>
        JSON.parse(
          queryOne(`
        SELECT json_object_agg(left(check_name,2),violations) FROM fn_rake_bbj_invariants(2)
        WHERE left(check_name,2) in ('I5','I6','I7');`)
        );
      expect(audit()).toEqual({ I5: 0, I6: 0, I7: 0 });
      execSql(
        readFileSync(
          resolve(
            ROOT,
            'supabase/migrations/20261230074330_cash_fee_audit_compares_each_hand_to_its_exact_bank_receipts.sql'
          ),
          'utf8'
        )
      );
      expect(audit()).toEqual({ I5: 4, I6: 2, I7: 3 });
      execSql(`
        DELETE FROM accounting_cash_bank_receipts WHERE rake_record_id IN
          (SELECT id FROM rake_records WHERE hand_id=md5('1')::uuid);
        UPDATE accounting_cash_bank_receipts SET amount=amount+.01 WHERE rake_record_id IN
          (SELECT id FROM rake_records WHERE hand_id=md5('2')::uuid);
        INSERT INTO rake_records(table_id,metadata,rake_amount) SELECT table_id,'{"hand_number":12}',0.25
          FROM hand_history WHERE hand_number=12;
      `);
      // A legacy row without the expected jackpot amount cannot clear the hand.
      expect(audit().I7).toBe(5);
      execSql('UPDATE rake_records SET bbj_contribution=.05 WHERE hand_id IS NULL;');
      expect(audit().I7).toBe(5);
      execSql(
        'INSERT INTO accounting_cash_bank_receipts SELECT id,club_id,rake_amount FROM rake_records WHERE hand_id IS NULL;'
      );
      expect(audit().I7).toBe(4);
      execSql(
        'INSERT INTO rake_records(table_id,metadata,bbj_contribution) SELECT table_id,metadata,.05 FROM rake_records WHERE hand_id IS NULL;'
      );
      expect(audit().I7).toBe(5);
      execSql(`
        UPDATE clubs SET asset='diamonds' WHERE id='c1000000-0000-4000-8000-000000000001';
        TRUNCATE rake_records, rake_attributions, bbj_contributions, cash_rake_pending;
        UPDATE hand_history SET bbj_amount=0;
        INSERT INTO ca_diamond_rake_accrual SELECT table_id,hand_number,'rake',rake_amount FROM hand_history;
      `);
      expect(audit()).toEqual({ I5: 0, I6: 0, I7: 0 });
      execSql('UPDATE ca_diamond_rake_accrual SET amount=.24 WHERE hand_number=1;');
      expect(audit().I7).toBe(1);
    } finally {
      if (started) {
        try {
          run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
        } catch {
          // ignore
        }
      }
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 90_000);
});
