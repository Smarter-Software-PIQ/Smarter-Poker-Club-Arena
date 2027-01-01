#!/usr/bin/env python3
"""Real PostgreSQL 17 proof for:
  1. Union promo carryover 100-chip voluntary ceiling (0, 0.01, 100.00, 100.01)
  2. Authorization, stale balance, concurrent payment, double-tap idempotency,
     unique same-period carry, subsequent-week single consumption & retry
  3. Superseded invoice notification auto-read + 'Superseded By' copy
  4. Automated Monday 4:30 AM owner all-clear/exception summary + idempotency
  5. Sunday 11:00 PM pre-flight watchdog (clean vs blocked cash outcome)
  6. Idempotent overdue-invoice reminder (skips paid/cancelled/carried/not-due,
     fires exactly once per unpaid overdue invoice)
"""

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCHEMA_SQL = ROOT / "tests" / "fixtures" / "union-promo-principal" / "schema.sql"
CASES_SQL = ROOT / "tests" / "fixtures" / "union-promo-principal" / "cases.sql"
PROMO_MIG = ROOT / "supabase" / "migrations" / "20261228151901_union_promo_principal_settlement.sql"
OPS_MIG = ROOT / "supabase" / "migrations" / "20261228210500_weekly_accounting_ops_hardening.sql"
TOTALS_MIG = ROOT / "supabase" / "migrations" / "20261229004200_weekly_accounting_owner_summary_totals.sql"
PREVIEW_MIG = ROOT / "supabase" / "migrations" / "20270101014852_the_owner_sees_monday_before_it_happens_and_a_missed_check_s.sql"


def find_pg_bin() -> Path:
    env_bin = os.environ.get("PG_BIN")
    if env_bin and (Path(env_bin) / "initdb").exists():
        return Path(env_bin)
    for candidate in [
        shutil.which("initdb"),
        "/opt/homebrew/opt/postgresql@17/bin/initdb",
        "/usr/local/opt/postgresql@17/bin/initdb",
        "/usr/lib/postgresql/17/bin/initdb",
    ]:
        if candidate and Path(candidate).exists():
            return Path(candidate).parent
    raise RuntimeError("PostgreSQL 17 initdb not found")


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def psql(pg_bin: Path, port: int, sql: str, db: str = "testdb") -> str:
    proc = subprocess.run(
        [str(pg_bin / "psql"), "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-q"],
        input=sql,
        text=True,
        capture_output=True,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"psql failed ({proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")
    return proc.stdout + proc.stderr


