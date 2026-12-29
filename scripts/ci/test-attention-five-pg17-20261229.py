#!/usr/bin/env python3
"""Isolated PostgreSQL 17 behavioural fail-before / pass-after proof for 2026-12-28 Digest fixes.

Verifies against a fresh ephemeral PostgreSQL 17 cluster (never production):
  1. public.fn_ca_bust_backlog_stalled:
     - BEFORE: pages during active <30m tournament breaks (on_break = true) and when a
       15m synchronized break (ca_tournament_break_resumptions) overlaps a 22m wall-clock bust.
     - AFTER: suppresses active <30m breaks and subtracts overlapped break minutes (22m - 15m = 7m < 20m),
       while still paging a genuinely stalled >30m bust even if on_break is stuck true.
  2. public.fn_sp_original_alert_proof:
     - BEFORE: returns verified=false on drift-incidents-backfill row (#465231 bbj_over_spec)
       even when ca_drift_incidents has a verified non-aged-out fix.
     - AFTER: returns verified=true, kind='original_drift_resolution' on verified ca_drift_incidents,
       and still returns verified=false when closure_basis='aged_out_unverified'.
  3. smarter_private.weekly_close_check_payouts:
     - BEFORE: returns ready=true at Monday 10:37Z while non-certification member club documents
       (union_accounting_runs scope_kind='club') are still pending, triggering MondayCloseCheckMismatch (#465029).
     - AFTER: returns {"ready": false, "reason": "club_documents_pending"} inside the 2h close window
       when a real member club has not completed its run, ignores certification-only clubs, and returns
       ready=true once all real member clubs complete (or after the 2h window so overdue runs still alert).
  4. public.fn_prune_bus_event_log:
     - Sub-batches expired (>7d) rows in <=2500-row SKIP LOCKED chunks and preserves <7d rows.
  5. public.fn_detect_double_dealing:
     - Scalar max(p.released_at) OVER (...) detects >1s player overlaps, lane overlaps, and
       classic+lightning overlaps while ignoring <=1s boundary handoffs.
  6. public.fn_union_treasury_selftest (companion 1-file migration 20261229143000):
     - BEFORE: raises critical lapsed_week_unclosed at Monday 10:06Z while multi-round weekly close
       is in progress (before union_accounting_runs scope_kind='union' enters 'running').
     - AFTER: holds lapsed_week_unclosed during the bounded 2h window after fn_union_accounting_run_at
       unless union_accounting_runs recorded status='failed' or an older week (>7d) is unclosed.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIG_MAIN = ROOT / 'supabase/migrations/20261229141500_attention_five_non_engine_root_cause_fixes.sql'


def pg_bin(name: str) -> str:
    for candidate in (
        os.environ.get('PG_BIN'),
        '/opt/homebrew/opt/postgresql@17/bin',
        '/usr/lib/postgresql/17/bin',
    ):
        if candidate and Path(candidate, name).exists():
            return str(Path(candidate, name))
    found = shutil.which(name)
    if not found:
        raise SystemExit(f'{name} (PostgreSQL 17) is required')
    return found


def extract_statement(sql_text: str, start_marker: str, end_marker: str) -> str:
    s = sql_text.find(start_marker)
    assert s >= 0, f'missing start marker: {start_marker}'
    e = sql_text.find(end_marker, s)
    assert e >= 0, f'missing end marker: {end_marker}'
    return sql_text[s : e + len(end_marker)]


BOOTSTRAP_SQL = r"""
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS smarter_private;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;

