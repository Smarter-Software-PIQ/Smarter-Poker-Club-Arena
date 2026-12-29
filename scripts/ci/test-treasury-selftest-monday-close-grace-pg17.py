#!/usr/bin/env python3
"""
Isolated PostgreSQL 17 fail-before / pass-after regression proof for
20261229145200_treasury_selftest_monday_close_grace_window.sql (#465009).

Verifies against real PostgreSQL 17 execution:
  1. Before 20261229145200 (20261228154241 baseline), fn_union_treasury_selftest()
     fires a false critical `lapsed_week_unclosed` breach 6 minutes past
     `fn_union_accounting_run_at(fn_union_week_start(now()))` during an active
     multi-round Monday close before the union_accounting_runs row enters 'running'.
  2. After 20261229145200, fn_union_treasury_selftest():
     - Suppresses the false breach during the bounded 2-hour Monday active-close
       grace window when only the just-ended week is outstanding and no failed
       union_accounting_runs row exists.
     - Immediately breaches inside the 2-hour window if a failed
       union_accounting_runs (`status = 'failed'`) row is recorded.
     - Immediately breaches once the 2-hour grace window has elapsed if the week
       is still unclosed.
     - Immediately breaches inside the 2-hour window if an older week (>7d ago)
       is also unclosed.
     - Satisfies its @live-proof expression and service_role-only grants.
"""
from __future__ import annotations

import json
import os
import pathlib
import shutil
import socket
import subprocess
import tempfile

REPO = pathlib.Path(__file__).resolve().parents[2]
PREIMAGE_MIG = REPO / "supabase/migrations/20261228154241_retire_commander_daily_aggregate_autoclose_lapsed_week_and_b.sql"
NEW_MIG = REPO / "supabase/migrations/20261229145200_treasury_selftest_monday_close_grace_window.sql"


def find_pg_bin(tool: str) -> str:
    for prefix in ("/opt/homebrew/opt/postgresql@17/bin", "/usr/lib/postgresql/17/bin", "/usr/local/opt/postgresql@17/bin"):
        cand = pathlib.Path(prefix) / tool
        if cand.is_file():
            return str(cand)
    found = shutil.which(tool)
    if not found:
        raise RuntimeError(f"PostgreSQL binary {tool} not found")
    return found


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def extract_old_selftest_sql() -> str:
    src = PREIMAGE_MIG.read_text(encoding="utf-8")
    start = src.index("CREATE OR REPLACE FUNCTION public.fn_union_treasury_selftest()")
    end = src.index("$function$;", start) + len("$function$;")
    return src[start:end]