def main() -> int:
    pg_bin = find_pg_bin()
    port = free_port()
    tmpdir = Path(tempfile.mkdtemp(prefix="pg17-ops-"))
    data = tmpdir / "data"
    try:
        subprocess.run(
            [str(pg_bin / "initdb"), "-D", str(data), "-U", "postgres", "--auth=trust", "--no-sync"],
            check=True,
            capture_output=True,
        )
        subprocess.run(
            [
                str(pg_bin / "pg_ctl"),
                "-D",
                str(data),
                "-o",
                f"-h 127.0.0.1 -p {port} -k '' -c fsync=off -c synchronous_commit=off",
                "-l",
                str(tmpdir / "pg.log"),
                "start",
            ],
            check=True,
            capture_output=True,
        )
        psql(pg_bin, port, "CREATE DATABASE testdb;", db="postgres")

        # 1. Load base union-promo-principal fixture schema + extended tables for ops functions
        base_schema = SCHEMA_SQL.read_text()
        extra_schema = """
        ALTER TABLE public.accounting_invoice_deliveries
          ADD COLUMN IF NOT EXISTS recipient_id uuid,
          ADD COLUMN IF NOT EXISTS notification_id uuid;
        ALTER TABLE public.ca_promo_play_through_grants
          ADD COLUMN IF NOT EXISTS source_ref text;
        ALTER TABLE public.union_accounting_runs
          ADD COLUMN IF NOT EXISTS union_id uuid;
        CREATE TABLE public.unions (id uuid PRIMARY KEY, name text, owner_id uuid);
        CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text);
        CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean DEFAULT false);
        CREATE TABLE public.accounting_rakeback_period_calculations (
          id bigserial PRIMARY KEY,
          period_id uuid,
          coordinator_union_id uuid,
          player_id uuid,
          period_start date,
          period_end date,
          rakeback_amount numeric
        );
        CREATE TABLE public.agent_commission_settlements (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          union_id uuid,
          period_start timestamptz,
          amount numeric
        );
        CREATE TABLE public.financial_alerts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text, resolved boolean DEFAULT false, context jsonb DEFAULT '{}'::jsonb);
        CREATE TABLE public.notifications (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid,
          type text,
          title text,
          message text,
          metadata jsonb DEFAULT '{}'::jsonb,
          read boolean DEFAULT false,
          is_read boolean DEFAULT false,
          read_at timestamptz,
          action_url text,
          created_at timestamptz DEFAULT now()
        );
        DO $r$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
        END $r$;
        ALTER TABLE public.accounting_invoice_deliveries ADD COLUMN IF NOT EXISTS message_id uuid;
        CREATE TABLE public.social_messages (id uuid PRIMARY KEY, conversation_id uuid);
        CREATE TABLE public.invoice_reminder_club_switches (club_id uuid, invoice_kind text, reminders_on boolean);
        CREATE TABLE IF NOT EXISTS public.union_clubs (union_id uuid, club_id uuid);
        CREATE SCHEMA IF NOT EXISTS smarter_private;
        CREATE FUNCTION public.fn_union_accounting_run_at(timestamptz) RETURNS timestamptz LANGUAGE sql AS $$SELECT $1 + interval '2 hours'$$;
        CREATE TABLE smarter_private.weekly_close_checks (period_end timestamptz, union_id uuid, part text, checked_at timestamptz);
        CREATE TABLE public.operational_alert_events (source text, event_key text, alertname text, status text, severity text, payload jsonb, PRIMARY KEY (source, event_key));
        CREATE TABLE public.test_posts (recipient uuid, body text);
        CREATE FUNCTION public.fn_record_operational_alert(text, text, text, text, text, jsonb) RETURNS bigint LANGUAGE sql AS $$
          INSERT INTO public.operational_alert_events VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (source, event_key) DO UPDATE SET status = EXCLUDED.status RETURNING 1::bigint $$;
        CREATE FUNCTION smarter_private.weekly_close_post(uuid, text, text, text, text, jsonb) RETURNS jsonb LANGUAGE sql AS $$
          INSERT INTO public.test_posts VALUES ($1, $2) RETURNING '{"sent": true}'::jsonb $$;
        CREATE TABLE public.test_week (answer jsonb);
        CREATE FUNCTION public.fn_invoice_running_week(p_user uuid, p_scope uuid, p_agent uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
          BEGIN RETURN (SELECT answer FROM public.test_week); END $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_untracked_leak_check(p_since timestamptz)
        RETURNS jsonb LANGUAGE sql STABLE AS $$
          SELECT jsonb_build_object('ok', true, 'leak_count', 0, 'leaks', '[]'::jsonb, 'since', p_since)
        $$;
        """
        psql(pg_bin, port, base_schema + "\n" + extra_schema)

        # 2. Load 20261228151901 up to DO $install$
        mig_text = PROMO_MIG.read_text()
        cut = mig_text.find("DO $install$")
        assert cut != -1, "Expected DO $install$ in 20261228151901"
        psql(pg_bin, port, mig_text[:cut] + "\nCOMMIT;\n")

        # 3. Load our new ops hardening migrations (20261228210500 + 20261229004200)
        psql(pg_bin, port, OPS_MIG.read_text())
        psql(pg_bin, port, TOTALS_MIG.read_text())
        psql(pg_bin, port, PREVIEW_MIG.read_text())

        # 4. Run original cases.sql
        psql(pg_bin, port, CASES_SQL.read_text())

        # 5. Run all 15 extended assertions (10 carryover + 5 ops hardening)
        extended_tests = """
        DO $ext$
        DECLARE
          u uuid := gen_random_uuid();
          owner_id uuid := gen_random_uuid();
          c_zero uuid := gen_random_uuid();
          c_penny uuid := gen_random_uuid();
          c_100 uuid := gen_random_uuid();
          c_10001 uuid := gen_random_uuid();
          c_conc uuid := gen_random_uuid();
          auth_user uuid := '11111111-1111-4111-8111-111111111111';
          unauth_user uuid := gen_random_uuid();
          a timestamptz := '2026-12-21 08:00Z';
          z timestamptz := '2026-12-28 08:00Z';
          inv_zero uuid := gen_random_uuid();
          inv_penny uuid := gen_random_uuid();
          inv_100 uuid := gen_random_uuid();
          inv_10001 uuid := gen_random_uuid();
          inv_conc uuid := gen_random_uuid();
          inv_dup_week uuid := gen_random_uuid();
          inv_overdue uuid := gen_random_uuid();
          inv_cancelled uuid := gen_random_uuid();
          inv_paid uuid := gen_random_uuid();
          next_inv uuid := gen_random_uuid();
          notif_sup uuid := gen_random_uuid();
          inv_sup_orig uuid := gen_random_uuid();
          p_player uuid := gen_random_uuid();
          h_hand uuid := gen_random_uuid();
          g_grant uuid := gen_random_uuid();
          t_table uuid := gen_random_uuid();
          proof jsonb;
          res jsonb;
          carried_ids uuid[];
          carried_sum numeric;
          notes_before int;
          notes_after int;
          v_read boolean;
          v_msg text;
        BEGIN
          INSERT INTO public.unions(id, name, owner_id) VALUES (u, 'Midway Union', owner_id);
          INSERT INTO public.clubs(id, name) VALUES
            (c_zero, 'Club Zero'), (c_penny, 'Club Penny'), (c_100, 'Club Hundred'),
            (c_10001, 'Club Over'), (c_conc, 'Club Conc');
          INSERT INTO public.union_accounting_runs(scope_id, union_id, period_start, period_end, status)
          VALUES (u, u, a, z, 'complete');

          INSERT INTO settlement_invoices(id, club_id, invoice_type, status, breakdown, from_entity_type, from_entity_id, to_entity_type, to_entity_id, net_amount, gross_amount, deductions, invoice_number, due_at)
          VALUES
            (inv_zero,     c_zero,  'union_weekly_squareup', 'generated', jsonb_build_object('union_id',u,'period_start',a,'period_end',z,'direction','union owes club','weekly_collection',jsonb_build_object('version',1)), 'union', u::text, 'club', c_zero::text,  0.00,   0.00,   0, 'T-ZERO',  now() + interval '2 days'),
            (inv_penny,    c_penny, 'union_weekly_squareup', 'generated', jsonb_build_object('union_id',u,'period_start',a,'period_end',z,'direction','union owes club','weekly_collection',jsonb_build_object('version',1)), 'union', u::text, 'club', c_penny::text, 0.01,   0.01,   0, 'T-PENNY', now() + interval '2 days'),
            (inv_100,      c_100,   'union_weekly_squareup', 'generated', jsonb_build_object('union_id',u,'period_start',a,'period_end',z,'direction','union owes club','weekly_collection',jsonb_build_object('version',1)), 'union', u::text, 'club', c_100::text,   100.00, 100.00, 0, 'T-100',   now() - interval '3 days'),
            (inv_10001,    c_10001, 'union_weekly_squareup', 'generated', jsonb_build_object('union_id',u,'period_start',a,'period_end',z,'direction','union owes club','weekly_collection',jsonb_build_object('version',1)), 'union', u::text, 'club', c_10001::text, 100.01, 100.01, 0, 'T-10001', now() + interval '2 days'),
            (inv_conc,     c_conc,  'union_weekly_squareup', 'generated', jsonb_build_object('union_id',u,'period_start',a,'period_end',z,'direction','union owes club','weekly_collection',jsonb_build_object('version',1)), 'union', u::text, 'club', c_conc::text,  80.00,  80.00,  0, 'T-CONC',  now() + interval '2 days'),
            (inv_dup_week, c_conc,  'union_weekly_squareup', 'generated', jsonb_build_object('union_id',u,'period_start',a,'period_end',z,'direction','union owes club','weekly_collection',jsonb_build_object('version',1)), 'union', u::text, 'club', c_conc::text,  10.00,  10.00,  0, 'T-DUP',   now() + interval '2 days'),
            (inv_overdue,  c_10001, 'union_weekly_squareup', 'generated', jsonb_build_object('union_id',u,'period_start',a,'period_end',z,'direction','club owes union','weekly_collection',jsonb_build_object('version',1,'union_promo_credit',50.00)), 'club', c_10001::text, 'union', u::text, 500.00, 500.00, 0, 'T-OVD', now() - interval '48 hours'),
            (inv_cancelled,c_10001, 'union_weekly_squareup', 'cancelled', jsonb_build_object('union_id',u,'period_start',a,'period_end',z), 'club', c_10001::text, 'union', u::text, 250.00, 250.00, 0, 'T-CANC', now() - interval '48 hours'),
            (inv_paid,     c_10001, 'union_weekly_squareup', 'generated', jsonb_build_object('union_id',u,'period_start',a,'period_end',z,'paid_total',250.00), 'club', c_10001::text, 'union', u::text, 250.00, 250.00, 0, 'T-PAID', now() - interval '48 hours');

          -- Checks 1-4: 0.00, 100.01, unauthorized, stale balance
          BEGIN PERFORM public.fn_messenger_carry_union_balance(auth_user, inv_zero, 0.00); RAISE EXCEPTION '0 accepted'; EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
          BEGIN PERFORM public.fn_messenger_carry_union_balance(auth_user, inv_10001, 100.01); RAISE EXCEPTION '100.01 accepted'; EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
          BEGIN PERFORM public.fn_messenger_carry_union_balance(unauth_user, inv_penny, 0.01); RAISE EXCEPTION 'unauth accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
          BEGIN PERFORM public.fn_messenger_carry_union_balance(auth_user, inv_100, 99.99); RAISE EXCEPTION 'stale accepted'; EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;

          -- Check 5: concurrent payment rejects stale, accepts fresh
          INSERT INTO accounting_received_payments VALUES (inv_conc, 50.00);
          BEGIN PERFORM public.fn_messenger_carry_union_balance(auth_user, inv_conc, 80.00); RAISE EXCEPTION 'conc stale accepted'; EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
          res := public.fn_messenger_carry_union_balance(auth_user, inv_conc, 30.00);
          IF (res->>'carried')::numeric <> 30.00 THEN RAISE EXCEPTION 'conc carry failed'; END IF;

          -- Check 6: duplicate same-period club carry blocked
          BEGIN PERFORM public.fn_messenger_carry_union_balance(auth_user, inv_dup_week, 10.00); RAISE EXCEPTION 'dup week accepted'; EXCEPTION WHEN unique_violation THEN NULL; END;

          -- Checks 7-8: 0.01 and 100.00 accepted + double-tap idempotent
          SELECT count(*) INTO notes_before FROM notes WHERE invoice_id = inv_penny;
          PERFORM public.fn_messenger_carry_union_balance(auth_user, inv_penny, 0.01);
          PERFORM public.fn_messenger_carry_union_balance(auth_user, inv_penny, 0.01);
          SELECT count(*) INTO notes_after FROM notes WHERE invoice_id = inv_penny;
          IF notes_after - notes_before <> 1 THEN RAISE EXCEPTION '0.01 double tap created dup note'; END IF;

          SELECT count(*) INTO notes_before FROM notes WHERE invoice_id = inv_100;
          PERFORM public.fn_messenger_carry_union_balance(auth_user, inv_100, 100.00);
          PERFORM public.fn_messenger_carry_union_balance(auth_user, inv_100, 100.00);
          SELECT count(*) INTO notes_after FROM notes WHERE invoice_id = inv_100;
          IF notes_after - notes_before <> 1 THEN RAISE EXCEPTION '100.00 double tap created dup note'; END IF;

          -- Checks 9-10: subsequent-week single consumption + same-period retry sees 0
          INSERT INTO settlement_invoices(id, club_id, invoice_type, status, invoice_number) VALUES (next_inv, c_100, 'union_weekly_squareup', 'generated', 'T-NEXT');
          SELECT array_agg(pr.invoice_id ORDER BY pr.invoice_id), coalesce(sum(pr.carry), 0) INTO carried_ids, carried_sum
          FROM (SELECT q.invoice_id, q.carry FROM smarter_private.union_promo_statement_credits q WHERE q.union_id = u AND q.club_id = c_100 AND q.period_end <= z AND q.consumed_by IS NULL AND q.carry > 0 ORDER BY q.invoice_id FOR UPDATE) pr;
          IF carried_sum <> 100.00 THEN RAISE EXCEPTION 'expected 100.00 carry'; END IF;
          UPDATE smarter_private.union_promo_statement_credits SET consumed_by = next_inv WHERE invoice_id = ANY(carried_ids) AND consumed_by IS NULL;
          SELECT coalesce(sum(q.carry), 0) INTO carried_sum FROM smarter_private.union_promo_statement_credits q WHERE q.union_id = u AND q.club_id = c_100 AND q.period_end <= z AND q.consumed_by IS NULL AND q.carry > 0;
          IF carried_sum <> 0 THEN RAISE EXCEPTION 'carry double consumed'; END IF;

          -- Check 11: superseded notification auto-marked read with 'Superseded By'
          INSERT INTO ca_promo_play_through_grants(id,source_kind,source_ledger_id,amount,granted_at,club_id,user_id,funded_from_type,funded_from_id)
          VALUES(g_grant,'union_promo',h_hand,1000,a,c_zero,p_player,'union_wallet',u);
          INSERT INTO ca_promo_cash_hand_clocks VALUES(h_hand,1,a);
          INSERT INTO ca_promo_cash_hand_funding VALUES(h_hand,t_table,c_zero,p_player,200);
          INSERT INTO union_pnl_cash_outcomes VALUES(h_hand,t_table,1,jsonb_build_object('game_union_id',u),a,jsonb_build_object('participants',jsonb_build_array(jsonb_build_object('user_id',p_player,'earning_club_id',c_zero,'observed_stack_delta',-200))));
          INSERT INTO ca_promo_integrity_source_grants VALUES(h_hand,c_zero,p_player,g_grant,200,'union_wallet',u);
          proof := smarter_private.union_promo_statement_basis(u, c_zero, a, z);
          INSERT INTO settlement_invoices(id,club_id,invoice_type,status,breakdown,from_entity_type,net_amount,invoice_number)
          VALUES(inv_sup_orig,c_zero,'union_weekly_squareup','generated',jsonb_build_object('union_id',u,'period_start',a,'period_end',z,'players_won',-500,'rakeback_due',100,'presettled',0,'outstanding',-400,'weekly_collection',jsonb_build_object('basis','player_result_plus_rakeback','version',1)),'club',400,'T-SUP-OLD');
          INSERT INTO notifications(id, user_id, type, title, message, read, is_read) VALUES (notif_sup, owner_id, 'invoice', 'Invoice T-SUP-OLD', '400.00 Chips', false, false);
          UPDATE accounting_invoice_deliveries SET recipient_id = owner_id, notification_id = notif_sup WHERE invoice_id = inv_sup_orig;
          res := smarter_private.reconcile_union_promo_statement(inv_sup_orig, proof);
          SELECT is_read, message INTO v_read, v_msg FROM notifications WHERE id = notif_sup;
          IF v_read IS NOT TRUE OR v_msg <> 'Superseded By ' || (res->>'number') THEN
            RAISE EXCEPTION 'superseded notif not cleared: read=%, msg=%', v_read, v_msg;
          END IF;

          -- Check 12: Monday owner all-clear summary (including Horse rakeback + agent commission totals) + idempotency
          INSERT INTO public.profiles(id, is_horse) VALUES (p_player, true);
          INSERT INTO public.accounting_rakeback_period_calculations(period_id, coordinator_union_id, player_id, period_start, period_end, rakeback_amount)
          VALUES (gen_random_uuid(), u, p_player, '2026-12-21', '2026-12-27', 1234.56);
          INSERT INTO public.agent_commission_settlements(union_id, period_start, amount)
          VALUES (u, a, 789.10);
          res := public.fn_weekly_accounting_owner_summary(u, z);
          IF (res->>'all_clear')::boolean IS NOT TRUE
             OR (res->>'horse_rakeback_total')::numeric <> 1234.56
             OR (res->>'agent_commission_total')::numeric <> 789.10 THEN
            RAISE EXCEPTION 'summary mismatch: %', res;
          END IF;
          res := public.fn_weekly_accounting_owner_summary_tick();
          IF (res->>'sent')::int <> 1 THEN RAISE EXCEPTION 'summary tick expected 1 sent, got %', res; END IF;
          res := public.fn_weekly_accounting_owner_summary_tick();
          IF (res->>'sent')::int <> 0 THEN RAISE EXCEPTION 'summary tick not idempotent: %', res; END IF;

          -- Check 13: Sunday preflight clean then detects blocked cash outcome
          res := public.fn_weekly_accounting_preflight_check(u);
          IF (res->>'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'preflight expected ok: %', res; END IF;
          INSERT INTO public.financial_alerts(source, resolved, context) VALUES ('union_accounting_scheduler', false, jsonb_build_object('union_id', u::text));
          res := public.fn_weekly_accounting_preflight_check(u);
          IF (res->>'ok')::boolean IS NOT FALSE OR (res->>'open_scheduler_alerts')::int <> 1 THEN RAISE EXCEPTION 'preflight missed open alert: %', res; END IF;
          INSERT INTO public.test_week VALUES ('{"flags_ready":true,"flags":[{},{}],"clubs":[{"direction":"owes_union","estimate":1000.5},{"direction":"union_owes","estimate":-20},{"direction":"settled","estimate":0}]}');
          res := public.fn_weekly_accounting_preflight_tick();
          IF NOT EXISTS (SELECT 1 FROM notifications WHERE type = 'accounting_preflight' AND title LIKE '% Monday Preview · Check First'
               AND message = 'Blocked Cash Hands: 0 · Open Alerts: 1 · Promo Leaks: 0. 3 Clubs · Likely To Collect 1,000.50 · Likely To Pay 20.00 · 2 Worth A Look.'
               AND action_url = '/hub/messenger?clubId=' || u || '&folder=invoices&view=week') THEN
            RAISE EXCEPTION 'monday preview is wrong: %', (SELECT json_agg(n) FROM notifications n WHERE type = 'accounting_preflight'); END IF;
          IF (res->>'alerted')::int <> 1 THEN RAISE EXCEPTION 'preflight tick expected 1 alert, got %', res; END IF;
          res := public.fn_weekly_accounting_preflight_tick();
          IF (res->>'alerted')::int <> 0 THEN RAISE EXCEPTION 'preflight tick not idempotent: %', res; END IF;
          -- A clean week is told too, and unreadable numbers are said to be unreadable.
          DELETE FROM notifications WHERE type = 'accounting_preflight';
          UPDATE financial_alerts SET resolved = true;
          UPDATE public.test_week SET answer = '{"flags_ready":true,"flags":[],"clubs":[{"direction":"owes_union","estimate":"not a number"}]}';
          PERFORM public.fn_weekly_accounting_preflight_tick();
          IF NOT EXISTS (SELECT 1 FROM notifications WHERE type = 'accounting_preflight' AND title LIKE '% Monday Preview' AND message LIKE 'This Week''s Numbers Could Not Be Read.%') THEN
            RAISE EXCEPTION 'a clean or unreadable week was not told'; END IF;

          -- A Monday check that is not running says so once, and clears when it runs again.
          DECLARE
            e timestamptz := public.fn_union_week_start(now());
            d timestamptz := public.fn_union_accounting_run_at(public.fn_union_week_start(now()));
          BEGIN
            INSERT INTO union_clubs(union_id, club_id) SELECT u, gen_random_uuid() WHERE NOT EXISTS (SELECT 1 FROM union_clubs c WHERE c.union_id = u);
            DELETE FROM union_clubs WHERE union_id <> u;
            res := public.fn_weekly_close_check_ran(d + interval '6 hours 59 minutes');
            IF (res->>'due')::boolean THEN RAISE EXCEPTION 'asked before the check is due: %', res; END IF;
            res := public.fn_weekly_close_check_ran(d + interval '7 hours');
            res := public.fn_weekly_close_check_ran(d + interval '8 hours');
            IF (res->>'silent')::int <> 1 OR (SELECT count(*) FROM test_posts) <> 1 OR (SELECT count(*) FROM operational_alert_events WHERE status = 'firing') <> 1 THEN
              RAISE EXCEPTION 'a missing check must be told exactly once: %', res; END IF;
            INSERT INTO smarter_private.weekly_close_checks VALUES (e, u, 'payouts', d + interval '8 hours 30 minutes');
            res := public.fn_weekly_close_check_ran(d + interval '9 hours');
            IF NOT (res->>'ok')::boolean OR EXISTS (SELECT 1 FROM operational_alert_events WHERE status = 'firing') THEN RAISE EXCEPTION 'a running check did not clear: %', res; END IF;
            res := public.fn_weekly_close_check_ran(d + interval '11 hours');
            IF (res->>'silent')::int <> 1 OR (SELECT count(*) FROM test_posts) <> 2 THEN RAISE EXCEPTION 'a check that stopped mid week was not told: %', res; END IF;
            res := public.fn_weekly_close_check_ran(d + interval '6 days');
            IF (res->>'due')::boolean THEN RAISE EXCEPTION 'asked after the checked week ended: %', res; END IF;
          END;

          -- Checks 14-15: Overdue reminder fires ONLY for inv_overdue (skips inv_100 carried, inv_cancelled, inv_paid, not-yet-due), and is idempotent
          UPDATE accounting_invoice_deliveries SET recipient_id = owner_id WHERE invoice_id IN (inv_overdue, inv_100, inv_cancelled, inv_paid);
          INSERT INTO invoice_reminder_club_switches SELECT club_id, k, false FROM settlement_invoices CROSS JOIN (VALUES ('union'), ('credit')) v(k) WHERE id = inv_overdue;
          res := public.fn_accounting_overdue_invoice_reminder_tick();
          IF (res->>'reminded')::int <> 0 THEN RAISE EXCEPTION 'a switched off club was reminded: %', res; END IF;
          DELETE FROM invoice_reminder_club_switches;
          INSERT INTO social_messages VALUES ('5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000002');
          UPDATE accounting_invoice_deliveries SET message_id = '5a000000-0000-4000-8000-000000000001' WHERE invoice_id = inv_overdue;
          res := public.fn_accounting_overdue_invoice_reminder_tick();
          IF (res->>'reminded')::int <> 1 THEN RAISE EXCEPTION 'overdue tick expected 1 reminded, got %', res; END IF;
          IF NOT EXISTS (SELECT 1 FROM notifications WHERE metadata->>'overdue_reminder_invoice_id' = inv_overdue::text AND action_url = '/hub/messenger?conversation=5a000000-0000-4000-8000-000000000002') THEN
            RAISE EXCEPTION 'overdue tick reminded wrong invoice';
          END IF;
          res := public.fn_accounting_overdue_invoice_reminder_tick();
          IF (res->>'reminded')::int <> 0 THEN RAISE EXCEPTION 'overdue tick not idempotent: %', res; END IF;
        END $ext$;
        """
        psql(pg_bin, port, extended_tests)
        print(json.dumps({"status": "passed", "checks": 18}))
        return 0
    finally:
        subprocess.run(
            [str(pg_bin / "pg_ctl"), "-D", str(data), "-m", "immediate", "stop"],
            capture_output=True,
        )
        shutil.rmtree(tmpdir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