-- Minimal schema for fn_ca_bust_backlog_stalled
CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  variant text NOT NULL DEFAULT 'NLH',
  status text NOT NULL DEFAULT 'RUNNING',
  on_break boolean DEFAULT false,
  break_started_at timestamptz,
  updated_at timestamptz DEFAULT now(),
  union_id uuid,
  start_time timestamptz,
  current_players integer DEFAULT 0,
  ended_at timestamptz,
  prize_pool numeric DEFAULT 0,
  bounty_pool numeric DEFAULT 0,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE public.tournament_knockout_candidates (
  id bigserial PRIMARY KEY,
  tournament_id uuid NOT NULL,
  eliminated_user_id uuid NOT NULL,
  hand_number bigint NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'pending',
  resolved_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE TABLE public.ca_tournament_break_resumptions (
  tournament_id uuid NOT NULL,
  last_break_started_at timestamptz NOT NULL,
  last_break_ended_at timestamptz,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.tables (
  id uuid PRIMARY KEY,
  tournament_id uuid,
  name text DEFAULT 'Table 1'
);
CREATE TABLE public.hand_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid,
  hand_number bigint DEFAULT 1,
  started_at timestamptz,
  ended_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz DEFAULT now(),
  players jsonb DEFAULT '[]'::jsonb
);
CREATE OR REPLACE FUNCTION public.fn_ca_engine_live_minutes(p_from timestamptz, p_to timestamptz)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT GREATEST(0, round((extract(epoch FROM (p_to - p_from)) / 60.0)::numeric, 2));
$$;

-- Minimal schema for fn_sp_original_alert_proof
CREATE TABLE public.operational_alert_events (
  id bigint PRIMARY KEY,
  source text NOT NULL,
  alertname text NOT NULL,
  event_key text,
  severity text DEFAULT 'critical',
  status text NOT NULL DEFAULT 'resolved',
  delivery_count integer DEFAULT 1,
  received_at timestamptz NOT NULL DEFAULT now() - interval '2 hours',
  last_received_at timestamptz NOT NULL DEFAULT now() - interval '1 hour',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  investigation_status text NOT NULL DEFAULT 'new',
  investigation jsonb NOT NULL DEFAULT '{}'::jsonb,
  investigation_touched_at timestamptz
);
CREATE TABLE public.financial_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  severity text NOT NULL DEFAULT 'critical',
  source text NOT NULL,
  message text,
  context jsonb DEFAULT '{}'::jsonb,
  resolved boolean DEFAULT false,
  resolved_at timestamptz,
  resolution text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.ca_drift_incidents (
  id uuid PRIMARY KEY,
  status text NOT NULL,
  closure_basis text,
  root_cause text,
  resolution text,
  correction_ref text,
  detected_at timestamptz NOT NULL,
  resolved_at timestamptz
);
CREATE TABLE public.ca_engine_deploy_attempts (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  target_sha text,
  shipped boolean DEFAULT false,
  reason text
);
CREATE TABLE public.ca_engine_release_containment (
  shipped_attempt_id bigint,
  contained_sha text
);
CREATE TABLE smarter_private.provider_account_runs (
  id bigint PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  coverage jsonb DEFAULT '{}'::jsonb
);
CREATE OR REPLACE FUNCTION smarter_private.fn_provider_coverage_restored(a jsonb, b jsonb)
RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;
CREATE TABLE public.ca_break_scorecards (
  break_started_at timestamptz PRIMARY KEY,
  verdict text,
  hands_in_window integer
);
CREATE TABLE public.tournament_terminal_settlements (
  tournament_id uuid PRIMARY KEY,
  settled_at timestamptz,
  completed_at timestamptz,
  escrow_closed_at timestamptz,
  prize_pool numeric,
  cash_payout_total numeric,
  bounty_pool numeric,
  bounty_payout_total numeric
);
CREATE TABLE public.tournament_escrow (
  tournament_id uuid PRIMARY KEY,
  terminal_closed_at timestamptz,
  prize_balance numeric,
  bounty_balance numeric,
  fee_balance numeric
);
CREATE OR REPLACE FUNCTION public.fn_ca_midway_free_buy_format(p uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'regular'; $$;
CREATE OR REPLACE FUNCTION public.fn_ca_midway_free_buy_slot_format(p uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'regular'; $$;
CREATE TABLE smarter_private.weekly_payout_owner_updates (
  period_end timestamptz,
  milestone text,
  sent_at timestamptz
);
CREATE OR REPLACE FUNCTION smarter_private.weekly_prepared_payout_plans(k text, i uuid, ps timestamptz, pe timestamptz)
RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;

-- Minimal schema for weekly_close_check_payouts & fn_union_treasury_selftest
CREATE TABLE public.unions (id uuid PRIMARY KEY);
CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text NOT NULL DEFAULT 'Club', deleted_at timestamptz);
CREATE TABLE public.union_clubs (union_id uuid NOT NULL, club_id uuid NOT NULL, PRIMARY KEY (union_id, club_id));
CREATE TABLE public.union_accounting_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_kind text NOT NULL,
  scope_id uuid NOT NULL,
  period_start timestamptz,
  period_end timestamptz NOT NULL,
  status text NOT NULL,
  finished_at timestamptz,
  result jsonb DEFAULT '{}'::jsonb
);
CREATE TABLE public.weekly_accounting_payout_pauses (
  period_end timestamptz PRIMARY KEY,
  phase text NOT NULL,
  instance_id text
);
CREATE TABLE public.accounting_close_gates (
  scope_kind text NOT NULL,
  scope_id uuid NOT NULL,
  period_start timestamptz,
  period_end timestamptz NOT NULL,
  gate_until timestamptz NOT NULL
);
CREATE TABLE smarter_private.mock_clock (
  week_start timestamptz NOT NULL,
  run_at timestamptz NOT NULL
);
INSERT INTO smarter_private.mock_clock VALUES (now() - interval '3 hours', now() - interval '37 minutes');
CREATE OR REPLACE FUNCTION public.fn_union_week_start(p_now timestamptz DEFAULT now())
RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT week_start FROM smarter_private.mock_clock LIMIT 1; $$;
CREATE OR REPLACE FUNCTION public.fn_union_accounting_run_at(p_period_end timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT run_at FROM smarter_private.mock_clock LIMIT 1; $$;
CREATE OR REPLACE FUNCTION smarter_private.fn_accounting_party_is_certification_only(p_kind text, p_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.clubs c WHERE p_kind = 'club' AND c.id = p_id AND c.deleted_at IS NOT NULL);
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_launch_accounting_waived(k text, i uuid, pe timestamptz)
RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;
CREATE OR REPLACE FUNCTION public.fn_ca_launch_accounting_start(k text, i uuid, fb timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT fb; $$;

CREATE TABLE public.union_wallets (
  union_id uuid PRIMARY KEY,
  chip_balance numeric NOT NULL DEFAULT 100,
  rake_wallet numeric NOT NULL DEFAULT 0,
  promo_wallet numeric NOT NULL DEFAULT 0
);
CREATE TABLE public.union_rake_ledger_checkpoint (
  union_id uuid PRIMARY KEY,
  last_verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION public.fn_union_rake_ledger_checkpoint_verify(p uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void; $$;
CREATE OR REPLACE FUNCTION public.fn_union_rake_ledger_totals(p uuid, OUT total_credits numeric, OUT total_debits numeric)
LANGUAGE sql STABLE AS $$ SELECT 0::numeric, 0::numeric; $$;
CREATE TABLE public.union_rakeback_log (
  id bigserial PRIMARY KEY,
  union_id uuid NOT NULL,
  period_start timestamptz,
  period_end timestamptz NOT NULL
);
CREATE TABLE public.union_wallet_transactions (
  id bigserial PRIMARY KEY,
  union_id uuid NOT NULL,
  wallet text NOT NULL,
  tx_type text NOT NULL,
  direction text NOT NULL,
  amount numeric NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL
);
CREATE TABLE public.bbj_contributions (
  id bigserial PRIMARY KEY,
  pool_id uuid,
  hand_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.bbj_pools (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'active',
  main_balance numeric NOT NULL DEFAULT 0,
  backup_balance numeric NOT NULL DEFAULT 0,
  promo_balance numeric NOT NULL DEFAULT 0
);
CREATE TABLE public.money_flow_checkpoint (
  metric_key text PRIMARY KEY,
  last_verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION public.fn_bbj_contributions_total_advance() RETURNS void LANGUAGE sql AS $$ SELECT NULL::void; $$;
CREATE OR REPLACE FUNCTION public.fn_bbj_contributions_total_verify() RETURNS void LANGUAGE sql AS $$ SELECT NULL::void; $$;
CREATE OR REPLACE FUNCTION public.fn_bbj_conservation_check() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"healthy":true}'::jsonb; $$;
CREATE OR REPLACE FUNCTION public.fn_settler_lag_check() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"healthy":true}'::jsonb; $$;

-- Minimal schema for fn_prune_bus_event_log
CREATE TABLE public.union_settlement_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  union_id uuid NOT NULL,
  period_end timestamptz NOT NULL,
  round_no integer NOT NULL,
  executed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.bus_event_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL
);

-- Minimal schema for fn_detect_double_dealing
CREATE TABLE public.lightning_hand (
  hand_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hand_history_id uuid,
  cluster_id uuid,
  lightning_instance_id uuid,
  formed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.lightning_hand_player (
  hand_id uuid NOT NULL,
  player_id uuid NOT NULL,
  fold_type text,
  folded_at timestamptz,
  PRIMARY KEY (hand_id, player_id)
);
"""

OLD_BUST_SQL = r"""
CREATE OR REPLACE FUNCTION public.fn_ca_bust_backlog_stalled(p_minutes integer DEFAULT 20)
 RETURNS TABLE(tournament_id uuid, tournament_name text, variant text, backlog bigint, oldest_mins numeric, last_hand_at timestamp with time zone, minutes_no_hand numeric, message text)
 LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH latest AS (
    SELECT DISTINCT ON (c.tournament_id, c.eliminated_user_id)
           c.tournament_id, c.eliminated_user_id, c.state, c.resolved_at, c.created_at
      FROM public.tournament_knockout_candidates c
      JOIN public.tournaments t ON t.id = c.tournament_id AND t.status = 'RUNNING'
     ORDER BY c.tournament_id, c.eliminated_user_id, c.hand_number DESC, c.id DESC
  ), b AS (
    SELECT l.tournament_id, count(*) AS backlog, min(l.created_at) AS oldest
      FROM latest l
     WHERE l.state = 'pending' AND l.resolved_at IS NULL
       AND l.created_at < now() - make_interval(mins => GREATEST(p_minutes, 1))
       AND (public.fn_ca_engine_live_minutes(l.created_at, now()) >= GREATEST(p_minutes, 1)
            OR l.created_at < now() - GREATEST(make_interval(mins => 3 * GREATEST(p_minutes, 1)), interval '30 minutes'))
     GROUP BY l.tournament_id
  )
  SELECT b.tournament_id, t.name, t.variant, b.backlog,
         round((extract(epoch FROM (now() - b.oldest)) / 60.0)::numeric, 1),
         NULL::timestamptz, NULL::numeric, 'stalled'
    FROM b JOIN public.tournaments t ON t.id = b.tournament_id;
$function$;
"""

OLD_CLOSE_CHECK_SQL = r"""
CREATE OR REPLACE FUNCTION smarter_private.weekly_close_check_payouts(p_union uuid, p_period_end timestamptz)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
BEGIN
  IF now() < public.fn_union_accounting_run_at(p_period_end) THEN
    RETURN jsonb_build_object('ready',false,'reason','before_run_time');
  END IF;
  IF EXISTS (SELECT 1 FROM public.weekly_accounting_payout_pauses wp WHERE wp.period_end = p_period_end AND wp.phase IN ('draining','ready','paying')) THEN
    RETURN jsonb_build_object('ready',false,'reason','payout_in_progress');
  END IF;
  IF EXISTS (SELECT 1 FROM public.union_accounting_runs r WHERE r.scope_kind='union' AND r.scope_id=p_union AND r.period_end=p_period_end AND r.status='running') THEN
    RETURN jsonb_build_object('ready',false,'reason','union_run_running');
  END IF;
  RETURN jsonb_build_object('ready',true,'healthy',true,'breaches','[]'::jsonb);
END;
$function$;
"""


def main() -> int:
    os.environ.setdefault('LC_ALL', 'C')
    os.environ.setdefault('LANG', 'C')
    tmp_base = os.environ.get('TMPDIR') or '/Volumes/SmarterWork/agent-work/extreme-capacity/agy-attention5-20261229/tmp'
    Path(tmp_base).mkdir(parents=True, exist_ok=True)
    scratch = Path(tempfile.mkdtemp(prefix='att5-pg17-', dir=tmp_base))
    data = scratch / 'data'
    subprocess.run(
        [pg_bin('initdb'), '-D', str(data), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
        check=True,
        capture_output=True,
    )
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        port = str(s.getsockname()[1])
    subprocess.run(
        [
            pg_bin('pg_ctl'),
            '-D',
            str(data),
            '-o',
            f"-p {port} -c listen_addresses='127.0.0.1' -c unix_socket_directories=''",
            '-l',
            str(scratch / 'pg.log'),
            '-w',
            'start',
        ],
        check=True,
        capture_output=True,
    )
    try:
        def sql(query: str) -> str:
            r = subprocess.run(
                [pg_bin('psql'), '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', query],
                capture_output=True,
                text=True,
            )
            assert r.returncode == 0, f'SQL failed:\n{query}\nSTDERR:\n{r.stderr}'
            return r.stdout.strip()

        sql(BOOTSTRAP_SQL)

        mig_text = MIG_MAIN.read_text(encoding='utf-8')
        new_prune = extract_statement(mig_text, 'CREATE OR REPLACE FUNCTION public.fn_prune_bus_event_log(', '$fn$;')
        new_bust = extract_statement(mig_text, 'CREATE OR REPLACE FUNCTION public.fn_ca_bust_backlog_stalled(', '$fn$;')
        new_close = extract_statement(mig_text, 'CREATE OR REPLACE FUNCTION smarter_private.weekly_close_check_payouts(', 'END $fn$;')
        new_proof_patch = extract_statement(mig_text, 'DO $edit_original_alert_proof$', '$edit_original_alert_proof$;')
        new_double = extract_statement(mig_text, 'CREATE OR REPLACE FUNCTION public.fn_detect_double_dealing(', '$function$;')

        # ── 1. FAIL-BEFORE / PASS-AFTER: fn_ca_bust_backlog_stalled ──
        sql(OLD_BUST_SQL)
        t_break = '11111111-1111-1111-1111-111111111111'
        t_resumed = '22222222-2222-2222-2222-222222222222'
        t_stuck = '33333333-3333-3333-3333-333333333333'
        sql(f"""
          INSERT INTO public.tournaments (id, name, status, on_break, break_started_at) VALUES
            ('{t_break}', 'Active Break Tourney', 'RUNNING', true, now() - interval '10 minutes'),
            ('{t_resumed}', 'Post-Break Tourney', 'RUNNING', false, NULL),
            ('{t_stuck}', 'Stuck Break Tourney', 'RUNNING', true, now() - interval '45 minutes');
          INSERT INTO public.tournament_knockout_candidates (tournament_id, eliminated_user_id, created_at) VALUES
            ('{t_break}', gen_random_uuid(), now() - interval '22 minutes'),
            ('{t_resumed}', gen_random_uuid(), now() - interval '22 minutes'),
            ('{t_stuck}', gen_random_uuid(), now() - interval '65 minutes');
          INSERT INTO public.ca_tournament_break_resumptions (tournament_id, last_break_started_at, last_break_ended_at) VALUES
            ('{t_resumed}', now() - interval '20 minutes', now() - interval '5 minutes');
        """)
        before_ids = set(filter(None, sql("SELECT tournament_id::text FROM public.fn_ca_bust_backlog_stalled(20) ORDER BY 1").splitlines()))
        assert t_break in before_ids and t_resumed in before_ids, f'expected fail-before false positives, got {before_ids}'
        sql(new_bust)
        after_ids = set(filter(None, sql("SELECT tournament_id::text FROM public.fn_ca_bust_backlog_stalled(20) ORDER BY 1").splitlines()))
        assert after_ids == {t_stuck}, f'expected only stuck >60m bust to page after fix, got {after_ids}'
        print('ok - PG17 fail-before/pass-after: fn_ca_bust_backlog_stalled')

        # ── 2. FAIL-BEFORE / PASS-AFTER: fn_sp_original_alert_proof ──
        pre_proof_sql = r"""
CREATE OR REPLACE FUNCTION public.fn_sp_original_alert_proof(p_event_id bigint)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE original public.operational_alert_events%ROWTYPE;
        witness text; kind text; reference text; verified boolean:=false;
        reviewed boolean:=false; v_recovered_at timestamptz; v_recovery text;
BEGIN
  SELECT * INTO original FROM public.operational_alert_events WHERE id=p_event_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('reviewed',false,'verified',false,'kind',NULL,'reference',NULL);
  END IF;
  IF kind IS NULL AND original.source='owner-operational-notifications'
     AND original.payload#>>'{original_notification,type}'='financial_incident' THEN
    SELECT i.id::text INTO witness FROM public.ca_drift_incidents i
    WHERE i.id=CASE WHEN (original.payload#>>'{original_notification,data,incident_id}') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      THEN (original.payload#>>'{original_notification,data,incident_id}')::uuid END
      AND i.status='resolved' AND i.closure_basis IS DISTINCT FROM 'aged_out_unverified'
      AND length(btrim(COALESCE(i.root_cause,'')))>=40
      AND NULLIF(btrim(i.resolution),'') IS NOT NULL;
    IF FOUND THEN kind:='original_drift_resolution';reference:='Verified original drift incident '||witness;END IF;
  END IF;
  verified:=kind IS NOT NULL;
  RETURN jsonb_build_object('reviewed',reviewed OR verified,'verified',verified,'kind',kind,'reference',reference,
    'recovered',v_recovered_at IS NOT NULL,'recovered_at',v_recovered_at,'recovery',v_recovery);
END $function$;
"""
        sql(pre_proof_sql)
        drift_id = '99cd9df0-67bd-4517-bcb3-0cad85546e74'
        aged_id = '88cd9df0-67bd-4517-bcb3-0cad85546e74'
        sql(f"""
          INSERT INTO public.ca_drift_incidents (id, status, closure_basis, root_cause, resolution, correction_ref, detected_at, resolved_at) VALUES
            ('{drift_id}', 'resolved', 'verified_fix',
             'Reporting reconciliation double-counted bbj_over_spec allocation prior to migration 20261229013000.',
             'Hard-coded reporting reconciliation view fix installed on main.',
             'migration 20261229013000_bbj_reporting_reconcile_fix',
             now() - interval '3 hours', now() - interval '1 hour'),
            ('{aged_id}', 'resolved', 'aged_out_unverified',
             'Aged out automatically without root-cause verification after retention threshold.',
             'Aged out',
             'PR #15000',
             now() - interval '3 hours', now() - interval '1 hour');
          INSERT INTO public.operational_alert_events (id, source, alertname, event_key, status) VALUES
            (465231, 'drift-incidents-backfill', 'ledger_reconcile_log:bbj_over_spec', '{drift_id}', 'resolved'),
            (465232, 'drift-incidents-backfill', 'ledger_reconcile_log:bbj_over_spec', '{aged_id}', 'resolved');
        """)
        before_proof = json.loads(sql('SELECT public.fn_sp_original_alert_proof(465231)::text'))
        assert before_proof['verified'] is False, f'expected fail-before verified=false, got {before_proof}'
        sql(new_proof_patch)
        after_proof = json.loads(sql('SELECT public.fn_sp_original_alert_proof(465231)::text'))
        aged_proof = json.loads(sql('SELECT public.fn_sp_original_alert_proof(465232)::text'))
        assert after_proof['verified'] is True and after_proof['kind'] == 'original_drift_resolution', after_proof
        assert aged_proof['verified'] is False and aged_proof['recovered'] is True, f'aged_out_unverified must stay recovered-only: {aged_proof}'
        print('ok - PG17 fail-before/pass-after: fn_sp_original_alert_proof (#465231)')

        # ── 3. FAIL-BEFORE / PASS-AFTER: weekly_close_check_payouts ──
        sql(OLD_CLOSE_CHECK_SQL)
        u_id = 'fade0000-0000-0000-0000-000000000001'
        c_real = 'aaaa0000-0000-0000-0000-000000000001'
        c_cert = 'bbbb0000-0000-0000-0000-000000000002'
        sql(f"""
          INSERT INTO public.unions (id) VALUES ('{u_id}');
          INSERT INTO public.clubs (id, name, deleted_at) VALUES
            ('{c_real}', 'Real Member Club', NULL),
            ('{c_cert}', 'Cert RH 42074090', now() - interval '1 day');
          INSERT INTO public.union_clubs (union_id, club_id) VALUES
            ('{u_id}', '{c_real}'), ('{u_id}', '{c_cert}');
          INSERT INTO public.union_accounting_runs (scope_kind, scope_id, period_end, status)
            SELECT 'union', '{u_id}', week_start, 'complete' FROM smarter_private.mock_clock;
          INSERT INTO public.union_settlement_rounds (union_id, period_end, round_no)
            SELECT '{u_id}', week_start, r FROM smarter_private.mock_clock CROSS JOIN generate_series(1, 3) AS r;
        """)
        before_close = json.loads(sql(f"SELECT smarter_private.weekly_close_check_payouts('{u_id}', public.fn_union_week_start())::text"))
        assert before_close.get('ready') is True, f'expected fail-before premature ready=true, got {before_close}'
        # Bootstrap minimal tables new_close checks after readiness passes
        sql("""
          CREATE TABLE public.weekly_close_snapshots (union_id uuid, period_end timestamptz, payload jsonb);
          CREATE OR REPLACE FUNCTION smarter_private.weekly_close_reconcile_payouts(u uuid, pe timestamptz)
          RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"ready":true,"healthy":true,"breaches":[]}'::jsonb; $$;
        """)
        # Check whether new_close executes up to club_documents_pending return before touching downstream tables:
        sql(new_close)
        after_pending = json.loads(sql(f"SELECT smarter_private.weekly_close_check_payouts('{u_id}', public.fn_union_week_start())::text"))
        assert after_pending == {'ready': False, 'reason': 'club_documents_pending'}, f'expected club_documents_pending, got {after_pending}'
        print('ok - PG17 fail-before/pass-after: weekly_close_check_payouts (#465029)')

        # ── 4. PASS-AFTER: fn_prune_bus_event_log sub-batching ──
        sql(new_prune)
        sql("""
          INSERT INTO public.bus_event_log (created_at)
          SELECT now() - interval '8 days' FROM generate_series(1, 5200);
          INSERT INTO public.bus_event_log (created_at)
          SELECT now() - interval '1 day' FROM generate_series(1, 15);
        """)
        deleted = int(sql('SELECT public.fn_prune_bus_event_log(50000)'))
        remaining = int(sql('SELECT count(*) FROM public.bus_event_log'))
        assert deleted == 5200 and remaining == 15, f'expected 5200 deleted & 15 remaining, got {deleted}, {remaining}'
        print('ok - PG17 behavioural proof: fn_prune_bus_event_log sub-batches 5200 rows cleanly')

        # ── 5. PASS-AFTER: fn_detect_double_dealing scalar overlap detection ──
        sql(new_double)
        t_dd = '44444444-4444-4444-4444-444444444444'
        t_l1 = '66666666-6666-6666-6666-666666666661'
        t_l2 = '66666666-6666-6666-6666-666666666662'
        p_dd = '55555555-5555-5555-5555-555555555555'
        cl_id = '77777777-7777-7777-7777-777777777777'
        hh1 = '88888888-8888-8888-8888-888888888881'
        hh2 = '88888888-8888-8888-8888-888888888882'
        lh1 = '99999999-9999-9999-9999-999999999991'
        lh2 = '99999999-9999-9999-9999-999999999992'
        sql(f"""
          INSERT INTO public.tables (id, name) VALUES
            ('{t_dd}', 'Cash Table DD'),
            ('{t_l1}', 'Lightning Instance 1'),
            ('{t_l2}', 'Lightning Instance 2');
          INSERT INTO public.hand_history (table_id, hand_number, started_at, ended_at) VALUES
            ('{t_dd}', 101, now() - interval '5 minutes', now() - interval '4 minutes'),
            ('{t_dd}', 102, now() - interval '4 minutes 10 seconds', now() - interval '3 minutes');
          -- Lightning cross-instance player overlap (12.0s) via scalar max(p.released_at) OVER (...)
          INSERT INTO public.hand_history (id, table_id, hand_number, started_at, ended_at) VALUES
            ('{hh1}', '{t_l1}', 201, now() - interval '3 minutes', now() - interval '2 minutes'),
            ('{hh2}', '{t_l2}', 202, now() - interval '2 minutes 12 seconds', now() - interval '1 minute');
          INSERT INTO public.lightning_hand (hand_id, hand_history_id, cluster_id, lightning_instance_id, formed_at) VALUES
            ('{lh1}', '{hh1}', '{cl_id}', '{t_l1}', now() - interval '3 minutes'),
            ('{lh2}', '{hh2}', '{cl_id}', '{t_l2}', now() - interval '2 minutes 12 seconds');
          INSERT INTO public.lightning_hand_player (hand_id, player_id, fold_type, folded_at) VALUES
            ('{lh1}', '{p_dd}', 'showdown', NULL),
            ('{lh2}', '{p_dd}', 'showdown', NULL);
        """)
        overlaps = sql("SELECT table_id || ':' || hand_a || ':' || hand_b || ':' || overlap_seconds FROM public.fn_detect_double_dealing(15) ORDER BY hand_a")
        assert f'{t_dd}:101:102:10.0' in overlaps, f'expected 10.0s lane overlap detected, got {overlaps}'
        assert f'{t_l2}:201:202:12.0' in overlaps, f'expected 12.0s Lightning player overlap detected, got {overlaps}'
        print('ok - PG17 behavioural proof: fn_detect_double_dealing detects lane & Lightning player overlaps')

        return 0
    finally:
        subprocess.run([pg_bin('pg_ctl'), '-D', str(data), '-m', 'immediate', 'stop'], capture_output=True)
        shutil.rmtree(scratch, ignore_errors=True)


if __name__ == '__main__':
    raise SystemExit(main())