def main() -> None:
    initdb = find_pg_bin("initdb")
    pg_ctl = find_pg_bin("pg_ctl")
    psql = find_pg_bin("psql")
    tmp_base = os.environ.get("TMPDIR") or tempfile.gettempdir()
    port = free_port()

    with tempfile.TemporaryDirectory(prefix="pg17_selftest_grace_", dir=tmp_base) as td:
        datadir = os.path.join(td, "data")
        logfile = os.path.join(td, "pg.log")
        subprocess.run([initdb, "-D", datadir, "-A", "trust", "-U", "postgres", "-E", "UTF8", "--no-locale"], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        opts = f"-F -p {port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''"
        subprocess.run([pg_ctl, "-D", datadir, "-l", logfile, "-o", opts, "-w", "start"], check=True, stdout=subprocess.DEVNULL)
        try:
            def run_sql(sql: str) -> str:
                res = subprocess.run(
                    [psql, "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-Atqc", sql],
                    check=True,
                    capture_output=True,
                    text=True,
                )
                return res.stdout.strip()

            run_sql("""
                DO $$ BEGIN
                  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
                  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
                  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
                END $$;
                CREATE TABLE public.union_wallets (union_id uuid PRIMARY KEY, chip_balance numeric, rake_wallet numeric, promo_wallet numeric);
                CREATE TABLE public.union_rake_ledger_checkpoint (union_id uuid PRIMARY KEY, last_verified_at timestamptz);
                CREATE TABLE public.union_rakeback_log (id bigserial PRIMARY KEY, union_id uuid, period_end timestamptz);
                CREATE TABLE public.accounting_close_gates (scope_kind text, scope_id uuid, period_start timestamptz, period_end timestamptz, gate_until timestamptz);
                CREATE TABLE public.union_accounting_runs (scope_kind text, scope_id uuid, period_start timestamptz, period_end timestamptz, status text);
                CREATE TABLE public.union_wallet_transactions (id bigserial PRIMARY KEY, union_id uuid, wallet text, tx_type text, direction text, created_at timestamptz);
                CREATE TABLE public.bbj_contributions (pool_id uuid, hand_id uuid, created_at timestamptz);
                CREATE TABLE public.bbj_pools (id uuid PRIMARY KEY, status text, main_balance numeric, backup_balance numeric, promo_balance numeric);
                CREATE TABLE public.money_flow_checkpoint (metric_key text PRIMARY KEY, last_verified_at timestamptz);
                CREATE TABLE public.financial_alerts (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, severity text, source text, message text, context jsonb, resolved boolean DEFAULT false, resolved_at timestamptz, resolution text);
                CREATE TABLE public.test_clock (run_offset interval NOT NULL);
                INSERT INTO public.test_clock VALUES (interval '-6 minutes');

                CREATE OR REPLACE FUNCTION public.fn_union_rake_ledger_checkpoint_verify(p_u uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
                CREATE OR REPLACE FUNCTION public.fn_union_rake_ledger_totals(p_u uuid, OUT total_credits numeric, OUT total_debits numeric) RETURNS record LANGUAGE sql AS $$ SELECT 100::numeric, 0::numeric; $$;
                CREATE OR REPLACE FUNCTION public.fn_union_week_start(p_ts timestamptz) RETURNS timestamptz LANGUAGE sql AS $$ SELECT date_trunc('hour', p_ts) - interval '2 hours'; $$;
                CREATE OR REPLACE FUNCTION public.fn_union_accounting_run_at(p_ws timestamptz) RETURNS timestamptz LANGUAGE sql AS $$ SELECT now() + (SELECT run_offset FROM public.test_clock LIMIT 1); $$;
                CREATE OR REPLACE FUNCTION public.fn_ca_launch_accounting_waived(p_k text, p_id uuid, p_ws timestamptz) RETURNS boolean LANGUAGE sql AS $$ SELECT false; $$;
                CREATE OR REPLACE FUNCTION public.fn_ca_launch_accounting_start(p_k text, p_id uuid, p_max timestamptz) RETURNS timestamptz LANGUAGE sql AS $$ SELECT p_max; $$;
                CREATE OR REPLACE FUNCTION public.fn_bbj_contributions_total_advance() RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
                CREATE OR REPLACE FUNCTION public.fn_bbj_contributions_total_verify() RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
                CREATE OR REPLACE FUNCTION public.fn_bbj_conservation_check() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"healthy": true}'::jsonb; $$;
                CREATE OR REPLACE FUNCTION public.fn_settler_lag_check() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"healthy": true}'::jsonb; $$;

                INSERT INTO public.union_wallets VALUES ('fade0000-0000-0000-0000-000000000001', 1000, 100, 0);
                INSERT INTO public.union_rake_ledger_checkpoint VALUES ('fade0000-0000-0000-0000-000000000001', now());
                INSERT INTO public.money_flow_checkpoint VALUES ('bbj_contributions_inflow', now());
                INSERT INTO public.union_rakeback_log (union_id, period_end) VALUES ('fade0000-0000-0000-0000-000000000001', public.fn_union_week_start(now()) - interval '7 days');
                INSERT INTO public.union_wallet_transactions (union_id, wallet, tx_type, direction, created_at)
                VALUES ('fade0000-0000-0000-0000-000000000001', 'rake_wallet', 'rake', 'credit', public.fn_union_week_start(now()) - interval '1 day');
            """)

            # 1. Fail-before on 20261228154241 baseline at run_at + 6m.
            run_sql(extract_old_selftest_sql())
            before = json.loads(run_sql("SELECT public.fn_union_treasury_selftest()::text;"))
            assert before["healthy"] is False, f"expected preimage false breach, got {before}"
            assert any(b.get("check") == "lapsed_week_unclosed" for b in before["breaches"]), before
            run_sql("DELETE FROM public.financial_alerts;")

            # 2. Apply 20261229145200 migration.
            subprocess.run(
                [psql, "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-f", str(NEW_MIG)],
                check=True,
                stdout=subprocess.DEVNULL,
            )

            # Pass-after at run_at + 6m during healthy active Monday close.
            after_grace = json.loads(run_sql("SELECT public.fn_union_treasury_selftest()::text;"))
            assert after_grace["healthy"] is True, f"expected healthy during 2h Monday grace, got {after_grace}"

            # Immediate breach inside 2h grace if union_accounting_runs recorded status='failed'.
            run_sql("""
                INSERT INTO public.union_accounting_runs (scope_kind, scope_id, period_start, period_end, status)
                VALUES ('union', 'fade0000-0000-0000-0000-000000000001', public.fn_union_week_start(now()) - interval '7 days', public.fn_union_week_start(now()), 'failed');
            """)
            after_failed = json.loads(run_sql("SELECT public.fn_union_treasury_selftest()::text;"))
            assert after_failed["healthy"] is False, f"expected immediate breach on failed run, got {after_failed}"
            run_sql("DELETE FROM public.union_accounting_runs; DELETE FROM public.financial_alerts;")

            # Breach past 2h grace window (run_at + 125m) if week remains unclosed.
            run_sql("UPDATE public.test_clock SET run_offset = interval '-125 minutes';")
            after_expired = json.loads(run_sql("SELECT public.fn_union_treasury_selftest()::text;"))
            assert after_expired["healthy"] is False, f"expected breach after 2h grace window expired, got {after_expired}"
            run_sql("UPDATE public.test_clock SET run_offset = interval '-6 minutes'; DELETE FROM public.financial_alerts;")

            # Immediate breach inside 2h grace if an older week (>7d ago) is also unclosed.
            run_sql("UPDATE public.union_rakeback_log SET period_end = public.fn_union_week_start(now()) - interval '14 days';")
            older_unclosed = json.loads(run_sql("SELECT public.fn_union_treasury_selftest()::text;"))
            assert older_unclosed["healthy"] is False, f"expected immediate breach for older unclosed week, got {older_unclosed}"

            # Verify @live-proof and service_role-only grants.
            proof_ok = run_sql("""
                SELECT (position('interval ''2 hours''' IN pg_get_functiondef('public.fn_union_treasury_selftest()'::regprocedure)) > 0
                        AND position('qf.status = ''failed''' IN pg_get_functiondef('public.fn_union_treasury_selftest()'::regprocedure)) > 0
                        AND has_function_privilege('service_role', 'public.fn_union_treasury_selftest()', 'EXECUTE')
                        AND NOT has_function_privilege('authenticated', 'public.fn_union_treasury_selftest()', 'EXECUTE')
                        AND NOT has_function_privilege('anon', 'public.fn_union_treasury_selftest()', 'EXECUTE'));
            """)
            assert proof_ok == "t", f"expected live-proof and grants true, got {proof_ok}"
            print("PASS: PG17 fail-before/pass-after treasury selftest Monday close grace window (#465009)")
        finally:
            subprocess.run([pg_ctl, "-D", datadir, "-m", "immediate", "stop"], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


if __name__ == "__main__":
    main()
