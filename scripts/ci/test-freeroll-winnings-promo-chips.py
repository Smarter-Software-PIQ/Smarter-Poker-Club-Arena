#!/usr/bin/env python3
"""Native PostgreSQL 17 proof: any and all chips won in a freeroll are treated
and tracked as promo chips with the same 2x profit / 4x principal play-through
rate as any other promo chips awarded.

Boots a fresh throwaway PostgreSQL 17 cluster (never production), loads the
real promo play-through + custody + integrity + profit + returns + hot-path
migrations up to the exact production pre-image, then proves:
  1. BEFORE our migration: winning 50.00 in a freeroll creates 0 promo grant
     and allows immediate withdrawal of all 50.00 (reproducing the defect).
  2. AFTER applying 20261219204119_freeroll_winnings_are_promo_chips_with_play_through.sql:
     a. Pure freeroll tournament_prize (50.00): creates 50.00 promo grant
        (4x = 200.00 principal fee target, 2x = 100.00 profit fee target),
        blocks cash-out before 4x, unlocks future profit at 2x (100.00 fees)
        while principal stays locked until 4x (200.00 fees), then unlocks
        principal at 4x (200.00 fees).
     b. Freeroll bounty (10.15): creates 10.15 promo grant (4x = 40.60, 2x = 20.30).
     c. Freeroll winner with an existing 1.00 Free Buy coupon grant in event
        custody winning 50.00: 1.00 returns to player_wallet + 49.00 new promo
        grant (new_winnings = 0, NOT 49.00 of 2x-only profit on a 1.00 grant),
        total locked principal = 50.00 (4x = 200.00 total), zero
        restrictions_exceed_capacity error.
     d. Freeroll winner who spent 1.00 of existing restricted promo profit (W)
        on a rebuy and won 50.00: 1.00 W returns + 49.00 new promo grant,
        total restricted = 50.00 = physical balance, conservation holds.
     e. Freeroll cancellation refund (category = 'refund'): creates 0 promo grant.
     f. Paid tournament (buy_in_amount = 20.00, free_buy = false) prize (100.00):
        creates 0 freeroll promo grant (cashable real winnings).
     g. Standalone club freeroll (union_id IS NULL) and union freeroll
        (union_id IS NOT NULL): 30-day expiry returns unmet principal cleanly
        to clubs.promo_balance and union_wallets.promo_wallet respectively.
     h. Freeroll satellite direct seat (prize_liability -> prize_liability) and
        ticket award (prize_liability -> escrow) create promo principal grants in
        event / ticket custody; ticket refund return does not.

Usage:
  PG_BIN=/opt/homebrew/bin python3 -B scripts/ci/test-freeroll-winnings-promo-chips.py [--output DIR]
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import uuid
from decimal import Decimal, InvalidOperation
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "supabase/migrations/20261219204119_freeroll_winnings_are_promo_chips_with_play_through.sql"

spec = importlib.util.spec_from_file_location("promo_base", ROOT / "scripts/ci/test-promo-play-through.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

UNION = "fade0000-0000-0000-0000-000000000001"
CLUB_UNION = base.CLUB
CLUB_SOLO = "c0000000-0000-0000-0000-000000000099"
ALICE = base.ALICE
BOB = base.BOB
CARL = base.CARL
DANA = "e0000000-0000-0000-0000-000000000011"
ERIN = "e0000000-0000-0000-0000-000000000012"
FRANK = "e0000000-0000-0000-0000-000000000013"
GRACE = "e0000000-0000-0000-0000-000000000014"
HANK = "e0000000-0000-0000-0000-000000000015"
TABLE_CASH = "60000000-0000-0000-0000-000000000001"


def pick_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()

    if os.uname().sysname == "Darwin" and not os.environ.get("TMPDIR", "").startswith("/Volumes/"):
        raise SystemExit("external TMPDIR required on macOS")

    if args.output is not None:
        args.output.mkdir(parents=True, exist_ok=True)

    tmp = Path(tempfile.mkdtemp(prefix="frp-"))
    pg = Path(base.pg_bin())
    port = pick_port()
    db = base.Db("127.0.0.1", port, "freeroll_promo")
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
        print(("PASS " if ok else "FAIL ") + label, flush=True)
        if not ok:
            raise AssertionError(f"Expected refusal {needle!r} for {label}; rc={proc.returncode} stderr={proc.stderr}")

    def section(path: Path, start: str, end: str) -> None:
        s = path.read_text()
        db.run(s[s.index(start):s.index(end)])

    try:
        subprocess.run([pg / "initdb", "-D", tmp / "data", "-U", "postgres", "-A", "trust"], check=True, capture_output=True)
        subprocess.run(
            [pg / "pg_ctl", "-D", tmp / "data", "-w", "-o", f"-p {port} -c unix_socket_directories='' -c listen_addresses='127.0.0.1'", "-l", tmp / "log", "start"],
            check=True,
            capture_output=True,
        )
        started = True
        db.run("CREATE DATABASE freeroll_promo", db="postgres")
        db.run(base.STUB)

        # Extend minimal stub to match production columns read by promo stack and freeroll predicate.
        db.run(f"""
        CREATE SCHEMA IF NOT EXISTS smarter_private;
        CREATE TABLE IF NOT EXISTS ca_money_rpc_registry(proname text PRIMARY KEY, status text, notes text);
        CREATE TABLE IF NOT EXISTS tournament_obligations(
          id uuid PRIMARY KEY, tournament_id uuid, user_id uuid,
          kind text DEFAULT 'prize', amount_owed numeric, amount_paid numeric DEFAULT 0,
          terminal_closed_at timestamptz, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS wallet_credit_idempotency(
          key text PRIMARY KEY, user_id uuid, amount numeric
        );
        CREATE TABLE IF NOT EXISTS profiles(id uuid PRIMARY KEY);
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
          id uuid PRIMARY KEY,
          club_id uuid,
          union_id uuid,
          name text DEFAULT 'Test Event',
          status text DEFAULT 'RUNNING',
          tournament_type text DEFAULT 'MTT',
          buy_in_amount numeric DEFAULT 0,
          buy_in_fee numeric DEFAULT 0,
          free_buy boolean DEFAULT false,
          guaranteed_prize numeric DEFAULT 0,
          prize_pool numeric DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS tournament_tickets(
          id uuid PRIMARY KEY, club_id uuid, holder_id uuid, value numeric,
          status text DEFAULT 'issued',
          source_refund_entitlement_id uuid,
          redemption_mode text
        );
        ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS status text DEFAULT 'active';
        ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS tournament_id uuid;
        ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS performed_by uuid;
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
          ('{CLUB_UNION}', '{FRANK}', 0, 'member'),
          ('{CLUB_UNION}', '{GRACE}', 0, 'member'),
          ('{CLUB_SOLO}',  '{HANK}', 0, 'member');
        INSERT INTO public.profiles (id) VALUES
          ('{ALICE}'), ('{BOB}'), ('{CARL}'), ('{DANA}'), ('{ERIN}'), ('{FRANK}'), ('{GRACE}'), ('{HANK}');
        INSERT INTO public.tables VALUES ('{TABLE_CASH}', NULL, '{CLUB_UNION}');
        INSERT INTO public.table_seats (table_id, user_id, stack) VALUES ('{TABLE_CASH}', '{ALICE}', 0);
        """)

        # Apply the real promo play-through foundation + custody + fees + tickets + integrity + profit + notices + hot-path migrations.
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

        # Install actual notices + support callbacks.
        db.run("""
        CREATE TABLE IF NOT EXISTS public.ca_promo_notice_milestones(
          grant_id uuid NOT NULL, milestone text NOT NULL, notification_id uuid,
          principal_amount numeric, fee_progress numeric, fee_target numeric,
          created_at timestamptz DEFAULT now(), PRIMARY KEY(grant_id, milestone)
        );
        CREATE FUNCTION public.fn_ca_promo_notice_profit_unlocked(uuid, timestamptz) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
        CREATE FUNCTION public.fn_ca_promo_notice_support_override(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
        """)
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
        for name in ("fn_ca_promo_return_principal", "fn_ca_promo_return_spent_event_fee"):
            start = returns_mig.index("CREATE FUNCTION public." + name + "(")
            end = returns_mig.index("REVOKE ALL ON FUNCTION public." + name + "(", start)
            end = returns_mig.index(";", end) + 1
            db.run(returns_mig[start:end])

        apply_guarded(next((ROOT / "supabase/migrations").glob("20261116190221_*.sql")))

        # Apply the exact subsequent production migrations that touched our 3 pre-image functions so
        # the pre-check MD5s inside 20261219204119 match byte-for-byte on real PG17!
        ear_mig = ROOT / "supabase/migrations/20261116200638_tournament_winnings_retain_original_earning_generation_and_c.sql"
        section(ear_mig, "CREATE TABLE public.ca_promo_profit_event_generations", "CREATE FUNCTION public.fn_ca_promo_profit_generation_immutable()")
        section(ear_mig, "CREATE FUNCTION public.fn_ca_promo_profit_bind_earning_ledger(", "CREATE FUNCTION public.fn_ca_promo_profit_earning_slices_conserved()")
        db.run("""
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_bind_nonwallet_earning(p_ledger uuid, p_user uuid)
        RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
        AS $$ SELECT NULL::uuid $$;
        REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_bind_nonwallet_earning(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
        """)

        db.run((ROOT / "supabase/migrations/20261118021557_tournament_credit_checks_capacity_before_fee_history.sql").read_text())
        db.run((ROOT / "supabase/migrations/20261119175941_prize_payouts_never_settle_promo_progress_on_ledger.sql").read_text())

        # Apply the custody part of 20261119175942 (skipping process_tournament_rebuy which is outside this stub)
        # and the nonwallet_entry guard from 20261122205903.
        m_175942 = (ROOT / "supabase/migrations/20261119175942_shorter_rebuy_queue_skips_redundant_promo_and_replay_work.sql").read_text()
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
        REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger() FROM PUBLIC, anon, authenticated, service_role;
        """)
        db.run("""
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
        REVOKE ALL ON FUNCTION public.fn_ca_promo_nonwallet_entry() FROM PUBLIC, anon, authenticated, service_role;
        """)

        # Enable promo play-through enforcement prospectively (just like production since 2026-11-17).
        db.run("UPDATE public.ca_promo_play_through_settings SET enforced_from = now() - interval '1 day' WHERE id;")

        def pay_wallet(tournament_id: str, club_id: str, user_id: str, amount: str, category: str = "tournament_prize", charge_ids: list[str] | None = None) -> str:
            led_id = str(uuid.uuid4())
            obl_id = str(uuid.uuid4())
            src_id = str(uuid.uuid4())
            earn_id = str(uuid.uuid4())
            cents = int(round(Decimal(amount) * 100))
            op_ref = f"tourney:{tournament_id}:obl:{obl_id}:{cents}"
            arr = "ARRAY[" + ",".join(f"'{c}'::uuid" for c in (charge_ids or [])) + "]::uuid[]" if charge_ids else "'{}'::uuid[]"
            kind = "bounty" if category == "bounty" else "prize"
            db.run(f"""
            INSERT INTO public.tournament_obligations(id, tournament_id, user_id, kind, amount_owed, amount_paid)
            VALUES ('{obl_id}', '{tournament_id}', '{user_id}', '{kind}', {amount}, {amount});
            INSERT INTO public.wallet_credit_idempotency(key, user_id, amount) VALUES ('{op_ref}', '{user_id}', {amount});
            INSERT INTO public.ca_promo_profit_obligation_earnings(id, obligation_id, tournament_id, user_id, earning_club_id, generation_id, charge_ledger_ids, amount_from, amount_to, source_kind, earned_at)
            VALUES ('{earn_id}', '{obl_id}', '{tournament_id}', '{user_id}', '{club_id}', NULL, {arr}, 0, {amount}, '{kind}', now());
            INSERT INTO public.ca_promo_profit_earning_sources(source_id, operation_ref, tournament_id, user_id, earning_club_id, charge_ledger_ids, amount, source_kind, source_obligation_id, earned_at)
            VALUES ('{src_id}', '{op_ref}', '{tournament_id}', '{user_id}', '{club_id}', {arr}, {amount}, '{kind}', '{obl_id}', now());
            INSERT INTO public.ca_promo_profit_earning_source_slices(source_id, earning_receipt_id, amount, charge_ledger_ids)
            VALUES ('{src_id}', '{earn_id}', {amount}, {arr});
            BEGIN;
            SELECT set_config('app.ca_promo_profit_earning_source', '{src_id}', true);
            UPDATE public.club_members SET chip_balance = chip_balance + {amount} WHERE club_id = '{club_id}' AND user_id = '{user_id}';
            INSERT INTO public.chip_ledger(id, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, tournament_id, status)
            VALUES ('{led_id}', 'prize_liability', '{tournament_id}', 'player_wallet', '{user_id}', {amount}, '{category}', '{club_id}', '{tournament_id}', 'posted');
            COMMIT;
            """)
            return led_id

        # ------------------------------------------------------------------
        # 1. BEFORE-FIX NEGATIVE PROOF: winning 50.00 in a freeroll creates
        #    ZERO promo grant and allows immediate cash-out of all 50.00!
        # ------------------------------------------------------------------
        fr_before = str(uuid.uuid4())
        db.run(f"""
        INSERT INTO public.tournaments(id, club_id, union_id, name, status, tournament_type, buy_in_amount, buy_in_fee, free_buy)
        VALUES ('{fr_before}', '{CLUB_UNION}', '{UNION}', 'Before Fix Free Buy', 'COMPLETED', 'MTT', 0, 0, true);
        """)
        pay_wallet(fr_before, CLUB_UNION, BOB, "50", "tournament_prize")
        check(
            "BEFORE FIX: freeroll 50.00 prize creates zero promo grant (defect reproduced)",
            f"SELECT count(*) FROM public.ca_promo_play_through_grants WHERE user_id = '{BOB}'",
            "0",
        )
        check(
            "BEFORE FIX: freeroll 50.00 prize is immediately 100% cashable (defect reproduced)",
            f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{BOB}')->>'cashable')::numeric",
            "50",
        )

        # Seed BLACKBET's exact live Dec 19 state BEFORE migration so we prove
        # the in-migration reconciliation adjusts his cashable from 110.43 -> 0.00!
        bb_club = "a41434bb-8d0c-400a-8f0d-e8b3d65afed4"
        bb_user = "88929a60-439f-4a57-ba5e-a79ea2f5b5a9"
        bb_union = "fade0000-0000-0000-0000-000000000001"
        bb_grant = "5c3a0185-7859-4443-a8d1-5211a085ea7d"
        bb_ledger = "9711dc7e-5cf8-4920-837d-a5a8115a9034"
        bb_tourney = "e1631579-b2b2-49a2-9baf-58a4092cb725"
        db.run(f"""
        INSERT INTO public.union_wallets(union_id, promo_wallet) VALUES ('{bb_union}', 1000) ON CONFLICT (union_id) DO NOTHING;
        INSERT INTO public.clubs(id, union_id, promo_balance) VALUES ('{bb_club}', '{bb_union}', 0) ON CONFLICT (id) DO NOTHING;
        INSERT INTO public.profiles(id) VALUES ('{bb_user}') ON CONFLICT (id) DO NOTHING;
        INSERT INTO public.club_members(club_id, user_id, chip_balance) VALUES ('{bb_club}', '{bb_user}', 276.98);
        INSERT INTO public.tournaments(id, club_id, union_id, name, status, tournament_type, buy_in_amount, buy_in_fee, free_buy)
        VALUES ('{bb_tourney}', '{bb_club}', '{bb_union}', 'Midday Free Buy (NLH)', 'COMPLETED', 'MTT', 0, 0, true);
        INSERT INTO public.ca_promo_play_through_grants(
          id, club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
          funded_from_type, funded_from_id, cycle_started_at, granted_at, expires_at
        ) VALUES (
          '{bb_grant}', '{bb_club}', '{bb_user}', 1, 1, 4, 'promo_ticket_prize', 'free_buy_funding:bb-test',
          'union_wallet', '{bb_union}', now() - interval '3 hours', now() - interval '3 hours', now() + interval '30 days'
        );
        INSERT INTO public.ca_promo_profit_custody(grant_id, club_id, user_id, kind, entity_id, amount)
        VALUES ('{bb_grant}', '{bb_club}', '{bb_user}', 'player_wallet', '{bb_user}', 165.55);
        """)
        check(
            "BEFORE FIX: BLACKBET live defect shows cashable=110.43, locked=1, profit_locked=165.55",
            f"SELECT (public.fn_ca_promo_play_through_summary('{bb_club}', '{bb_user}')->>'cashable') || '|' || (public.fn_ca_promo_play_through_summary('{bb_club}', '{bb_user}')->>'locked') || '|' || (public.fn_ca_promo_play_through_summary('{bb_club}', '{bb_user}')->>'profit_locked')",
            "110.43|1|165.55",
        )

        # ------------------------------------------------------------------
        # 2. APPLY OUR REAL MIGRATION (verifies exact production pre-image MD5s,
        #    probes, ACLs, BLACKBET live reconciliation, and post-checks!)
        # ------------------------------------------------------------------
        db.run(MIGRATION.read_text())
        check(
            "AFTER FIX: migration installed with live-proof passing",
            """SELECT to_regprocedure('public.fn_ca_promo_is_freeroll_tournament(uuid)') IS NOT NULL
                  AND to_regprocedure('public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)') IS NOT NULL
                  AND position('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219' IN pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) > 0""",
            "t",
        )
        check(
            "AFTER FIX (BLACKBET): cashable adjusted to 0, locked=276.98, profit_locked=0, fee_target=1107.92",
            f"SELECT (public.fn_ca_promo_play_through_summary('{bb_club}', '{bb_user}')->>'cashable') || '|' || (public.fn_ca_promo_play_through_summary('{bb_club}', '{bb_user}')->>'locked') || '|' || (public.fn_ca_promo_play_through_summary('{bb_club}', '{bb_user}')->>'profit_locked') || '|' || (public.fn_ca_promo_play_through_summary('{bb_club}', '{bb_user}')->>'fee_target')",
            "0|276.98|0|1107.92",
        )
        expect_refused(
            "AFTER FIX (BLACKBET): 110.00 cashout attempt is refused by play-through guard",
            f"""BEGIN;
                UPDATE public.club_members SET chip_balance = chip_balance - 110 WHERE club_id = '{bb_club}' AND user_id = '{bb_user}';
                INSERT INTO public.chip_ledger(from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, status)
                VALUES ('player_wallet', '{bb_user}', 'escrow', '{bb_club}', 110, 'escrow_hold', '{bb_club}', 'posted');
                COMMIT;""",
            "Promo Play Through",
        )

        # ------------------------------------------------------------------
        # 3. CASE A: Pure freeroll tournament_prize (50.00) -> 4x principal (200)
        #    and 2x future profit (100) play-through!
        # ------------------------------------------------------------------
        fr_union = str(uuid.uuid4())
        db.run(f"""
        INSERT INTO public.tournaments(id, club_id, union_id, name, status, tournament_type, buy_in_amount, buy_in_fee, free_buy)
        VALUES ('{fr_union}', '{CLUB_UNION}', '{UNION}', 'Morning Free Buy (NLH)', 'COMPLETED', 'MTT', 0, 0, true);
        """)
        led_alice_win = pay_wallet(fr_union, CLUB_UNION, ALICE, "50", "tournament_prize")
        alice_grant = db.one(
            f"SELECT id FROM public.ca_promo_play_through_grants WHERE source_ref = 'freeroll_win:{led_alice_win}'"
        )
        check("Case A: 50.00 freeroll prize creates grant with amount=50", f"SELECT amount FROM public.ca_promo_play_through_grants WHERE id = '{alice_grant}'", "50")
        check("Case A: 50.00 freeroll prize has 4x fee_target=200", f"SELECT fee_target FROM public.ca_promo_play_through_grants WHERE id = '{alice_grant}'", "200")
        check("Case A: union freeroll grant funded_from_type=union_wallet", f"SELECT funded_from_type FROM public.ca_promo_play_through_grants WHERE id = '{alice_grant}'", "union_wallet")
        check("Case A: summary shows locked=50, cashable=0", f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ALICE}')->>'locked') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ALICE}')->>'cashable')", "50|0")
        check("Case A: 2x profit gate seeded for freeroll grant", f"SELECT count(*) FROM public.ca_promo_profit_gates WHERE grant_id = '{alice_grant}' AND unlocked_at IS NULL", "1")

        # Cash-out attempt must be refused before play-through is met.
        expect_refused(
            "Case A: cash-out of freeroll prize refused before play-through",
            f"""BEGIN;
                UPDATE public.club_members SET chip_balance = chip_balance - 10 WHERE club_id = '{CLUB_UNION}' AND user_id = '{ALICE}';
                INSERT INTO public.chip_ledger(from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, status)
                VALUES ('player_wallet', '{ALICE}', 'escrow', '{CLUB_UNION}', 10, 'escrow_hold', '{CLUB_UNION}', 'posted');
                COMMIT;""",
            "Promo Play Through",
        )

        # Simulate Alice winning 80.00 profit using those 50.00 freeroll promo chips.
        hand_win = str(uuid.uuid4())
        db.run(f"""
        UPDATE public.club_members SET chip_balance = chip_balance + 80 WHERE club_id = '{CLUB_UNION}' AND user_id = '{ALICE}';
        SELECT public.fn_ca_promo_profit_credit_owned('cash_win', '{hand_win}', '{alice_grant}', '{CLUB_UNION}', '{ALICE}', 'player_wallet', '{ALICE}', 80);
        """)
        check(
            "Case A (2x/4x): with 50 principal + 80 profit, cashable is 0 and profit_fee_target is 100 (2x)",
            f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ALICE}')->>'cashable') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ALICE}')->>'profit_fee_target')",
            "0|100",
        )

        hand_seq = [100]

        def earn_cash_fee(user_id: str, club_id: str, amount: str) -> None:
            hand_seq[0] += 1
            hid = str(uuid.uuid4())
            db.run(f"""
            INSERT INTO public.hand_atomic_commits(hand_id, table_id, hand_number, committed_at)
            VALUES ('{hid}', '{TABLE_CASH}', {hand_seq[0]}, clock_timestamp());
            INSERT INTO public.ca_promo_cash_hand_clocks(hand_id, table_id, hand_number, accepted_at)
            VALUES ('{hid}', '{TABLE_CASH}', {hand_seq[0]}, clock_timestamp());
            INSERT INTO public.rake_attributions(hand_id, player_id, club_id, rake_amount, created_at)
            VALUES ('{hid}', '{user_id}', '{club_id}', {amount}, clock_timestamp());
            """)

        # Earn 99.00 in fees (< 2x = 100): BOTH profit and principal stay locked.
        earn_cash_fee(ALICE, CLUB_UNION, "99")
        db.run(f"SELECT public.fn_ca_promo_profit_settle('{CLUB_UNION}', '{ALICE}');")
        check("Case A (2x/4x): at 99 fees (< 2x), profit stays locked (cashable=0)", f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ALICE}')->>'cashable')::numeric", "0")

        # Earn 1.00 more (total 100.00 = 2x): 80.00 profit unlocks while 50.00 principal stays locked!
        earn_cash_fee(ALICE, CLUB_UNION, "1")
        db.run(f"SELECT public.fn_ca_promo_profit_settle('{CLUB_UNION}', '{ALICE}');")
        check(
            "Case A (2x/4x): at 100 fees (2x), 80 profit unlocks while 50 principal stays locked",
            f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ALICE}')->>'cashable') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ALICE}')->>'locked')",
            "80|50",
        )

        # Cashing out 80 profit succeeds; dipping 1 chip into the 50 principal is refused!
        expect_refused(
            "Case A (2x/4x): at 2x fees, cashing out 81 (1 into principal) is refused",
            f"""BEGIN;
                UPDATE public.club_members SET chip_balance = chip_balance - 81 WHERE club_id = '{CLUB_UNION}' AND user_id = '{ALICE}';
                INSERT INTO public.chip_ledger(from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, status)
                VALUES ('player_wallet', '{ALICE}', 'escrow', '{CLUB_UNION}', 81, 'escrow_hold', '{CLUB_UNION}', 'posted');
                COMMIT;""",
            "Promo Play Through",
        )
        db.run(f"""
        BEGIN;
        UPDATE public.club_members SET chip_balance = chip_balance - 80 WHERE club_id = '{CLUB_UNION}' AND user_id = '{ALICE}';
        INSERT INTO public.chip_ledger(from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, status)
        VALUES ('player_wallet', '{ALICE}', 'escrow', '{CLUB_UNION}', 80, 'escrow_hold', '{CLUB_UNION}', 'posted');
        COMMIT;
        """)
        check("Case A (2x/4x): cashing out 80 unlocked profit succeeds, 50 locked remains", f"SELECT chip_balance FROM public.club_members WHERE club_id = '{CLUB_UNION}' AND user_id = '{ALICE}'", "50")

        # Earn 100.00 more (total 200.00 = 4x): the 50.00 freeroll principal unlocks!
        earn_cash_fee(ALICE, CLUB_UNION, "100")
        db.run(f"""
        BEGIN;
        UPDATE public.club_members SET chip_balance = chip_balance - 50 WHERE club_id = '{CLUB_UNION}' AND user_id = '{ALICE}';
        INSERT INTO public.chip_ledger(from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, status)
        VALUES ('player_wallet', '{ALICE}', 'escrow', '{CLUB_UNION}', 50, 'escrow_hold', '{CLUB_UNION}', 'posted');
        COMMIT;
        """)
        check("Case A (2x/4x): at 200 fees (4x), principal unlocks and cash-out succeeds (balance=0)", f"SELECT chip_balance FROM public.club_members WHERE club_id = '{CLUB_UNION}' AND user_id = '{ALICE}'", "0")
        check("Case A (2x/4x): freeroll grant closed as met", f"SELECT close_reason FROM public.ca_promo_play_through_grants WHERE id = '{alice_grant}'", "met")

        # ------------------------------------------------------------------
        # 4. CASE B: Freeroll bounty (10.15) creates 10.15 promo grant (4x=40.60)
        # ------------------------------------------------------------------
        led_bounty = pay_wallet(fr_union, CLUB_UNION, CARL, "10.15", "bounty")
        check(
            "Case B: freeroll bounty 10.15 creates promo grant with 4x target=40.60 and cashable=0",
            f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{CARL}')->>'locked') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{CARL}')->>'fee_target') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{CARL}')->>'cashable')",
            "10.15|40.6|0",
        )

        # ------------------------------------------------------------------
        # 5. CASE C: Freeroll winner who ALSO had a 1.00 Free Buy coupon grant
        #    in event custody + wins 50.00 -> 1.00 returns + 49.00 new grant = 50.00
        #    total principal (4x = 200.00), new_winnings = 0, no capacity overflow!
        # ------------------------------------------------------------------
        fr_coupon = str(uuid.uuid4())
        charge_fb = str(uuid.uuid4())
        db.run(f"""
        INSERT INTO public.tournaments(id, club_id, union_id, name, status, tournament_type, buy_in_amount, buy_in_fee, free_buy)
        VALUES ('{fr_coupon}', '{CLUB_UNION}', '{UNION}', 'Midday Free Buy (NLH)', 'RUNNING', 'MTT', 0, 0, true);
        INSERT INTO public.chip_ledger(id, from_type, from_entity_id, from_label, to_type, to_entity_id, amount, category, club_id, tournament_id, status)
        VALUES ('{charge_fb}', 'union_wallet', '{UNION}', 'union_wallets.promo_wallet', 'prize_liability', '{fr_coupon}', 1, 'promo_send', '{CLUB_UNION}', '{fr_coupon}', 'posted');
        -- Record a 1.00 Free Buy coupon grant in event custody (mirroring fn_ca_promo_free_buy_funded).
        INSERT INTO public.ca_promo_play_through_grants
          (club_id, user_id, amount, remaining, multiplier, source_kind, source_ref, funded_from_type, funded_from_id, cycle_started_at, granted_at, expires_at)
        VALUES ('{CLUB_UNION}', '{DANA}', 1, 1, 4, 'promo_ticket_prize', 'fb_coupon:{fr_coupon}', 'union_wallet', '{UNION}', now(), now(), now() + interval '30 days');
        UPDATE public.ca_promo_principal_custody SET kind = 'event', entity_id = '{fr_coupon}'
         WHERE grant_id = (SELECT id FROM public.ca_promo_play_through_grants WHERE source_ref = 'fb_coupon:{fr_coupon}');
        INSERT INTO public.ca_promo_event_principal_lots(grant_id, tournament_id, charge_ledger_id, source_ref, original_amount, remaining)
        SELECT id, '{fr_coupon}', '{charge_fb}', 'fb_coupon:{fr_coupon}', 1, 1
          FROM public.ca_promo_play_through_grants WHERE source_ref = 'fb_coupon:{fr_coupon}';
        INSERT INTO public.ca_promo_free_buy_funding_slices(ledger_id, registration_id, grant_id, amount)
        SELECT '{charge_fb}', gen_random_uuid(), id, 1
          FROM public.ca_promo_play_through_grants WHERE source_ref = 'fb_coupon:{fr_coupon}';
        """)
        led_dana_win = pay_wallet(fr_coupon, CLUB_UNION, DANA, "50", "tournament_prize", [charge_fb])
        check("Case C: 1.00 coupon grant returned to wallet, new_winnings=0", f"SELECT returned || '|' || new_winnings FROM public.ca_promo_profit_event_winnings_receipts WHERE ledger_id = '{led_dana_win}'", "0|0")
        check("Case C: new freeroll grant covers exact remaining 49.00", f"SELECT amount FROM public.ca_promo_play_through_grants WHERE source_ref = 'freeroll_win:{led_dana_win}'", "49")
        check(
            "Case C: total locked principal=50, total 4x fee_target=200, profit_locked=0, cashable=0",
            f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{DANA}')->>'locked') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{DANA}')->>'fee_target') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{DANA}')->>'profit_locked') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{DANA}')->>'cashable')",
            "50|200|0|0",
        )

        # ------------------------------------------------------------------
        # 6. CASE D: Freeroll winner who spent 1.00 of existing restricted
        #    promo profit (W) on a rebuy and won 50.00 -> 1.00 W returns +
        #    49.00 new promo grant = 50.00 restricted, zero overflow!
        # ------------------------------------------------------------------
        fr_rebuy_w = str(uuid.uuid4())
        charge_w = str(uuid.uuid4())
        db.run(f"""
        INSERT INTO public.tournaments(id, club_id, union_id, name, status, tournament_type, buy_in_amount, buy_in_fee, free_buy)
        VALUES ('{fr_rebuy_w}', '{CLUB_UNION}', '{UNION}', 'Afternoon Free Buy (NLH)', 'RUNNING', 'MTT', 0, 0, true);
        INSERT INTO public.chip_ledger(id, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, tournament_id, status)
        VALUES ('{charge_w}', 'escrow', '{fr_rebuy_w}', 'prize_liability', '{fr_rebuy_w}', 1, 'rebuy', '{CLUB_UNION}', '{fr_rebuy_w}', 'posted');
        -- Prior closed/spent grant of 10.00 that left 1.00 of restricted profit W in event custody (rebuy).
        INSERT INTO public.ca_promo_play_through_grants
          (club_id, user_id, amount, remaining, multiplier, source_kind, source_ref, funded_from_type, funded_from_id, cycle_started_at, granted_at, expires_at, closed_at, close_reason)
        VALUES ('{CLUB_UNION}', '{ERIN}', 10, 0, 4, 'union_promo', 'erin_prior_grant', 'union_wallet', '{UNION}', now() - interval '1 hour', now() - interval '1 hour', now() + interval '29 days', now() - interval '30 minutes', 'spent');
        INSERT INTO public.ca_promo_profit_custody(grant_id, club_id, user_id, kind, entity_id, amount)
        SELECT id, '{CLUB_UNION}', '{ERIN}', 'event', '{fr_rebuy_w}', 1
          FROM public.ca_promo_play_through_grants WHERE source_ref = 'erin_prior_grant';
        INSERT INTO public.ca_promo_profit_event_lots(grant_id, tournament_id, charge_ledger_id, club_id, user_id, original_amount, remaining)
        SELECT id, '{fr_rebuy_w}', '{charge_w}', '{CLUB_UNION}', '{ERIN}', 1, 1
          FROM public.ca_promo_play_through_grants WHERE source_ref = 'erin_prior_grant';
        INSERT INTO public.ca_promo_event_fee_consumption_receipts(charge_ledger_id, entitlement_id, gross_fee, original_promo, charge_amount, principal, club_id, player_id)
        VALUES ('{charge_w}', gen_random_uuid(), 0, 0, 1, 0, '{CLUB_UNION}', '{ERIN}');
        """)
        led_erin_win = pay_wallet(fr_rebuy_w, CLUB_UNION, ERIN, "50", "tournament_prize", [charge_w])
        check("Case D: 1.00 W returned, new_winnings=0", f"SELECT returned || '|' || new_winnings FROM public.ca_promo_profit_event_winnings_receipts WHERE ledger_id = '{led_erin_win}'", "1|0")
        check("Case D: new freeroll promo grant = 49.00", f"SELECT amount FROM public.ca_promo_play_through_grants WHERE source_ref = 'freeroll_win:{led_erin_win}'", "49")
        check(
            "Case D: total restricted = 50 (49 principal + 1 profit), cashable = 0",
            f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ERIN}')->>'locked') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ERIN}')->>'profit_locked') || '|' || (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{ERIN}')->>'cashable')",
            "49|1|0",
        )

        # ------------------------------------------------------------------
        # 7. CASE E: Freeroll cancellation refund (category='refund') -> NO grant!
        # ------------------------------------------------------------------
        led_refund = str(uuid.uuid4())
        db.run(f"""
        UPDATE public.club_members SET chip_balance = chip_balance + 1 WHERE club_id = '{CLUB_UNION}' AND user_id = '{FRANK}';
        INSERT INTO public.chip_ledger(id, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, tournament_id, status)
        VALUES ('{led_refund}', 'prize_liability', '{fr_union}', 'player_wallet', '{FRANK}', 1, 'refund', '{CLUB_UNION}', '{fr_union}', 'posted');
        """)
        check("Case E: freeroll refund creates 0 promo grant", f"SELECT count(*) FROM public.ca_promo_play_through_grants WHERE user_id = '{FRANK}'", "0")
        check("Case E: freeroll refund stays 100% cashable", f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{FRANK}')->>'cashable')::numeric", "1")

        # ------------------------------------------------------------------
        # 8. CASE F: Paid tournament (buy_in_amount=20, free_buy=false) -> NO freeroll grant!
        # ------------------------------------------------------------------
        paid_t = str(uuid.uuid4())
        db.run(f"""
        INSERT INTO public.tournaments(id, club_id, union_id, name, status, tournament_type, buy_in_amount, buy_in_fee, free_buy)
        VALUES ('{paid_t}', '{CLUB_UNION}', '{UNION}', 'Nightly 20 MTT', 'COMPLETED', 'MTT', 20, 2, false);
        """)
        pay_wallet(paid_t, CLUB_UNION, GRACE, "100", "tournament_prize")
        check("Case F: paid tournament prize creates 0 freeroll promo grant", f"SELECT count(*) FROM public.ca_promo_play_through_grants WHERE user_id = '{GRACE}'", "0")
        check("Case F: paid tournament prize stays 100% cashable", f"SELECT (public.fn_ca_promo_play_through_summary('{CLUB_UNION}', '{GRACE}')->>'cashable')::numeric", "100")

        # ------------------------------------------------------------------
        # 9. CASE G: Standalone club freeroll (union_id IS NULL) + 30-day expiry
        #    returns cleanly to clubs.promo_balance!
        # ------------------------------------------------------------------
        fr_solo = str(uuid.uuid4())
        db.run(f"""
        INSERT INTO public.tournaments(id, club_id, union_id, name, status, tournament_type, buy_in_amount, buy_in_fee, free_buy)
        VALUES ('{fr_solo}', '{CLUB_SOLO}', NULL, 'Club Member Freeroll', 'COMPLETED', 'freeroll', 0, 0, false);
        """)
        led_solo = pay_wallet(fr_solo, CLUB_SOLO, HANK, "25", "tournament_prize")
        solo_gid = db.one(f"SELECT id FROM public.ca_promo_play_through_grants WHERE source_ref = 'freeroll_win:{led_solo}'")
        check("Case G: club freeroll grant funded_from_type=promo_wallet", f"SELECT funded_from_type || '|' || funded_from_id FROM public.ca_promo_play_through_grants WHERE id = '{solo_gid}'", f"promo_wallet|{CLUB_SOLO}")

        # Fast-forward expiry and invoke fn_ca_promo_return_principal!
        db.run(f"UPDATE public.ca_promo_play_through_grants SET expires_at = now() - interval '1 minute' WHERE id = '{solo_gid}';")
        returned_solo = db.one(f"SELECT public.fn_ca_promo_return_principal('{solo_gid}', 'player_wallet', 'expired')")
        check("Case G: expired club freeroll principal (25.00) returned cleanly", f"SELECT '{returned_solo}'::numeric", "25")
        check("Case G: clubs.promo_balance received expired 25.00", f"SELECT promo_balance FROM public.clubs WHERE id = '{CLUB_SOLO}'", "5025")
        check("Case G: Hank balance reduced to 0 after expiry", f"SELECT chip_balance FROM public.club_members WHERE club_id = '{CLUB_SOLO}' AND user_id = '{HANK}'", "0")

        # Also test union freeroll expiry returns cleanly to union_wallets.promo_wallet!
        carl_gid = db.one(f"SELECT id FROM public.ca_promo_play_through_grants WHERE source_ref = 'freeroll_win:{led_bounty}'")
        db.run(f"UPDATE public.ca_promo_play_through_grants SET expires_at = now() - interval '1 minute' WHERE id = '{carl_gid}';")
        returned_union = db.one(f"SELECT public.fn_ca_promo_return_principal('{carl_gid}', 'player_wallet', 'expired')")
        check("Case G: expired union freeroll bounty (10.15) returned cleanly", f"SELECT '{returned_union}'::numeric", "10.15")
        check("Case G: union_wallets.promo_wallet received expired 10.15", f"SELECT promo_wallet FROM public.union_wallets WHERE union_id = '{UNION}'", "10010.15")

        # ------------------------------------------------------------------
        # 10. CASE H: Freeroll satellite awards (ticket AND direct seat) create
        #     promo grants in ticket/event custody; ticket refund return does not!
        # ------------------------------------------------------------------
        fr_sat = str(uuid.uuid4())
        target_mtt = str(uuid.uuid4())
        reg_sat = str(uuid.uuid4())
        reg_target = str(uuid.uuid4())
        tkt_award = str(uuid.uuid4())
        tkt_ret = str(uuid.uuid4())
        ent_ret = str(uuid.uuid4())
        src_charge_ret = str(uuid.uuid4())
        led_tkt_award = str(uuid.uuid4())
        led_tkt_ret = str(uuid.uuid4())
        led_seat_award = str(uuid.uuid4())
        db.run(f"""
        INSERT INTO public.tournaments(id, club_id, union_id, name, status, tournament_type, buy_in_amount, buy_in_fee, free_buy) VALUES
          ('{fr_sat}', '{CLUB_UNION}', '{UNION}', 'Freeroll Satellite', 'COMPLETED', 'MTT', 0, 0, true),
          ('{target_mtt}', '{CLUB_UNION}', '{UNION}', 'Target 50 MTT', 'REGISTERING', 'MTT', 50, 5, false);
        INSERT INTO public.tournament_players(id, tournament_id, user_id, club_id, status) VALUES
          ('{reg_sat}', '{fr_sat}', '{FRANK}', '{CLUB_UNION}', 'winner'),
          ('{reg_target}', '{target_mtt}', '{FRANK}', '{CLUB_UNION}', 'registered');
        INSERT INTO public.tournament_tickets(id, club_id, holder_id, value, status, source_refund_entitlement_id, redemption_mode) VALUES
          ('{tkt_award}', '{CLUB_UNION}', '{FRANK}', 25, 'issued', NULL, NULL),
          ('{tkt_ret}', '{CLUB_UNION}', '{FRANK}', 10, 'issued', '{ent_ret}', 'tournament_entry_only');
        INSERT INTO public.chip_ledger(id, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, tournament_id, status, metadata)
        VALUES (
          '{led_tkt_award}', 'prize_liability', '{fr_sat}', 'escrow', '{tkt_award}', 25, 'ticket_issue', '{CLUB_UNION}', '{fr_sat}', 'posted',
          jsonb_build_object('user_id', '{FRANK}', 'ticket_id', '{tkt_award}')
        );
        INSERT INTO public.chip_ledger(id, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, tournament_id, status, metadata)
        VALUES (
          '{led_seat_award}', 'prize_liability', '{fr_sat}', 'prize_liability', '{target_mtt}', 50, 'tournament_buyin', '{CLUB_UNION}', '{target_mtt}', 'posted',
          jsonb_build_object('user_id', '{FRANK}', 'registration_id', '{reg_target}')
        );
        INSERT INTO public.chip_ledger(id, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, tournament_id, status, metadata)
        VALUES ('{src_charge_ret}', 'escrow', '{tkt_ret}', 'prize_liability', '{fr_sat}', 10, 'ticket_redeem', '{CLUB_UNION}', '{fr_sat}', 'posted', jsonb_build_object('user_id', '{FRANK}', 'registration_id', '{reg_sat}'));
        INSERT INTO public.tournament_refund_entitlements(id, tournament_id, user_id, refund_wallet_club_id, gross, source_ledger_id, entitlement_kind, registration_id)
        VALUES ('{ent_ret}', '{fr_sat}', '{FRANK}', '{CLUB_UNION}', 10, '{src_charge_ret}', 'ticket_redeem', '{reg_sat}');
        INSERT INTO public.chip_ledger(id, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, tournament_id, status, metadata)
        VALUES (
          '{led_tkt_ret}', 'prize_liability', '{fr_sat}', 'escrow', '{tkt_ret}', 10, 'ticket_issue', '{CLUB_UNION}', '{fr_sat}', 'posted',
          jsonb_build_object('user_id', '{FRANK}', 'ticket_id', '{tkt_ret}', 'kind', 'tournament_entry_ticket_return', 'entitlement_id', '{ent_ret}')
        );
        """)
        check("Case H: freeroll satellite ticket creates 25.00 promo grant in ticket custody", f"SELECT c.amount FROM public.ca_promo_principal_custody c JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id WHERE g.source_ref = 'freeroll_win:{led_tkt_award}' AND c.kind = 'ticket' AND c.entity_id = '{tkt_award}'", "25")
        check("Case H: freeroll satellite direct seat creates 50.00 promo grant in target event custody & lot", f"SELECT l.remaining FROM public.ca_promo_event_principal_lots l JOIN public.ca_promo_play_through_grants g ON g.id = l.grant_id WHERE g.source_ref = 'freeroll_win:{led_seat_award}' AND l.tournament_id = '{target_mtt}'", "50")
        check("Case H: ticket refund return does NOT create a freeroll promo grant", f"SELECT count(*) FROM public.ca_promo_play_through_grants WHERE source_ref = 'freeroll_win:{led_tkt_ret}'", "0")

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
