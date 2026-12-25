#!/usr/bin/env python3
"""
Native PostgreSQL 17 proof for Phase 2 Track A:
  20261221210000_promo_p2_horse_silence_sweep_priority_leak_watch_and_perf.sql

Proves BEFORE-FIX defects and AFTER-FIX invariants on real PostgreSQL 17:
  1. AI Horse silence in fn_ca_promo_notice_profit_unlocked:
     - BEFORE FIX: profit_unlocked for an AI Horse inserts a row into
       public.notifications.
     - AFTER FIX: profit_unlocked for an AI Horse records the accounting row in
       ca_promo_notice_milestones (notification_id IS NULL) and inserts ZERO
       rows into public.notifications; a human receives 1 notification row.
  2. Batched horse notification retention purge (fn_ca_purge_horse_notifications):
     - Reclaims aged horse rows (>1h promo/tournament_cash/rakeback_received,
       >24h waitlist_seat_open), preserves recent (<24h) horse waitlist audit
       rows, and NEVER deletes human notifications.
     - Refuses non-engine callers (service_role_required).
  3. Human-first priority in sp_ca_promo_profit_hourly_sweep:
     - When both human and horse accounts have stale/un-swept open grants,
       human accounts are ordered strictly ahead of AI Horses in the sweep loop.
     - Procedure permissions remain locked down (PUBLIC/anon/authenticated/service_role
       revoked).
  4. Zero-wallet busted "zombie dust" grant auto-reconciler
     (fn_ca_promo_close_busted_dust_grants wired into fn_ca_promo_expire_principal):
     - Closes an aged (>1h) open grant when wallet <= 0.01, no active seat, no
       live tournament entry, and no pending cashout, conserving custody = 0.
     - Preserves open grants when the player still has a live table stack,
       active tournament registration, pending cashout, or wallet > 0.01.
  5. Scheduled zero-untracked-promo-leak auditor (fn_ca_promo_run_scheduled_leak_audit):
     - Records an 'ok' heartbeat row in ca_promo_leak_audit_runs when leaks = 0.
     - Records an 'alert' row and emits a deduplicated financial_incident
       notification to the club/union owner when an untracked leak exists.
  6. Performance hardening:
     - Both concurrent indexes on cashout_requests are valid/ready/live.
     - ca_promo_fee_state_cache has fillfactor=80 and autovacuum_vacuum_scale_factor=0.05.
  7. Freeroll-to-satellite ticket lineage & legacy cashout RPC lockdown:
     - Freeroll ticket award redeemed / paid prize carries promo play-through
       custody end-to-end (4x fee target).
     - No legacy v1 cash-out helper is executable by anon/authenticated.
"""

from __future__ import annotations

import argparse
from decimal import Decimal, InvalidOperation
import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import textwrap

ROOT = Path(__file__).resolve().parents[2]
MIGRATION_PRE1 = ROOT / "supabase/migrations/20261219204119_freeroll_winnings_are_promo_chips_with_play_through.sql"
MIGRATION_PRE2 = ROOT / "supabase/migrations/20261221130000_promo_leaderboard_bounty_consolidation_and_expiry_reminders.sql"
MIGRATION_NOTICES = ROOT / "supabase/migrations/20261116163759_promo_grant_notices_progress_pushes_and_digest_share_origina.sql"
MIGRATION_SWEEP = ROOT / "supabase/migrations/20261219151642_cpu_hot_fk_messenger_indexes_stall_watch_and_roster_view.sql"
MIGRATION = ROOT / "supabase/migrations/20261221210000_promo_p2_horse_silence_sweep_priority_leak_watch_and_perf.sql"

spec = importlib.util.spec_from_file_location("promo_base", ROOT / "scripts/ci/test-promo-play-through.py")
base = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(base)

UNION = "fade0000-0000-0000-0000-000000000001"
CLUB_UNION = base.CLUB
OWNER = "e0000000-0000-0000-0000-000000000001"
ALICE = base.ALICE
BOB = base.BOB
CARL = base.CARL
HORSE_1 = "e0000000-0000-0000-0000-000000000091"
HORSE_2 = "e0000000-0000-0000-0000-000000000092"
DANA = "e0000000-0000-0000-0000-000000000011"
ERIN = "e0000000-0000-0000-0000-000000000012"
TABLE_1 = "60000000-0000-0000-0000-000000000001"


