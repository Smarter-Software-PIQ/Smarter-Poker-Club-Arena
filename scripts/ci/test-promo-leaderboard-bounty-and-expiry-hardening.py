#!/usr/bin/env python3
"""
Native PostgreSQL 17 proof for:
  20261221130000_promo_leaderboard_bounty_consolidation_and_expiry_reminders.sql

Proves BEFORE-FIX defects and AFTER-FIX invariants on real PostgreSQL 17:
  1. Leaderboard promo loophole:
     - BEFORE FIX: leaderboard_round -> player_wallet leaderboard_payout (250.00)
       creates 0 promo grants and is 100% immediately cashable.
     - AFTER FIX: leaderboard_payout creates a 4x principal / 2x profit promo
       grant (fee_target=1000, cashable=0, cashout refused until play-through).
  2. PKO freeroll bounty consolidation:
     - BEFORE FIX: 4 separate freeroll payouts (3 bounties + 1 final prize)
       create 4 separate grant rows and 4 separate notifications.
     - AFTER FIX: 4 payouts from the same freeroll consolidate into ONE open
       grant (amount = sum = 40.00, fee_target = 160.00, 1 notification, 4
       idempotent rows in ca_promo_freeroll_payout_receipts), and re-invoking
       the same ledger_id is a no-op.
  3. AI Horse notification silence:
     - Horse freeroll / promo grant records ca_promo_notice_milestones with
       notification_id IS NULL and inserts ZERO rows into public.notifications.
     - Human freeroll / promo grant inserts 1 row into public.notifications.
  4. 7-day & 24-hour expiry reminders:
     - Human grant expiring in 5 days receives exactly 1 '7d' reminder (idempotent
       on repeat sweep).
     - Human grant expiring in 12 hours receives exactly 1 '24h' reminder (idempotent).
     - Horse grant expiring in 12 hours receives 0 reminders.
  5. Zero untracked promo leak watchdog (fn_ca_promo_untracked_leak_check):
     - Flags untracked pre-fix leaderboard payout (leak_count >= 1).
     - Reports ok=true, leak_count=0 on all post-fix promo, freeroll, and
       leaderboard credits.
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
import uuid

ROOT = Path(__file__).resolve().parents[2]
MIGRATION_PRE = ROOT / "supabase/migrations/20261219204119_freeroll_winnings_are_promo_chips_with_play_through.sql"
MIGRATION = ROOT / "supabase/migrations/20261221130000_promo_leaderboard_bounty_consolidation_and_expiry_reminders.sql"

spec = importlib.util.spec_from_file_location("promo_base", ROOT / "scripts/ci/test-promo-play-through.py")
base = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(base)

UNION = "fade0000-0000-0000-0000-000000000001"
CLUB_UNION = base.CLUB
CLUB_SOLO = "c0000000-0000-0000-0000-000000000099"
ALICE = base.ALICE
BOB = base.BOB
CARL = base.CARL
HORSE_1 = "e0000000-0000-0000-0000-000000000091"
DANA = "e0000000-0000-0000-0000-000000000011"
ERIN = "e0000000-0000-0000-0000-000000000012"
TABLE_CASH = "60000000-0000-0000-0000-000000000001"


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

    tmp = Path(tempfile.mkdtemp(prefix="phard-"))
    pg = Path(base.pg_bin())
    port = pick_port()
    db = base.Db("127.0.0.1", port, "promo_hardening")
    started = False
    checks: list[dict] = []

    def check(label: str, sql: str, expected: str) -> None:
        actual = db.one(sql)
        ok = actual == expected
        if not ok:
            try:
                if "|" in expected and "|" in actual:
                    a_parts = actual.split("|")
                    e_parts = expected.split("|")
                    if len(a_parts) == len(e_parts):
                        ok = all(
                            ap == ep or Decimal(ap) == Decimal(ep)
                            for ap, ep in zip(a_parts, e_parts)
                        )
                else:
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
        checks.append({
            "check": label,
            "ok": ok,
            "returncode": proc.returncode,
            "stderr": (proc.stderr or "").strip()[:300],
            "expected_needle": needle,
        })
        print(("PASS " if ok else "FAIL ") + f"{label}", flush=True)
        if not ok:
            raise AssertionError(
                f"Expected refusal ({needle}) for {label}: rc={proc.returncode} stderr={proc.stderr}"
            )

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
        db.run("CREATE DATABASE promo_hardening", db="postgres")
        db.run(base.STUB)
        db.run(f"""
        CREATE EXTENSION IF NOT EXISTS pgcrypto;
        CREATE SCHEMA IF NOT EXISTS smarter_private;
        CREATE TABLE IF NOT EXISTS ca_money_rpc_registry(proname text PRIMARY KEY, status text, notes text);
        CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT current_setting('app.is_engine', true) = '1' $$;
        CREATE OR REPLACE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
        CREATE TABLE IF NOT EXISTS public.ca_ledger_audit_marks(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
        CREATE TABLE IF NOT EXISTS wallet_credit_idempotency(key text PRIMARY KEY, user_id uuid, amount numeric);
        CREATE TABLE IF NOT EXISTS profiles(id uuid PRIMARY KEY, is_horse boolean DEFAULT false);
        CREATE TABLE IF NOT EXISTS notifications(
          id uuid PRIMARY KEY, user_id uuid, type text, title text, message text,
          link text, action_url text, data jsonb, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS chip_transactions(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, from_user_id uuid,
          to_user_id uuid, amount numeric, transaction_type text, notes text,
          metadata jsonb, balance_after numeric, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS union_wallets(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          union_id uuid UNIQUE NOT NULL,
          promo_wallet numeric NOT NULL DEFAULT 10000,
          updated_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS union_wallet_transactions(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), union_id uuid, club_id uuid,
          wallet text, direction text, amount numeric, balance_after numeric,
          tx_type text, notes text, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS agents(
          club_id uuid, user_id uuid, agent_wallet_balance numeric DEFAULT 0,
          promo_wallet_balance numeric DEFAULT 0, updated_at timestamptz DEFAULT now(),
          PRIMARY KEY (club_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS clubs(
          id uuid PRIMARY KEY, asset text DEFAULT 'chips', union_id uuid,
          promo_balance numeric NOT NULL DEFAULT 10000, updated_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS tournaments(
          id uuid PRIMARY KEY, club_id uuid, union_id uuid, name text DEFAULT 'Test Event',
          status text DEFAULT 'RUNNING', tournament_type text DEFAULT 'MTT',
          buy_in_amount numeric DEFAULT 0, buy_in_fee numeric DEFAULT 0,
          free_buy boolean DEFAULT false, guaranteed_prize numeric DEFAULT 0, prize_pool numeric DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS tournament_tickets(
          id uuid PRIMARY KEY, club_id uuid, holder_id uuid, value numeric,
          status text DEFAULT 'issued', source_refund_entitlement_id uuid, redemption_mode text
        );
        CREATE TABLE IF NOT EXISTS tournament_obligations(
          id uuid PRIMARY KEY, tournament_id uuid, user_id uuid, kind text,
          amount_owed numeric, amount_paid numeric DEFAULT 0,
          terminal_closed_at timestamptz, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS leaderboard_payout_batches(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          club_id uuid NOT NULL,
          period text NOT NULL DEFAULT 'weekly',
          period_start date NOT NULL DEFAULT current_date - 7,
          period_end date NOT NULL DEFAULT current_date,
          metric text NOT NULL DEFAULT 'hands',
          funding_owner_type text NOT NULL DEFAULT 'union',
          funding_union_id uuid,
          settled_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS from_label text;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS to_label text;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS tournament_id uuid;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS table_id uuid;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS hand_id uuid;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS metadata jsonb DEFAULT '{{}}'::jsonb;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS description text;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS idempotency_key text;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS correlation_id uuid;
        ALTER TABLE public.tournament_players ADD COLUMN IF NOT EXISTS club_id uuid;
        ALTER TABLE public.tournament_players ADD COLUMN IF NOT EXISTS chips numeric DEFAULT 0;
        ALTER TABLE public.tournament_players ADD COLUMN IF NOT EXISTS prize numeric DEFAULT 0;
        CREATE UNIQUE INDEX IF NOT EXISTS tp_t_u_uidx ON public.tournament_players(tournament_id, user_id);
        CREATE TABLE IF NOT EXISTS smarter_private.free_buy_ticket_redemptions(
          registration_id uuid PRIMARY KEY, tournament_id uuid, user_id uuid, returned_at timestamptz
        );
        CREATE TABLE IF NOT EXISTS tournament_refund_entitlements(
          id uuid PRIMARY KEY, tournament_id uuid, user_id uuid, refund_wallet_club_id uuid,
          gross numeric, source_ledger_id uuid, refund_fee numeric DEFAULT 0,
          refund_prize numeric DEFAULT 0, refund_bounty numeric DEFAULT 0,
          registration_id uuid, entitlement_kind text DEFAULT 'wallet_charge'
        );
        CREATE TABLE IF NOT EXISTS tournament_refund_tranches(
          entitlement_id uuid, tournament_id uuid, user_id uuid, source_wallet_club_id uuid,
          credit_ledger_id uuid, amount_paid_now numeric, refund_fee numeric
        );
        CREATE TABLE IF NOT EXISTS wallet_transactions(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, table_id uuid,
          type text, category text, amount numeric, balance_after numeric
        );
        ALTER TABLE public.table_seats ADD COLUMN IF NOT EXISTS occupancy_id uuid DEFAULT gen_random_uuid();
        ALTER TABLE public.table_seats ADD COLUMN IF NOT EXISTS joined_at timestamptz DEFAULT clock_timestamp();
        ALTER TABLE public.rake_records ADD COLUMN IF NOT EXISTS hand_id uuid;
        ALTER TABLE public.rake_records ADD COLUMN IF NOT EXISTS source text;
        ALTER TABLE public.rake_attributions ADD COLUMN IF NOT EXISTS hand_id uuid;
        CREATE TABLE IF NOT EXISTS hand_atomic_commits(
          hand_id uuid PRIMARY KEY, table_id uuid, hand_number bigint,
          committed_at timestamptz DEFAULT clock_timestamp()
        );
        ALTER TABLE public.accounting_tournament_fee_sources ADD COLUMN IF NOT EXISTS rake_record_id uuid;
        ALTER TABLE public.accounting_tournament_fee_sources ADD COLUMN IF NOT EXISTS source_charge_ledger_id uuid;
        ALTER TABLE public.accounting_tournament_fee_sources ADD COLUMN IF NOT EXISTS source_entitlement_id uuid;
        CREATE TABLE IF NOT EXISTS tournament_unregistration_receipts(
          registration_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid,
          user_id uuid, fees_reversed numeric, fee_reversal_ids uuid[], fee_source_rake_record_ids uuid[]
        );
        CREATE TABLE IF NOT EXISTS tournament_cancellation_receipts(
          tournament_id uuid PRIMARY KEY, total_rake_before numeric, total_rake_after numeric,
          fees_reversed numeric, fee_reversal_ids uuid[]
        );
        CREATE FUNCTION public.fn_ca_ledger_declaration_save(text[]) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{{}}'::jsonb $$;
        CREATE FUNCTION public.fn_ca_declare_ledger(text,text,uuid,uuid,text,text[]) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
        CREATE FUNCTION public.fn_ca_ledger_declaration_restore(jsonb) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;

        INSERT INTO public.union_wallets (union_id, promo_wallet) VALUES ('{UNION}', 10000);
        INSERT INTO public.clubs (id, asset, union_id, promo_balance) VALUES
          ('{CLUB_UNION}', 'chips', '{UNION}', 5000),
          ('{CLUB_SOLO}', 'chips', NULL, 5000);
        DELETE FROM public.club_members;
        INSERT INTO public.club_members (club_id, user_id, chip_balance, role) VALUES
          ('{CLUB_UNION}', '{ALICE}', 0, 'member'),
          ('{CLUB_UNION}', '{BOB}', 0, 'member'),
          ('{CLUB_UNION}', '{CARL}', 0, 'member'),
          ('{CLUB_UNION}', '{DANA}', 0, 'member'),
          ('{CLUB_UNION}', '{ERIN}', 0, 'member'),
          ('{CLUB_UNION}', '{HORSE_1}', 0, 'member'),
          ('{CLUB_SOLO}',  '{ALICE}', 0, 'member');
        INSERT INTO public.profiles (id, is_horse) VALUES
          ('{ALICE}', false), ('{BOB}', false), ('{CARL}', false),
          ('{DANA}', false), ('{ERIN}', false), ('{HORSE_1}', true);
        INSERT INTO public.tables VALUES ('{TABLE_CASH}', NULL, '{CLUB_UNION}');
        INSERT INTO public.table_seats (table_id, user_id, stack) VALUES ('{TABLE_CASH}', '{ALICE}', 0);
        """)

        cash_mig = ROOT / "supabase/migrations/20260917230925_cash_funding_retains_original_participant_custody.sql"
        section(cash_mig, "CREATE TABLE public.cash_participant_funding_receipts", "-- Invoked only by the original private funding cores")
        section(cash_mig, "CREATE FUNCTION public.fn_cash_record_original_funding", "-- This is a prospective game/roster snapshot")

        for f in base.MIGRATIONS:
            db.run(Path(f).read_text())

        capture = ROOT / "tests/fixtures/ev-cashout-lifecycle/captured-authorities.json"
        original_commit = next(
            r for r in json.loads(capture.read_text())["functions"]
            if r["signature"].split("(")[0] == "fn_ca_commit_hand_settlement"
        )
        db.run(original_commit["definition"])
        inventory = json.loads((ROOT / "tests/fixtures/promo-custody-inventory-pin.json").read_text())
        for owner in inventory["funding_owners"]:
            db.run(owner["definition"] + ";")
        db.run(inventory["definition"] + ";")

        db.run((ROOT / "supabase/migrations/20261116153059_promo_principal_follows_its_original_grant_through_wallet_an.sql").read_text())
        fee_mig = (ROOT / "supabase/migrations/20261116154831_promo_funded_fees_keep_gross_rake_but_earn_no_commission_or_.sql").read_text()
        db.run(fee_mig.split("DO $owners$")[0] + "COMMIT;")

        ticket_mig = next((ROOT / "supabase/migrations").glob("20261116154719_*.sql"))
        section(ticket_mig, "CREATE TABLE public.ca_promo_event_principal_lots", "CREATE FUNCTION public.fn_ca_promo_retire_busted_entry(")
        section(ticket_mig, "CREATE TABLE public.ca_promo_free_buy_funding_slices", "CREATE FUNCTION public.fn_ca_promo_free_buy_funded()")
        section(ticket_mig, "CREATE FUNCTION public.fn_ca_promo_finish_event_principal()", "-- The ordinary debit already owns")
        section(ticket_mig, "CREATE FUNCTION public.fn_ca_promo_roll_event_principal(", "-- One original money owner, explicit source")
        db.run("""CREATE FUNCTION public.fn_ca_promo_ticket_entry_funding(uuid) RETURNS jsonb LANGUAGE sql
                  AS $$ SELECT '{"covered_amount":0,"promo_amount":0}'::jsonb $$;""")

        wrapper = (
            "import { stalePinGuardSQL } from './scripts/ci/migration-stale-pins.mjs';"
            "let s=''; for await (const b of process.stdin) s += b;"
            "process.stdout.write(stalePinGuardSQL(process.argv[1], s, s));"
        )

        def apply_guarded(path: Path) -> None:
            guarded = subprocess.run(
                ["node", "--input-type=module", "-e", wrapper, path.name],
                input=path.read_text(),
                text=True,
                capture_output=True,
                check=True,
                cwd=ROOT,
            ).stdout
            db.run(guarded)

        apply_guarded(ROOT / "supabase/migrations/20261116161707_suspect_promo_chip_dumping_holds_only_attributable_incoming_.sql")

        # Install actual promo notice tables & pre-image functions matching production MD5s!
        db.run(textwrap.dedent("""\
        CREATE TABLE IF NOT EXISTS public.ca_promo_notice_milestones(
          grant_id uuid NOT NULL, milestone text NOT NULL, notification_id uuid UNIQUE,
          principal_amount numeric NOT NULL DEFAULT 0, fee_progress numeric NOT NULL DEFAULT 0,
          fee_target numeric NOT NULL DEFAULT 1, created_at timestamptz DEFAULT now(),
          PRIMARY KEY(grant_id, milestone)
        );
        CREATE FUNCTION public.fn_ca_promo_notice_profit_unlocked(uuid, timestamptz) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
        CREATE FUNCTION public.fn_ca_promo_notice_support_override(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(p_grant uuid, p_milestone text, p_principal numeric, p_progress numeric, p_target numeric)
         RETURNS boolean
         LANGUAGE plpgsql
         SECURITY DEFINER
         SET search_path TO 'public', 'pg_temp'
        AS $function$
        DECLARE g public.ca_promo_play_through_grants%ROWTYPE;n uuid:=gen_random_uuid();title text;body text;
        BEGIN
         SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=p_grant;
         -- Orphan grant history is permitted by its original owner. Preserve the
         -- accounting milestone without trying to deliver to a deleted profile.
         IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=g.user_id) THEN n:=NULL; END IF;
         IF p_milestone='received' THEN
          title:='Promo Chips Received';
          body:=trim(to_char(p_principal,'FM999999999999990.00'))||' Promo Chips Received. Earn '||trim(to_char(p_target,'FM999999999999990.00'))||' In Fees To Unlock The Remaining Promo Principal.';
         ELSIF p_milestone='unlocked' THEN
          IF g.closed_at IS NULL OR g.close_reason<>'met' THEN RAISE EXCEPTION 'promo_unlock_notice_requires_completed_grant'; END IF;
          title:='Promo Play Through Completed';
          body:=trim(to_char(p_principal,'FM999999999999990.00'))||' Remaining Promo Chips Are Now Unlocked.';
         ELSE
          IF p_milestone NOT IN('half','near') OR g.closed_at IS NOT NULL THEN RETURN false; END IF;
          -- Optional progress snapshots never wait across original money owners.
          -- A busy snapshot is observed by a later actual fee, without a repair task.
          IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-progress-notice:'||p_grant::text,0)) THEN RETURN false; END IF;
          -- A jump to ninety gets one useful push, and a later refund cannot create
          -- an out-of-order fifty-percent message after the near-completion receipt.
          IF p_milestone='half' AND EXISTS(SELECT 1 FROM public.ca_promo_notice_milestones WHERE grant_id=p_grant AND milestone='near') THEN RETURN false; END IF;
          title:=CASE p_milestone WHEN 'near' THEN 'Original Promo Principal Almost Unlocked' ELSE 'Original Promo Principal Halfway' END;
          body:=trim(to_char(LEAST(p_progress,p_target),'FM999999999999990.00'))||' Of '||trim(to_char(p_target,'FM999999999999990.00'))||' In Fees Earned. The Remaining Promo Principal Unlocks When The Full Requirement Is Met.';
         END IF;
         INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,notification_id,principal_amount,fee_progress,fee_target)
         VALUES(g.id,p_milestone,n,p_principal,p_progress,p_target) ON CONFLICT(grant_id,milestone) DO NOTHING;
         IF NOT FOUND OR n IS NULL THEN RETURN false; END IF;
         INSERT INTO public.notifications(id,user_id,type,title,message,link,action_url,data)
         VALUES(n,g.user_id,'promo_play_through',title,body,'/hub/club-arena/wallet?club='||g.club_id::text,'/hub/club-arena/wallet?club='||g.club_id::text,
          jsonb_build_object('club_id',g.club_id,'grant_id',g.id,'milestone',p_milestone,'principal',p_principal,
           'fee_progress',p_progress,'fee_target',p_target));
         RETURN true;
        END $function$;

        CREATE OR REPLACE FUNCTION public.fn_ca_promo_grant_notice()
         RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
        AS $function$
        BEGIN
         IF TG_OP='INSERT' THEN
          IF COALESCE(NEW.source_ref,'') LIKE 'refund_successor:%' THEN RETURN NULL; END IF;
          PERFORM public.fn_ca_promo_emit_notice(NEW.id,'received',NEW.amount,0,NEW.fee_target);
         ELSIF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason='met' THEN
          PERFORM public.fn_ca_promo_emit_notice(NEW.id,'unlocked',OLD.remaining,NEW.fee_target,NEW.fee_target);
         END IF;
         RETURN NULL;
        END $function$;
        DROP TRIGGER IF EXISTS ca_promo_grant_notice ON public.ca_promo_play_through_grants;
        CREATE TRIGGER ca_promo_grant_notice AFTER INSERT OR UPDATE ON public.ca_promo_play_through_grants
          FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_grant_notice();
        """))

        bbj_owner = json.loads((ROOT / "tests/fixtures/promo-profit-bbj/recipient-owner.json").read_text())
        db.run("CREATE TABLE bbj_payouts(id uuid PRIMARY KEY,pool_id uuid,table_id uuid,hand_id uuid,hand_number bigint,kind text,created_at timestamptz DEFAULT now(),metadata jsonb);")
        db.run(bbj_owner["definition"] + ";")

        ticket_capture = json.loads((ROOT / "tests/fixtures/promo-ticket-play-through/additional-owners.json").read_text())
        for src in ticket_capture:
            if src["signature"].startswith("fn_issue_tournament_ticket_phase2_core_20260831("):
                db.run(src["definition"] + ";")
        section(ticket_mig, "DO $cash_ticket_owner$", "CREATE OR REPLACE FUNCTION public.fn_issue_tournament_ticket_phase2_core_20260831(")

        returns_mig = next((ROOT / "supabase/migrations").glob("20261116154841_*.sql")).read_text()
        db.run(returns_mig[returns_mig.index("CREATE TABLE public.ca_promo_principal_return_receipts"):returns_mig.index("-- Original refund/redemption owners")])
        for name in ("fn_ca_promo_return_principal", "fn_ca_promo_return_spent_event_fee", "fn_ca_promo_lock_grant_funds"):
            if "CREATE FUNCTION public." + name + "(" in returns_mig:
                start = returns_mig.index("CREATE FUNCTION public." + name + "(")
                end = returns_mig.index("REVOKE ALL ON FUNCTION public." + name + "(", start)
                end = returns_mig.index(";", end) + 1
                db.run(returns_mig[start:end])

        # Install exact production pre-image of fn_ca_promo_expire_principal(integer)
        db.run(textwrap.dedent("""\
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_principal(p_limit integer DEFAULT 100)
         RETURNS jsonb
         LANGUAGE plpgsql
         SECURITY DEFINER
         SET search_path TO 'public', 'pg_temp'
        AS $function$
        DECLARE r record;n integer:=0;amount_returned numeric:=0;scope_club uuid;grants uuid[];
        BEGIN
         IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
         IF p_limit IS NULL OR p_limit<1 OR p_limit>100 THEN RAISE EXCEPTION 'invalid_promo_expiry_batch'; END IF;
         IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN
          RETURN jsonb_build_object('enabled',false,'wallets',0,'returned',0);
         END IF;
         IF NOT pg_try_advisory_xact_lock(hashtextextended('promo-principal-product-expiry',0)) THEN
          RETURN jsonb_build_object('enabled',true,'already_running',true);
         END IF;
         IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('enabled',true,'frozen',true); END IF;
         SELECT g.club_id INTO scope_club FROM public.ca_promo_play_through_grants g
          WHERE g.closed_at IS NULL AND g.expires_at<=clock_timestamp()
           AND EXISTS(SELECT 1 FROM public.ca_promo_principal_custody c WHERE c.grant_id=g.id AND c.amount>0 AND c.kind IN('player_wallet','agent_wallet'))
          ORDER BY g.expires_at,g.id LIMIT 1;
         IF scope_club IS NULL THEN RETURN jsonb_build_object('enabled',true,'wallets',0,'returned',0); END IF;
         -- One club per bounded transaction keeps the existing financial lock order.
         IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:'||scope_club::text,0))
          OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||scope_club::text,0)) THEN
          RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE='55P03';
         END IF;
         SELECT array_agg(id) INTO grants FROM(
          SELECT g.id FROM public.ca_promo_play_through_grants g WHERE g.club_id=scope_club
           AND g.closed_at IS NULL AND g.expires_at<=clock_timestamp()
           AND EXISTS(SELECT 1 FROM public.ca_promo_principal_custody c WHERE c.grant_id=g.id AND c.amount>0 AND c.kind IN('player_wallet','agent_wallet'))
           ORDER BY g.expires_at,g.id LIMIT p_limit
         ) selected;
         PERFORM public.fn_ca_promo_lock_grant_funds(COALESCE(grants,ARRAY[]::uuid[]));
         FOR r IN SELECT g.id,g.club_id,g.user_id,g.remaining,c.kind FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_principal_custody c ON c.grant_id=g.id
          WHERE g.id=ANY(grants) AND g.closed_at IS NULL AND g.expires_at<=clock_timestamp()
           AND c.amount>0 AND c.kind IN('player_wallet','agent_wallet')
          ORDER BY g.user_id,g.granted_at,g.id,c.kind LOOP
          PERFORM public.fn_ca_promo_play_through_settle(r.club_id,r.user_id);
          amount_returned:=amount_returned+public.fn_ca_promo_return_principal(r.id,r.kind,'expired',NULL,
           'expiry:'||r.kind||':'||r.remaining::text);
          n:=n+1;
         END LOOP;
         RETURN jsonb_build_object('enabled',true,'wallets',n,'returned',amount_returned);
        END $function$;
        """))

        apply_guarded(next((ROOT / "supabase/migrations").glob("20261116190221_*.sql")))

        ear_mig = ROOT / "supabase/migrations/20261116200638_tournament_winnings_retain_original_earning_generation_and_c.sql"
        section(ear_mig, "CREATE TABLE public.ca_promo_profit_event_generations", "CREATE FUNCTION public.fn_ca_promo_profit_generation_immutable()")
        section(ear_mig, "CREATE FUNCTION public.fn_ca_promo_profit_bind_earning_ledger(", "CREATE FUNCTION public.fn_ca_promo_profit_earning_slices_conserved()")
        db.run("""
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_bind_nonwallet_earning(p_ledger uuid, p_user uuid)
        RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
        AS $$ SELECT NULL::uuid $$;
        """)

        db.run((ROOT / "supabase/migrations/20261118021557_tournament_credit_checks_capacity_before_fee_history.sql").read_text())
        db.run((ROOT / "supabase/migrations/20261119175941_prize_payouts_never_settle_promo_progress_on_ledger.sql").read_text())
        db.run("""
        DO $$
        DECLARE def text;
        BEGIN
          def := pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure);
          def := replace(def,
            E'   PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);\\n   IF dest=''event'' THEN',
            E'   -- 20261119175942: dest=''event'' delegates settle/state once to fn_ca_promo_fund_from_balance\\n   -- (and only when open-grant principal custody exists in the source wallet).\\n   IF dest<>''event'' THEN\\n    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);\\n   END IF;\\n   IF dest=''event'' THEN'
          );
          EXECUTE def;
        END $$;
        DO $$
        DECLARE def text;
        BEGIN
          def := pg_get_functiondef('public.fn_ca_promo_nonwallet_entry()'::regprocedure);
          def := replace(def,
            E'  PERFORM public.fn_ca_promo_play_through_settle(earning_club,uid);',
            E'  IF EXISTS (\\n    SELECT 1\\n      FROM public.ca_promo_principal_custody c\\n      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id\\n     WHERE g.club_id = earning_club\\n       AND g.user_id = uid\\n       AND g.closed_at IS NULL\\n       AND c.kind = ''ticket''\\n       AND c.entity_id = NEW.from_entity_id\\n       AND c.amount > 0\\n  ) THEN\\n    PERFORM public.fn_ca_promo_play_through_settle(earning_club,uid);\\n  END IF;'
          );
          EXECUTE def;
        END $$;
        """)

        # Apply 20261219204119 (Saturday's freeroll migration — exact production pre-image!).
        db.run(MIGRATION_PRE.read_text())
        db.run("UPDATE public.ca_promo_play_through_settings SET enforced_from = now() - interval '1 day' WHERE id;")

        def pay_leaderboard(club_id: str, user_id: str, amount: str, funding_owner: str = "union") -> str:
            led_id = str(uuid.uuid4())
            union_val = f"'{UNION}'" if funding_owner == "union" else "NULL"
            db.run(f"""
            INSERT INTO public.leaderboard_payout_batches(club_id, funding_owner_type, funding_union_id)
            VALUES ('{club_id}', '{funding_owner}', {union_val});
            UPDATE public.club_members SET chip_balance = chip_balance + {amount} WHERE club_id = '{club_id}' AND user_id = '{user_id}';
            INSERT INTO public.chip_ledger(id, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, status)
            VALUES ('{led_id}', 'leaderboard_round', '{club_id}', 'player_wallet', '{user_id}', {amount}, 'leaderboard_payout', '{club_id}', 'posted');
            """)
            return led_id

        def pay_freeroll(tournament_id: str, club_id: str, user_id: str, amount: str, category: str = "bounty") -> str:
            led_id = str(uuid.uuid4())
            obl_id = str(uuid.uuid4())
            src_id = str(uuid.uuid4())
            earn_id = str(uuid.uuid4())
            cents = int(round(Decimal(amount) * 100))
            op_ref = f"tourney:{tournament_id}:obl:{obl_id}:{cents}"
            kind = "bounty" if category == "bounty" else "prize"
            db.run(f"""
            INSERT INTO public.tournament_obligations(id, tournament_id, user_id, kind, amount_owed, amount_paid)
            VALUES ('{obl_id}', '{tournament_id}', '{user_id}', '{kind}', {amount}, {amount});
            INSERT INTO public.wallet_credit_idempotency(key, user_id, amount) VALUES ('{op_ref}', '{user_id}', {amount});
            INSERT INTO public.ca_promo_profit_obligation_earnings(id, obligation_id, tournament_id, user_id, earning_club_id, generation_id, charge_ledger_ids, amount_from, amount_to, source_kind, earned_at)
            VALUES ('{earn_id}', '{obl_id}', '{tournament_id}', '{user_id}', '{club_id}', NULL, '{{}}'::uuid[], 0, {amount}, '{kind}', now());
            INSERT INTO public.ca_promo_profit_earning_sources(source_id, operation_ref, tournament_id, user_id, earning_club_id, charge_ledger_ids, amount, source_kind, source_obligation_id, earned_at)
            VALUES ('{src_id}', '{op_ref}', '{tournament_id}', '{user_id}', '{club_id}', '{{}}'::uuid[], {amount}, '{kind}', '{obl_id}', now());
            INSERT INTO public.ca_promo_profit_earning_source_slices(source_id, earning_receipt_id, amount, charge_ledger_ids)
            VALUES ('{src_id}', '{earn_id}', {amount}, '{{}}'::uuid[]);
            BEGIN;
            SELECT set_config('app.ca_promo_profit_earning_source', '{src_id}', true);
            UPDATE public.club_members SET chip_balance = chip_balance + {amount} WHERE club_id = '{club_id}' AND user_id = '{user_id}';
            INSERT INTO public.chip_ledger(id, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, tournament_id, status)
            VALUES ('{led_id}', 'prize_liability', '{tournament_id}', 'player_wallet', '{user_id}', {amount}, '{category}', '{club_id}', '{tournament_id}', 'posted');
            COMMIT;
            """)
            return led_id

        # ------------------------------------------------------------------
        # 1. BEFORE-FIX NEGATIVE PROOFS
        # ------------------------------------------------------------------
        led_lb_before = pay_leaderboard(CLUB_UNION, BOB, "250", "union")
        check("BEFORE FIX: leaderboard 250 payout creates 0 promo grants (defect reproduced)", f"SELECT count(*) FROM public.ca_promo_play_through_grants WHERE user_id = '{BOB}'", "0")
        check("BEFORE FIX: leaderboard 250 payout is 100% immediately cashable (defect reproduced)", f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{BOB}')->>'cashable')::numeric", "250")

        fr_before = str(uuid.uuid4())
        db.run(f"INSERT INTO public.tournaments(id, club_id, union_id, name, status, tournament_type, buy_in_amount, buy_in_fee, free_buy) VALUES ('{fr_before}', '{CLUB_UNION}', '{UNION}', 'PKO Free Buy Before', 'RUNNING', 'MTT', 0, 0, true);")
        pay_freeroll(fr_before, CLUB_UNION, CARL, "2.50", "bounty")
        pay_freeroll(fr_before, CLUB_UNION, CARL, "3.50", "bounty")
        check("BEFORE FIX: 2 PKO freeroll bounties create 2 separate grants + 2 notifications (churn reproduced)", f"SELECT count(*) || '|' || (SELECT count(*) FROM public.notifications WHERE user_id = '{CARL}') FROM public.ca_promo_play_through_grants WHERE user_id = '{CARL}'", "2|2")

        pay_freeroll(fr_before, CLUB_UNION, HORSE_1, "1.00", "bounty")
        check("BEFORE FIX: AI Horse freeroll bounty inserts unread notification row (spam reproduced)", f"SELECT count(*) FROM public.notifications WHERE user_id = '{HORSE_1}'", "1")

        # ------------------------------------------------------------------
        # 2. APPLY OUR REAL MIGRATION (verifies exact production pre-image MD5s!)
        # ------------------------------------------------------------------
        mig_sql = MIGRATION.read_text()
        if args.print_postimage:
            # Strip placeholder postimage check temporarily to print exact PG17 post-image MD5s
            mig_sql = mig_sql.split("DO $postimage$")[0] + "DO $postcheck$" + mig_sql.split("DO $postcheck$")[1]
        db.run(mig_sql)

        if args.print_postimage:
            for sig in (
                "public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)",
                "public.fn_ca_promo_custody_on_ledger()",
                "public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)",
                "public.fn_ca_promo_expire_principal(integer)",
            ):
                digest = db.one(f"SELECT md5(pg_get_functiondef('{sig}'::regprocedure))")
                print(f"POSTIMAGE {sig} => {digest}")
            return 0

        # ------------------------------------------------------------------
        # 3. AFTER-FIX: ZERO UNTRACKED LEAK WATCHDOG DETECTS PRE-FIX LEAK
        # ------------------------------------------------------------------
        check(
            "AFTER FIX: fn_ca_promo_untracked_leak_check detects pre-fix leaderboard leak",
            "SELECT set_config('app.is_engine', '1', true) IS NOT NULL AND (public.fn_ca_promo_untracked_leak_check(now() - interval '1 hour')->>'leak_count')::int = 1",
            "t",
        )
        # Capture post-fix watermark so subsequent post-fix check proves 0 new leaks!
        post_fix_ts = db.one("SELECT clock_timestamp()::text")

        # ------------------------------------------------------------------
        # 4. AFTER-FIX: LEADERBOARD PAYOUT (UNION & CLUB) TRACKED AS 4x/2x PROMO
        # ------------------------------------------------------------------
        led_lb_alice = pay_leaderboard(CLUB_UNION, ALICE, "250", "union")
        check("AFTER FIX: union leaderboard 250 creates promo grant with 4x fee_target=1000", f"SELECT amount || '|' || fee_target || '|' || funded_from_type FROM public.ca_promo_play_through_grants WHERE source_ref = 'leaderboard_win:{led_lb_alice}'", "250|1000|union_wallet")
        check("AFTER FIX: leaderboard 250 is locked=250, cashable=0", f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ALICE}')->>'locked') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ALICE}')->>'cashable')", "250|0")
        expect_refused(
            "AFTER FIX: cashout of leaderboard winnings refused before play-through",
            f"""BEGIN;
                UPDATE public.club_members SET chip_balance = chip_balance - 50 WHERE club_id = '{CLUB_UNION}' AND user_id = '{ALICE}';
                INSERT INTO public.chip_ledger(from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, status)
                VALUES ('player_wallet', '{ALICE}', 'escrow', '{CLUB_UNION}', 50, 'escrow_hold', '{CLUB_UNION}', 'posted');
                COMMIT;""",
            "Promo Play Through",
        )

        led_lb_club = pay_leaderboard(CLUB_SOLO, ALICE, "100", "club")
        check("AFTER FIX: standalone club leaderboard 100 funded_from_type=promo_wallet", f"SELECT amount || '|' || funded_from_type || '|' || funded_from_id FROM public.ca_promo_play_through_grants WHERE source_ref = 'leaderboard_win:{led_lb_club}'", f"100|promo_wallet|{CLUB_SOLO}")

        # ------------------------------------------------------------------
        # 5. AFTER-FIX: PKO FREEROLL BOUNTIES CONSOLIDATE INTO 1 GRANT + 1 NOTICE
        # ------------------------------------------------------------------
        fr_after = str(uuid.uuid4())
        db.run(f"INSERT INTO public.tournaments(id, club_id, union_id, name, status, tournament_type, buy_in_amount, buy_in_fee, free_buy) VALUES ('{fr_after}', '{CLUB_UNION}', '{UNION}', 'PKO Free Buy After', 'RUNNING', 'MTT', 0, 0, true);")
        led_b1 = pay_freeroll(fr_after, CLUB_UNION, DANA, "2.50", "bounty")
        led_b2 = pay_freeroll(fr_after, CLUB_UNION, DANA, "4.50", "bounty")
        led_b3 = pay_freeroll(fr_after, CLUB_UNION, DANA, "8.00", "bounty")
        led_p1 = pay_freeroll(fr_after, CLUB_UNION, DANA, "25.00", "tournament_prize")

        check("AFTER FIX: 4 PKO freeroll payouts consolidate into 1 single grant row", f"SELECT count(*) FROM public.ca_promo_play_through_grants WHERE user_id = '{DANA}'", "1")
        check("AFTER FIX: consolidated grant amount=40, remaining=40, fee_target=160", f"SELECT amount || '|' || remaining || '|' || fee_target FROM public.ca_promo_play_through_grants WHERE user_id = '{DANA}'", "40|40|160")
        check("AFTER FIX: 4 idempotent receipts recorded in ca_promo_freeroll_payout_receipts", f"SELECT count(*) || '|' || sum(amount) FROM public.ca_promo_freeroll_payout_receipts WHERE user_id = '{DANA}'", "4|40")
        check("AFTER FIX: human PKO winner receives only 1 push notification instead of 4", f"SELECT count(*) FROM public.notifications WHERE user_id = '{DANA}' AND type = 'promo_play_through'", "1")
        check("AFTER FIX: summary shows locked=40, fee_target=160, cashable=0", f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{DANA}')->>'locked') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{DANA}')->>'fee_target') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{DANA}')->>'cashable')", "40|160|0")
        check("AFTER FIX: re-invoking same ledger_id is a strict no-op (returns 0)", f"SELECT public.fn_ca_promo_record_freeroll_winnings_grant('{led_b2}', 'player_wallet', '{DANA}', '{CLUB_UNION}', '{DANA}')", "0")

        # ------------------------------------------------------------------
        # 6. AFTER-FIX: AI HORSE RECEIVES ZERO NOTIFICATIONS + CONSOLIDATED GRANT
        # ------------------------------------------------------------------
        horse_notifs_before = int(db.one(f"SELECT count(*) FROM public.notifications WHERE user_id = '{HORSE_1}'"))
        pay_freeroll(fr_after, CLUB_UNION, HORSE_1, "3.00", "bounty")
        pay_freeroll(fr_after, CLUB_UNION, HORSE_1, "7.00", "tournament_prize")
        horse_notifs_after = int(db.one(f"SELECT count(*) FROM public.notifications WHERE user_id = '{HORSE_1}'"))
        check("AFTER FIX: AI Horse gets 0 new rows in public.notifications", f"SELECT {horse_notifs_after - horse_notifs_before}", "0")
        check("AFTER FIX: AI Horse freeroll winnings consolidated to 10.00 in 1 new grant", f"SELECT count(*) || '|' || sum(amount) FROM public.ca_promo_play_through_grants WHERE user_id = '{HORSE_1}' AND id IN (SELECT grant_id FROM public.ca_promo_freeroll_payout_receipts WHERE tournament_id = '{fr_after}')", "1|10")

        # ------------------------------------------------------------------
        # 7. AFTER-FIX: 7-DAY & 24-HOUR EXPIRY REMINDERS (HUMAN ONLY, IDEMPOTENT)
        # ------------------------------------------------------------------
        db.run(f"""
        UPDATE public.ca_promo_play_through_grants SET expires_at = clock_timestamp() + interval '5 days' WHERE user_id = '{DANA}';
        UPDATE public.ca_promo_play_through_grants SET expires_at = clock_timestamp() + interval '12 hours' WHERE user_id = '{ALICE}' AND club_id = '{CLUB_UNION}';
        UPDATE public.ca_promo_play_through_grants SET expires_at = clock_timestamp() + interval '12 hours' WHERE user_id = '{HORSE_1}';
        """)
        check(
            "AFTER FIX: expire_principal sends 2 human expiry reminders (1x 7d, 1x 24h) and 0 horse reminders",
            "SELECT set_config('app.is_engine', '1', true) IS NOT NULL AND (public.fn_ca_promo_expire_principal(100)->>'reminders')::int = 2",
            "t",
        )
        check("AFTER FIX: DANA received 7d expiry reminder", f"SELECT count(*) FROM public.notifications WHERE user_id = '{DANA}' AND title = 'Promo Chips Expiring Within 7 Days'", "1")
        check("AFTER FIX: ALICE received 24h expiry reminder", f"SELECT count(*) FROM public.notifications WHERE user_id = '{ALICE}' AND title = 'Promo Chips Expiring Within 24 Hours'", "1")
        check("AFTER FIX: AI Horse received 0 expiry reminders", f"SELECT count(*) FROM public.ca_promo_expiry_reminders r JOIN public.ca_promo_play_through_grants g ON g.id = r.grant_id WHERE g.user_id = '{HORSE_1}'", "0")
        check(
            "AFTER FIX: repeat expire_principal sweep sends 0 duplicate reminders (idempotent)",
            "SELECT set_config('app.is_engine', '1', true) IS NOT NULL AND (public.fn_ca_promo_expire_principal(100)->>'reminders')::int = 0",
            "t",
        )

        # ------------------------------------------------------------------
        # 8. AFTER-FIX: ZERO UNTRACKED PROMO LEAKS ACROSS ALL POST-FIX CREDITS
        # ------------------------------------------------------------------
        check(
            "AFTER FIX: fn_ca_promo_untracked_leak_check proves ok=true and leak_count=0 on all post-fix credits",
            f"SELECT set_config('app.is_engine', '1', true) IS NOT NULL AND (public.fn_ca_promo_untracked_leak_check('{post_fix_ts}'::timestamptz)->>'ok') = 'true' AND (public.fn_ca_promo_untracked_leak_check('{post_fix_ts}'::timestamptz)->>'leak_count')::int = 0",
            "t",
        )

        verdict = {"status": "passed", "checks": len(checks), "results": checks}
        if args.output is not None:
            (args.output / "RESULTS.json").write_text(json.dumps(verdict, indent=2) + "\n")
        print(json.dumps({"status": "passed", "checks": len(checks)}))
        return 0
    finally:
        if started:
            subprocess.run([pg / "pg_ctl", "-D", tmp / "data", "-m", "immediate", "stop"], capture_output=True)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