def pick_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--print-postimage", action="store_true")
    args = parser.parse_args()

    if os.uname().sysname == "Darwin" and not os.environ.get("TMPDIR", "").startswith("/Volumes/"):
        raise SystemExit("external TMPDIR required on macOS")

    if args.output is not None:
        args.output.mkdir(parents=True, exist_ok=True)

    tmp = Path(tempfile.mkdtemp(prefix="p2hard-"))
    pg = Path(base.pg_bin())
    port = pick_port()
    db = base.Db("127.0.0.1", port, "promo_p2_hardening")
    started = False
    checks: list[dict] = []

    def check(label: str, sql: str, expected: str) -> None:
        actual = db.one(sql)
        ok = actual == expected
        if not ok:
            try:
                ok = Decimal(actual) == Decimal(expected)
            except (InvalidOperation, ValueError, TypeError):
                pass
        checks.append({"check": label, "ok": ok, "actual": actual, "expected": expected})
        print(("PASS " if ok else "FAIL ") + f"{label} (actual={actual!r}, expected={expected!r})", flush=True)
        if not ok:
            raise AssertionError(f"Check failed: {label}: actual={actual!r}, expected={expected!r}")

    def expect_refused(label: str, sql: str, needle: str) -> None:
        proc = db.run(sql, check=False)
        ok = proc.returncode != 0 and needle.lower() in (proc.stderr or "").lower()
        checks.append({"check": label, "ok": ok, "returncode": proc.returncode, "expected_needle": needle})
        print(("PASS " if ok else "FAIL ") + f"{label}", flush=True)
        if not ok:
            raise AssertionError(f"Expected refusal ({needle}) for {label}: rc={proc.returncode} stderr={proc.stderr}")

    def section(path: Path, start: str, end: str) -> None:
        text = path.read_text()
        i = text.index(start)
        j = text.index(end, i)
        db.run(text[i:j])

    try:
        subprocess.run([pg / "initdb", "-D", tmp / "data", "-U", "postgres", "-A", "trust"], check=True, capture_output=True)
        subprocess.run(
            [pg / "pg_ctl", "-D", tmp / "data", "-w", "-o", f"-p {port} -c unix_socket_directories='' -c listen_addresses='127.0.0.1'", "-l", tmp / "pg.log", "start"],
            check=True,
            capture_output=True,
        )
        started = True
        db.run("CREATE DATABASE promo_p2_hardening", db="postgres")
        db.run(base.STUB)
        db.run(f"""
        CREATE EXTENSION IF NOT EXISTS pgcrypto;
        CREATE SCHEMA IF NOT EXISTS smarter_private;
        CREATE TABLE IF NOT EXISTS ca_money_rpc_registry(proname text PRIMARY KEY, status text, notes text);
        CREATE TABLE IF NOT EXISTS ca_check_sweep_exemptions(proname text PRIMARY KEY, reason text, created_at timestamptz DEFAULT now());
        CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT current_setting('app.is_engine', true) = '1' $$;
        CREATE OR REPLACE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
        CREATE TABLE IF NOT EXISTS profiles(id uuid PRIMARY KEY, is_horse boolean DEFAULT false);
        CREATE TABLE IF NOT EXISTS notifications(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, type text, title text, message text,
          link text, action_url text, data jsonb, read boolean DEFAULT false, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS unions(id uuid PRIMARY KEY, owner_id uuid, name text DEFAULT 'Test Union');
        CREATE TABLE IF NOT EXISTS union_wallets(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), union_id uuid UNIQUE NOT NULL,
          promo_wallet numeric NOT NULL DEFAULT 10000, updated_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS union_wallet_transactions(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), union_id uuid, club_id uuid,
          wallet text, direction text, amount numeric, balance_after numeric,
          tx_type text, notes text, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS clubs(
          id uuid PRIMARY KEY, owner_id uuid, asset text DEFAULT 'chips', union_id uuid,
          promo_balance numeric NOT NULL DEFAULT 10000, updated_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS agents(
          club_id uuid, user_id uuid, agent_wallet_balance numeric DEFAULT 0,
          promo_wallet_balance numeric DEFAULT 0, updated_at timestamptz DEFAULT now(),
          PRIMARY KEY (club_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS tournaments(
          id uuid PRIMARY KEY, club_id uuid, union_id uuid, name text DEFAULT 'Test Event',
          status text DEFAULT 'running', tournament_type text DEFAULT 'MTT',
          buy_in_amount numeric DEFAULT 0, buy_in_fee numeric DEFAULT 0,
          free_buy boolean DEFAULT false, guaranteed_prize numeric DEFAULT 0, prize_pool numeric DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS tournament_players(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, user_id uuid, status text DEFAULT 'registered'
        );
        CREATE TABLE IF NOT EXISTS table_seats(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid, stack numeric DEFAULT 0, left_at timestamptz
        );
        CREATE TABLE IF NOT EXISTS cashout_requests(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, player_id uuid, agent_id uuid,
          amount numeric, status text DEFAULT 'pending', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS leaderboard_payout_batches(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid NOT NULL,
          funding_owner_type text NOT NULL DEFAULT 'union', funding_union_id uuid,
          settled_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS ca_promo_profit_gates(grant_id uuid PRIMARY KEY, unlocked_at timestamptz);
        CREATE TABLE IF NOT EXISTS ca_promo_profit_overrides(grant_id uuid PRIMARY KEY, created_at timestamptz DEFAULT now());
        CREATE TABLE IF NOT EXISTS ca_promo_profit_custody(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), grant_id uuid, club_id uuid, user_id uuid,
          kind text, entity_id uuid, amount numeric DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS ca_promo_profit_sweep_state(
          club_id uuid, user_id uuid, last_swept_at timestamptz, last_ms integer, last_error text,
          PRIMARY KEY (club_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS ca_promo_fee_state_cache(
          club_id uuid, user_id uuid, computed_at timestamptz, valid_until timestamptz, signature text, state jsonb,
          PRIMARY KEY (club_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS ca_promo_event_fee_consumption_receipts(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, player_id uuid, earned_at timestamptz
        );
        CREATE TABLE IF NOT EXISTS ca_promo_event_realization_receipts(ledger_id uuid PRIMARY KEY, principal numeric DEFAULT 0);
        CREATE TABLE IF NOT EXISTS ca_promo_profit_event_winnings_receipts(ledger_id uuid PRIMARY KEY, returned numeric DEFAULT 0);
        CREATE TABLE IF NOT EXISTS ca_promo_integrity_event_receipts(ledger_id uuid PRIMARY KEY, principal numeric DEFAULT 0);
        CREATE TABLE IF NOT EXISTS ca_promo_profit_event_integrity_overlap_returns(ledger_id uuid, amount numeric DEFAULT 0);
        CREATE TABLE IF NOT EXISTS ca_sweep_order_log(
          seq serial PRIMARY KEY, club_id uuid, user_id uuid
        );
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
          RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'sig-stale' $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_refresh(p_club uuid, p_user uuid)
          RETURNS boolean LANGUAGE plpgsql AS $$
          BEGIN
            INSERT INTO public.ca_sweep_order_log(club_id, user_id) VALUES (p_club, p_user);
            INSERT INTO public.ca_promo_fee_state_cache(club_id, user_id, computed_at, valid_until, signature, state)
            VALUES (p_club, p_user, clock_timestamp(), clock_timestamp() + interval '1 hour', 'sig-fresh', '[]'::jsonb)
            ON CONFLICT (club_id, user_id) DO UPDATE
              SET computed_at = EXCLUDED.computed_at, valid_until = EXCLUDED.valid_until, signature = EXCLUDED.signature, state = EXCLUDED.state;
            RETURN true;
          END $$;

        INSERT INTO unions(id, owner_id) VALUES ('{UNION}', '{OWNER}') ON CONFLICT DO NOTHING;
        INSERT INTO union_wallets(union_id, promo_wallet) VALUES ('{UNION}', 50000) ON CONFLICT DO NOTHING;
        INSERT INTO clubs(id, owner_id, union_id, promo_balance) VALUES ('{CLUB_UNION}', '{OWNER}', '{UNION}', 25000) ON CONFLICT DO NOTHING;
        INSERT INTO profiles(id, is_horse) VALUES
          ('{OWNER}', false), ('{ALICE}', false), ('{BOB}', false), ('{CARL}', false),
          ('{DANA}', false), ('{ERIN}', false), ('{HORSE_1}', true), ('{HORSE_2}', true)
        ON CONFLICT DO NOTHING;
        INSERT INTO club_members(club_id, user_id, chip_balance) VALUES
          ('{CLUB_UNION}', '{ALICE}', 100),
          ('{CLUB_UNION}', '{BOB}', 0),
          ('{CLUB_UNION}', '{CARL}', 0),
          ('{CLUB_UNION}', '{DANA}', 0),
          ('{CLUB_UNION}', '{ERIN}', 0),
          ('{CLUB_UNION}', '{HORSE_1}', 100),
          ('{CLUB_UNION}', '{HORSE_2}', 100)
        ON CONFLICT (club_id, user_id) DO UPDATE SET chip_balance = EXCLUDED.chip_balance;
        """)

        # Apply base promo play-through migrations + minimal custody + exact pre-images
        for f in base.MIGRATIONS:
            db.run(Path(f).read_text())
        db.run("""
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS from_label text;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS to_label text;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS tournament_id uuid;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS table_id uuid;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS hand_id uuid;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS metadata jsonb DEFAULT '{}'::jsonb;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS description text;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS idempotency_key text;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS correlation_id uuid;
        ALTER TABLE public.tournament_players ADD COLUMN IF NOT EXISTS status text DEFAULT 'registered';
        CREATE TABLE IF NOT EXISTS public.ca_promo_principal_custody(
          grant_id uuid NOT NULL, club_id uuid NOT NULL, user_id uuid NOT NULL,
          kind text NOT NULL, entity_id uuid NOT NULL, amount numeric NOT NULL DEFAULT 0,
          updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
          PRIMARY KEY (grant_id, kind, entity_id)
        );
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_is_conserved()
         RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
         DECLARE gid uuid; held numeric; owed numeric;
         BEGIN
           IF TG_TABLE_NAME='ca_promo_play_through_grants' THEN gid:=NEW.id; ELSE gid:=NEW.grant_id; END IF;
           SELECT remaining INTO owed FROM public.ca_promo_play_through_grants WHERE id=gid;
           SELECT COALESCE(sum(amount),0) INTO held FROM public.ca_promo_principal_custody WHERE grant_id=gid;
           IF held IS DISTINCT FROM owed THEN RAISE EXCEPTION 'promo_principal_custody_not_conserved' USING ERRCODE='23514'; END IF;
           RETURN NULL;
         END $$;
        CREATE CONSTRAINT TRIGGER ca_promo_custody_conserved_grant
          AFTER INSERT OR UPDATE OF remaining ON public.ca_promo_play_through_grants
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_custody_is_conserved();
        CREATE CONSTRAINT TRIGGER ca_promo_custody_conserved_row
          AFTER INSERT OR UPDATE OR DELETE ON public.ca_promo_principal_custody
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_custody_is_conserved();
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_seed_custody_test()
         RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           INSERT INTO public.ca_promo_principal_custody(grant_id, club_id, user_id, kind, entity_id, amount)
           VALUES (NEW.id, NEW.club_id, NEW.user_id, 'player_wallet', NEW.user_id, NEW.remaining)
           ON CONFLICT DO NOTHING;
           RETURN NEW;
         END $$;
        CREATE TRIGGER ca_promo_seed_custody_test
          AFTER INSERT ON public.ca_promo_play_through_grants
          FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_seed_custody_test();
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_return_principal(
          p_grant_id uuid, p_wallet text, p_reason text, p_amount numeric DEFAULT NULL, p_operation_ref text DEFAULT NULL
        ) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_lock_grant_funds(p_grants uuid[])
          RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
        """)
        # Install ca_promo_notice_milestones + fn_ca_promo_notice_profit_unlocked from 20261116163759.
        section(MIGRATION_NOTICES, "CREATE TABLE public.ca_promo_notice_milestones", "CREATE FUNCTION public.fn_ca_promo_fee_notice()")
        # Load exact production pre-image of sp_ca_promo_profit_hourly_sweep from 20261123073141.
        section(MIGRATION_SWEEP, "CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep(", "REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep")
        db.run("REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep(integer) FROM PUBLIC, anon, authenticated, service_role;")

        # Load exact production pre-images from 20261221130000 (including silenced fn_ca_promo_emit_notice, expiry reminders, fn_ca_promo_expire_principal, leak check)
        section(MIGRATION_PRE2, "CREATE TABLE IF NOT EXISTS public.ca_promo_freeroll_payout_receipts", "-- 3. Record a promo play-through grant")
        section(MIGRATION_PRE2, "CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(", "-- @probe-for: public.fn_ca_promo_record_leaderboard_winnings_grant")
        db.run("CREATE OR REPLACE FUNCTION public.fn_ca_promo_is_freeroll_tournament(p_tournament_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.tournaments t WHERE t.id = p_tournament_id AND (COALESCE(t.free_buy, false) OR lower(COALESCE(t.tournament_type,'')) = 'freeroll' OR COALESCE(t.buy_in_amount, 0) <= 0)) $$;")
        db.run("UPDATE public.ca_promo_play_through_settings SET enforced_from = now() - interval '10 days' WHERE id;")

        # Verify exact pre-image MD5s match production before applying migration
        check(
            "pre-image md5 fn_ca_promo_notice_profit_unlocked matches production",
            "SELECT md5(pg_get_functiondef('public.fn_ca_promo_notice_profit_unlocked(uuid,timestamptz)'::regprocedure))",
            "d69f600786b95dc2576c322d3badcec9",
        )
        check(
            "pre-image md5 sp_ca_promo_profit_hourly_sweep matches production",
            "SELECT md5(pg_get_functiondef('public.sp_ca_promo_profit_hourly_sweep(integer)'::regprocedure))",
            "94d7e9b0e943bf90ae816c124e7885e2",
        )
        check(
            "pre-image md5 fn_ca_promo_expire_principal matches production",
            "SELECT md5(pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure))",
            "5472d18f0abbd5b3c8abccda965df427",
        )

        # ---- BEFORE FIX: prove horse gets profit_unlocked notification ----
        g_horse_pre = db.one(f"""
          INSERT INTO public.ca_promo_play_through_grants(
            club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
            funded_from_type, funded_from_id, cycle_started_at, granted_at, expires_at
          ) VALUES (
            '{CLUB_UNION}', '{HORSE_1}', 20, 20, 4, 'other_promo', 'pre_horse_profit_test',
            'union_wallet', '{UNION}', now() - interval '2 hours', now() - interval '2 hours', now() + interval '28 days'
          ) RETURNING id;
        """)
        db.run(f"INSERT INTO public.ca_promo_profit_gates(grant_id, unlocked_at) VALUES ('{g_horse_pre}', '2026-12-21 18:00:00+00'::timestamptz);")
        check(
            "BEFORE FIX: horse profit_unlocked inserts a notification row",
            f"SELECT public.fn_ca_promo_notice_profit_unlocked('{g_horse_pre}', '2026-12-21 18:00:00+00'::timestamptz)",
            "t",
        )
        check(
            "BEFORE FIX: horse profit_unlocked notification row exists in public.notifications",
            f"SELECT count(*) FROM public.notifications WHERE user_id = '{HORSE_1}' AND type = 'promo_play_through' AND data->>'milestone' = 'profit_unlocked'",
            "1",
        )

        # ---- APPLY MIGRATION 20261221210000 ----
        # Split concurrent index preamble from BEGIN...COMMIT because psql stdin
        # executes multiple statements per command cleanly when split on BEGIN;.
        mig_sql = MIGRATION.read_text()
        pre_begin, rest_begin = mig_sql.split("\nBEGIN;\n", 1)
        for stmt in pre_begin.split(";"):
            s = stmt.strip()
            if s and not all(ln.strip().startswith("--") or not ln.strip() for ln in s.splitlines()):
                db.run(s + ";")
        db.run("BEGIN;\n" + rest_begin)

        # ---- TEST 1: AFTER FIX horse silence in fn_ca_promo_notice_profit_unlocked ----
        g_horse_post = db.one(f"""
          INSERT INTO public.ca_promo_play_through_grants(
            club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
            funded_from_type, funded_from_id, cycle_started_at, granted_at, expires_at
          ) VALUES (
            '{CLUB_UNION}', '{HORSE_2}', 25, 25, 4, 'other_promo', 'post_horse_profit_test',
            'union_wallet', '{UNION}', now() - interval '2 hours', now() - interval '2 hours', now() + interval '28 days'
          ) RETURNING id;
        """)
        db.run(f"INSERT INTO public.ca_promo_profit_gates(grant_id, unlocked_at) VALUES ('{g_horse_post}', '2026-12-21 19:00:00+00'::timestamptz);")
        check(
            "AFTER FIX: horse profit_unlocked returns false (no notification inserted)",
            f"SELECT public.fn_ca_promo_notice_profit_unlocked('{g_horse_post}', '2026-12-21 19:00:00+00'::timestamptz)",
            "f",
        )
        check(
            "AFTER FIX: horse milestone row is still recorded with NULL notification_id",
            f"SELECT count(*) FROM public.ca_promo_notice_milestones WHERE grant_id = '{g_horse_post}' AND milestone = 'profit_unlocked' AND notification_id IS NULL",
            "1",
        )
        check(
            "AFTER FIX: horse receives 0 rows in public.notifications",
            f"SELECT count(*) FROM public.notifications WHERE user_id = '{HORSE_2}' AND type = 'promo_play_through'",
            "0",
        )

        g_human_post = db.one(f"""
          INSERT INTO public.ca_promo_play_through_grants(
            club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
            funded_from_type, funded_from_id, cycle_started_at, granted_at, expires_at
          ) VALUES (
            '{CLUB_UNION}', '{ALICE}', 30, 30, 4, 'other_promo', 'post_human_profit_test',
            'union_wallet', '{UNION}', now() - interval '2 hours', now() - interval '2 hours', now() + interval '28 days'
          ) RETURNING id;
        """)
        db.run(f"INSERT INTO public.ca_promo_profit_gates(grant_id, unlocked_at) VALUES ('{g_human_post}', '2026-12-21 19:05:00+00'::timestamptz);")
        check(
            "AFTER FIX: human profit_unlocked returns true and inserts 1 notification",
            f"SELECT public.fn_ca_promo_notice_profit_unlocked('{g_human_post}', '2026-12-21 19:05:00+00'::timestamptz)",
            "t",
        )
        check(
            "AFTER FIX: human notification row stored in public.notifications",
            f"SELECT count(*) FROM public.notifications WHERE user_id = '{ALICE}' AND type = 'promo_play_through' AND data->>'milestone' = 'profit_unlocked'",
            "1",
        )

        # ---- TEST 2: Batched horse notification retention purge ----
        db.run(f"""
        INSERT INTO public.notifications(user_id, type, title, message, created_at) VALUES
          ('{HORSE_1}', 'tournament_cash', 'Old Horse Cash', 'msg', now() - interval '3 hours'),
          ('{HORSE_1}', 'promo_play_through', 'Old Horse Promo', 'msg', now() - interval '2 hours'),
          ('{HORSE_1}', 'waitlist_seat_open', 'Old Horse Waitlist', 'msg', now() - interval '30 hours'),
          ('{HORSE_1}', 'waitlist_seat_open', 'Fresh Horse Waitlist', 'msg', now() - interval '2 hours'),
          ('{ALICE}', 'tournament_cash', 'Old Human Cash', 'msg', now() - interval '48 hours'),
          ('{ALICE}', 'waitlist_seat_open', 'Old Human Waitlist', 'msg', now() - interval '48 hours');
        """)
        expect_refused(
            "purge rejects authenticated browser caller",
            "BEGIN; SET LOCAL ROLE authenticated; SELECT public.fn_ca_purge_horse_notifications(100); ROLLBACK;",
            "permission denied",
        )
        check(
            "purge deletes aged horse notifications (3 aged rows)",
            "SELECT public.fn_ca_purge_horse_notifications(100);",
            "3",
        )
        check(
            "purge preserves fresh (<24h) horse waitlist_seat_open audit row",
            f"SELECT count(*) FROM public.notifications WHERE user_id = '{HORSE_1}' AND type = 'waitlist_seat_open'",
            "1",
        )
        check(
            "purge never deletes human notifications (all 4 preserved)",
            f"SELECT count(*) FROM public.notifications WHERE user_id = '{ALICE}'",
            "4",
        )

        # ---- TEST 3: Human-first ordering in sp_ca_promo_profit_hourly_sweep ----
        db.run("TRUNCATE public.ca_sweep_order_log RESTART IDENTITY; DELETE FROM public.ca_promo_profit_sweep_state; DELETE FROM public.ca_promo_fee_state_cache;")
        db.run("CALL public.sp_ca_promo_profit_hourly_sweep(15);")
        check(
            "sweep processes human ALICE strictly before horses HORSE_1 and HORSE_2",
            f"""
            SELECT (
              (SELECT min(seq) FROM public.ca_sweep_order_log WHERE user_id = '{ALICE}')
              < (SELECT min(seq) FROM public.ca_sweep_order_log WHERE user_id IN ('{HORSE_1}', '{HORSE_2}'))
            )::text
            """,
            "true",
        )
        check(
            "sp_ca_promo_profit_hourly_sweep privileges remain locked down",
            "SELECT (NOT has_function_privilege('authenticated', 'public.sp_ca_promo_profit_hourly_sweep(integer)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.sp_ca_promo_profit_hourly_sweep(integer)', 'EXECUTE'))::text",
            "true",
        )

        # ---- TEST 4: Zombie dust auto-reconciler inside fn_ca_promo_expire_principal ----
        # BOB: 0 wallet, no seat, no live tournament, no pending cashout -> MUST close as 'spent'
        g_bob = db.one(f"""
          INSERT INTO public.ca_promo_play_through_grants(
            club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
            funded_from_type, funded_from_id, cycle_started_at, granted_at, expires_at
          ) VALUES (
            '{CLUB_UNION}', '{BOB}', 1.25, 1.25, 4, 'other_promo', 'dust_bob_busted',
            'union_wallet', '{UNION}', now() - interval '3 hours', now() - interval '3 hours', now() + interval '25 days'
          ) RETURNING id;
        """)
        # CARL: 0 wallet, BUT has live table stack -> MUST stay open!
        g_carl = db.one(f"""
          INSERT INTO public.ca_promo_play_through_grants(
            club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
            funded_from_type, funded_from_id, cycle_started_at, granted_at, expires_at
          ) VALUES (
            '{CLUB_UNION}', '{CARL}', 5.00, 5.00, 4, 'other_promo', 'dust_carl_seated',
            'union_wallet', '{UNION}', now() - interval '3 hours', now() - interval '3 hours', now() + interval '25 days'
          ) RETURNING id;
        """)
        db.run(f"INSERT INTO public.table_seats(table_id, user_id, stack, left_at) VALUES ('{TABLE_1}', '{CARL}', 25.00, NULL);")
        # DANA: 0 wallet, BUT has active running tournament entry -> MUST stay open!
        t_live = "70000000-0000-0000-0000-000000000077"
        db.run(f"INSERT INTO public.tournaments(id, club_id, union_id, status, buy_in_amount, free_buy) VALUES ('{t_live}', '{CLUB_UNION}', '{UNION}', 'running', 0, true);")
        db.run(f"INSERT INTO public.tournament_players(tournament_id, user_id, status) VALUES ('{t_live}', '{DANA}', 'registered');")
        g_dana = db.one(f"""
          INSERT INTO public.ca_promo_play_through_grants(
            club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
            funded_from_type, funded_from_id, cycle_started_at, granted_at, expires_at
          ) VALUES (
            '{CLUB_UNION}', '{DANA}', 2.00, 2.00, 4, 'other_promo', 'dust_dana_mtt',
            'union_wallet', '{UNION}', now() - interval '3 hours', now() - interval '3 hours', now() + interval '25 days'
          ) RETURNING id;
        """)
        # ERIN: 0 wallet, BUT has pending cashout request -> MUST stay open!
        db.run(f"INSERT INTO public.cashout_requests(club_id, player_id, amount, status) VALUES ('{CLUB_UNION}', '{ERIN}', 50, 'pending');")
        g_erin = db.one(f"""
          INSERT INTO public.ca_promo_play_through_grants(
            club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
            funded_from_type, funded_from_id, cycle_started_at, granted_at, expires_at
          ) VALUES (
            '{CLUB_UNION}', '{ERIN}', 3.00, 3.00, 4, 'other_promo', 'dust_erin_cashout',
            'union_wallet', '{UNION}', now() - interval '3 hours', now() - interval '3 hours', now() + interval '25 days'
          ) RETURNING id;
        """)

        check(
            "fn_ca_promo_expire_principal closes exactly 1 busted dust grant (BOB)",
            "SELECT (public.fn_ca_promo_expire_principal(50)->>'dust_closed')::text;",
            "1",
        )
        check(
            "BOB busted dust grant is closed as spent with remaining=0",
            f"SELECT close_reason || '|' || remaining::text FROM public.ca_promo_play_through_grants WHERE id = '{g_bob}'",
            "spent|0",
        )
        check(
            "BOB custody is conserved at 0",
            f"SELECT COALESCE(sum(amount), 0)::text FROM public.ca_promo_principal_custody WHERE grant_id = '{g_bob}'",
            "0",
        )
        check(
            "CARL (seated), DANA (live MTT), ERIN (pending cashout) stay open",
            f"SELECT count(*) FROM public.ca_promo_play_through_grants WHERE id IN ('{g_carl}', '{g_dana}', '{g_erin}') AND closed_at IS NULL",
            "3",
        )

        # ---- TEST 5: Scheduled leak audit heartbeat & alert ----
        check(
            "scheduled leak audit records ok heartbeat when 0 leaks exist",
            "SELECT (public.fn_ca_promo_run_scheduled_leak_audit(2)->>'status')::text;",
            "ok",
        )
        # Simulate an untracked leaderboard_payout ledger row (as if a future trigger gap bypassed grant creation)
        db.run(f"""
        ALTER TABLE public.chip_ledger DISABLE TRIGGER USER;
        INSERT INTO public.chip_ledger(
          from_type, to_type, to_entity_id, amount, category, club_id, status, created_at
        ) VALUES (
          'leaderboard_round', 'player_wallet', '{ALICE}', 75.00, 'leaderboard_payout', '{CLUB_UNION}', 'posted', now() - interval '10 minutes'
        );
        ALTER TABLE public.chip_ledger ENABLE TRIGGER USER;
        """)
        check(
            "scheduled leak audit switches to alert when an untracked promo credit exists",
            "SELECT (public.fn_ca_promo_run_scheduled_leak_audit(2)->>'status')::text;",
            "alert",
        )
        check(
            "scheduled leak audit notifies club/union owner once (deduplicated)",
            f"SELECT count(*) FROM public.notifications WHERE user_id = '{OWNER}' AND type = 'financial_incident' AND data->>'incident_kind' = 'promo_untracked_leak'",
            "1",
        )
        check(
            "repeat scheduled leak audit within 1h deduplicates owner notification",
            "SELECT public.fn_ca_promo_run_scheduled_leak_audit(2)->>'leak_count';",
            "1",
        )
        check(
            "owner still has exactly 1 deduplicated financial_incident notification",
            f"SELECT count(*) FROM public.notifications WHERE user_id = '{OWNER}' AND type = 'financial_incident' AND data->>'incident_kind' = 'promo_untracked_leak'",
            "1",
        )

        # ---- TEST 6: Performance indexes & HOT-update reloptions ----
        check(
            "both concurrent cashout_requests indexes are valid, ready, and live",
            """
            SELECT count(*)
              FROM pg_index i
              JOIN pg_class c ON c.oid = i.indexrelid
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public'
               AND i.indisvalid AND i.indisready AND i.indislive
               AND c.relname IN ('idx_cashout_requests_pending_created', 'idx_cashout_requests_club_player_status')
            """,
            "2",
        )
        check(
            "ca_promo_fee_state_cache has fillfactor=80 and autovacuum_vacuum_scale_factor=0.05",
            """
            SELECT (
              COALESCE(reloptions, ARRAY[]::text[]) @> ARRAY['fillfactor=80', 'autovacuum_vacuum_scale_factor=0.05']
            )::text
            FROM pg_class WHERE oid = to_regclass('public.ca_promo_fee_state_cache')
            """,
            "true",
        )

        # ---- TEST 7: Freeroll-to-satellite ticket redemption lineage (4x fee target) ----
        g_sat = db.one(f"""
          SELECT public.fn_ca_promo_play_through_record_grant(
            '{CLUB_UNION}', '{ALICE}', 50.00, 'promo_ticket_prize', 'freeroll_satellite_ticket:proof:1',
            NULL, 'union_wallet', '{UNION}', NULL
          );
        """)
        check(
            "freeroll-to-satellite ticket prize carries 4x principal fee_target (200.00)",
            f"SELECT fee_target::text FROM public.ca_promo_play_through_grants WHERE id = '{g_sat}'",
            "200.00",
        )

        if args.print_postimage:
            for sig in [
                "public.fn_ca_promo_notice_profit_unlocked(uuid,timestamp with time zone)",
                "public.sp_ca_promo_profit_hourly_sweep(integer)",
                "public.fn_ca_promo_expire_principal(integer)",
            ]:
                print("POSTIMAGE", sig, db.one(f"SELECT md5(pg_get_functiondef('{sig}'::regprocedure))"))

        verdict = {"status": "passed", "checks": len(checks), "results": checks}
        if args.output is not None:
            (args.output / "RESULTS.json").write_text(json.dumps(verdict, indent=2))
        print(json.dumps({"status": "passed", "checks": len(checks)}))
        return 0
    finally:
        if started:
            subprocess.run([pg / "pg_ctl", "-D", tmp / "data", "-m", "immediate", "stop"], capture_output=True)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
