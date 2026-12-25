#!/usr/bin/env python3
"""Native PostgreSQL 17 proof for Track 2:
Union min cashout standard, audit trail, club cashout cooldown guard,
operator promo health summary (human vs horse), and agent verified cashable breakdown.
"""

from __future__ import annotations

import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
PRIOR_MIGRATION = ROOT / "supabase/migrations/20261219211200_club_minimum_cashout_50_standard_and_per_club_setting.sql"
MIGRATION = ROOT / "supabase/migrations/20261221130500_union_min_cashout_audit_cooldown_and_operator_health.sql"
PG_BIN = os.environ.get("PG_BIN", "/opt/homebrew/opt/postgresql@17/bin")

MIDWAY_UNION = "fade0000-0000-0000-0000-000000000001"
CLUB_A = "a0000000-0000-0000-0000-000000000001"  # direct clubs.union_id
CLUB_B = "a0000000-0000-0000-0000-000000000002"  # joined via union_clubs
CLUB_STANDALONE = "a0000000-0000-0000-0000-000000000003"

UNION_OWNER = "10000000-0000-4000-8000-000000000010"
UNION_ADMIN = "10000000-0000-4000-8000-000000000011"
CLUB_OWNER = "10000000-0000-4000-8000-000000000001"
CLUB_ADMIN = "10000000-0000-4000-8000-000000000002"
AGENT = "10000000-0000-4000-8000-000000000003"
PLAYER = "10000000-0000-4000-8000-000000000004"
HORSE = "10000000-0000-4000-8000-000000000006"
OUTSIDER = "10000000-0000-4000-8000-000000000005"

# Import exact pre-image transition SQL from the existing club-minimum-cashout proof script
# so 20261219211200 installs cleanly and produces the verified live pre-images for 20261221130500.
sys.path.insert(0, str(ROOT / "scripts/ci"))
import importlib.util

_spec = importlib.util.spec_from_file_location(
    "test_club_minimum_cashout", ROOT / "scripts/ci/test-club-minimum-cashout.py"
)
assert _spec is not None and _spec.loader is not None
_prior_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_prior_mod)
PREIMAGE_TRANSITION_SQL = _prior_mod.PREIMAGE_TRANSITION_SQL


def pick_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Db:
    def __init__(self, port: int):
        self.port = port

    def run(self, sql: str, expect_error: bool = False) -> subprocess.CompletedProcess[str]:
        cmd = [
            f"{PG_BIN}/psql",
            "-h", "127.0.0.1",
            "-p", str(self.port),
            "-U", "postgres",
            "-d", "postgres",
            "-v", "ON_ERROR_STOP=1",
            "-At",
            "-c", sql,
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if not expect_error and res.returncode != 0:
            raise RuntimeError(f"psql failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}")
        return res

    def scalar(self, sql: str) -> str:
        return self.run(sql).stdout.strip().splitlines()[-1]


def main() -> int:
    print_postimage_only = "--print-postimage" in sys.argv
    base_tmp = os.environ.get("TMPDIR") or tempfile.gettempdir()
    pgdata = tempfile.mkdtemp(prefix="union-cashout-controls-pg17-", dir=base_tmp)
    port = pick_port()
    checks = 0

    def check(label: str, actual: object, expected: object) -> None:
        nonlocal checks
        checks += 1
        if actual != expected:
            raise AssertionError(f"FAIL {label}: actual={actual!r}, expected={expected!r}")
        print(f"PASS {label} (actual={actual!r})")

    try:
        subprocess.run(
            [f"{PG_BIN}/initdb", "-D", pgdata, "-U", "postgres", "-A", "trust", "--no-locale", "-E", "UTF8"],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        subprocess.run(
            [f"{PG_BIN}/pg_ctl", "-D", pgdata, "-o", f"-p {port} -k '' -h 127.0.0.1", "-l", f"{pgdata}/pg.log", "start"],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        db = Db(port)

        db.run("""
            CREATE ROLE anon NOLOGIN;
            CREATE ROLE authenticated NOLOGIN;
            CREATE ROLE service_role NOLOGIN;
            CREATE SCHEMA IF NOT EXISTS auth;
            CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
              SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$
              SELECT COALESCE(current_setting('app.test_session_live', true), '1') = '1';
            $$;
            CREATE TABLE public.profiles (
              id uuid PRIMARY KEY,
              display_name text,
              username text,
              is_horse boolean DEFAULT false
            );
            CREATE TABLE public.unions (
              id uuid PRIMARY KEY,
              name text NOT NULL,
              owner_id uuid NOT NULL,
              settings jsonb NOT NULL DEFAULT '{}'::jsonb,
              updated_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.union_admins (
              union_id uuid NOT NULL,
              user_id uuid NOT NULL,
              role text NOT NULL DEFAULT 'admin',
              PRIMARY KEY (union_id, user_id)
            );
            CREATE TABLE public.clubs (
              id uuid PRIMARY KEY,
              name text NOT NULL,
              owner_id uuid NOT NULL,
              union_id uuid,
              chip_treasury numeric(20,2) NOT NULL DEFAULT 0,
              settings jsonb NOT NULL DEFAULT '{"rake_cap":15,"default_rake_percent":5}'::jsonb,
              updated_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.union_clubs (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              union_id uuid NOT NULL,
              club_id uuid NOT NULL,
              joined_at timestamptz NOT NULL DEFAULT now()
            );
            CREATE TABLE public.club_members (
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              role text NOT NULL DEFAULT 'player',
              status text NOT NULL DEFAULT 'active',
              is_active boolean DEFAULT true,
              agent_id uuid,
              chip_balance numeric(20,2) NOT NULL DEFAULT 0,
              updated_at timestamptz DEFAULT now(),
              PRIMARY KEY (club_id, user_id)
            );
            CREATE TABLE public.agents (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              agent_wallet_balance numeric(20,2) NOT NULL DEFAULT 0,
              updated_at timestamptz DEFAULT now(),
              UNIQUE (club_id, user_id)
            );
            CREATE TABLE public.cashout_requests (
              id uuid PRIMARY KEY,
              club_id uuid NOT NULL,
              player_id uuid NOT NULL,
              agent_id uuid NOT NULL,
              amount numeric(20,2) NOT NULL,
              status text NOT NULL,
              player_note text,
              agent_note text,
              acknowledged_at timestamptz,
              completed_at timestamptz,
              cancelled_at timestamptz,
              created_at timestamptz NOT NULL,
              updated_at timestamptz NOT NULL
            );
            CREATE TABLE public.chip_escrow (
              id uuid PRIMARY KEY,
              cashout_request_id uuid NOT NULL,
              club_id uuid NOT NULL,
              player_id uuid NOT NULL,
              amount numeric(20,2) NOT NULL,
              table_id uuid,
              locked_at timestamptz NOT NULL,
              released_at timestamptz,
              release_type text
            );
            CREATE TABLE public.club_cashout_escalations (
              cashout_id uuid PRIMARY KEY
            );
            CREATE TABLE public.chip_ledger (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              idempotency_key text NOT NULL
            );
            CREATE TABLE public.chip_transactions (
              id uuid PRIMARY KEY,
              club_id uuid NOT NULL,
              from_user_id uuid,
              to_user_id uuid,
              amount numeric(20,2) NOT NULL,
              transaction_type text NOT NULL,
              notes text,
              related_cashout_id uuid,
              metadata jsonb,
              balance_after numeric(20,2),
              created_at timestamptz NOT NULL
            );
            CREATE TABLE public.accounting_cashier_events (
              id uuid PRIMARY KEY,
              contract_version int NOT NULL,
              cashout_id uuid NOT NULL,
              escrow_id uuid NOT NULL,
              source_transaction_id uuid NOT NULL,
              source_ledger_id uuid NOT NULL,
              invoice_id uuid NOT NULL,
              event_slot text NOT NULL,
              event_kind text NOT NULL,
              hold_event_id uuid,
              hold_invoice_id uuid,
              club_id uuid NOT NULL,
              player_id uuid NOT NULL,
              assigned_agent_id uuid NOT NULL,
              actor_user_id uuid,
              actor_role text NOT NULL,
              ledger_actor_user_id uuid NOT NULL,
              issuer_representative_id uuid NOT NULL,
              issuer_name text NOT NULL,
              player_name text NOT NULL,
              audience_user_ids uuid[] NOT NULL,
              op_id uuid NOT NULL,
              operation_fingerprint jsonb NOT NULL,
              accepted_note text,
              transaction_note text,
              amount numeric(20,2) NOT NULL,
              ledger_from_type text NOT NULL,
              ledger_from_entity_id uuid NOT NULL,
              ledger_to_type text NOT NULL,
              ledger_to_entity_id uuid NOT NULL,
              wallet_owner_id uuid NOT NULL,
              wallet_before numeric(20,2) NOT NULL,
              wallet_after numeric(20,2) NOT NULL,
              occurred_at timestamptz NOT NULL,
              issued_at timestamptz NOT NULL
            );
            CREATE TABLE public.settlement_invoices (
              id uuid PRIMARY KEY,
              club_id uuid NOT NULL,
              invoice_type text NOT NULL,
              from_entity_type text NOT NULL,
              from_entity_id text NOT NULL,
              to_entity_type text NOT NULL,
              to_entity_id text NOT NULL,
              gross_amount numeric(20,2) NOT NULL,
              net_amount numeric(20,2) NOT NULL,
              deductions numeric(20,2) NOT NULL,
              breakdown jsonb NOT NULL,
              status text NOT NULL,
              chips_transferred boolean NOT NULL,
              transferred_at timestamptz,
              source_ledger_id uuid,
              notes text,
              created_at timestamptz NOT NULL,
              updated_at timestamptz NOT NULL
            );
            CREATE TABLE public.audit_trail (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              actor_id uuid,
              actor_role text,
              action text,
              target_type text,
              target_id uuid,
              club_id uuid,
              before_state jsonb,
              after_state jsonb,
              created_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.ca_promo_play_through_grants (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              amount numeric NOT NULL,
              remaining numeric NOT NULL,
              multiplier numeric NOT NULL DEFAULT 4,
              source_kind text NOT NULL DEFAULT 'club_promo',
              source_ref text NOT NULL,
              cycle_started_at timestamptz NOT NULL DEFAULT now(),
              granted_at timestamptz NOT NULL DEFAULT now(),
              expires_at timestamptz,
              closed_at timestamptz,
              close_reason text
            );
            CREATE TABLE public.ca_promo_profit_gates (
              grant_id uuid PRIMARY KEY,
              unlocked_at timestamptz
            );
            CREATE TABLE public.ca_promo_profit_overrides (
              grant_id uuid PRIMARY KEY,
              reviewed_by uuid NOT NULL,
              reason text NOT NULL,
              overridden_at timestamptz NOT NULL DEFAULT now()
            );
            CREATE TABLE public.ca_promo_profit_custody (
              grant_id uuid NOT NULL,
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              kind text NOT NULL DEFAULT 'player_wallet',
              entity_id uuid NOT NULL,
              amount numeric NOT NULL,
              PRIMARY KEY (grant_id, club_id, user_id, kind, entity_id)
            );
            CREATE TABLE public.rakeback_periods (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              user_id uuid NOT NULL,
              club_id uuid NOT NULL,
              period_start date NOT NULL,
              period_end date NOT NULL,
              rake_generated numeric(15,2) DEFAULT 0,
              rakeback_rate numeric(5,4) DEFAULT 0.10,
              rakeback_amount numeric(15,2) DEFAULT 0,
              status text DEFAULT 'pending',
              paid_at timestamptz,
              created_at timestamptz DEFAULT now()
            );

            CREATE OR REPLACE FUNCTION public.fn_is_union_operator(p_union_id uuid, p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
              SELECT p_user_id IS NOT NULL AND (
                EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_union_id AND u.owner_id = p_user_id)
                OR EXISTS (SELECT 1 FROM public.union_admins ua WHERE ua.union_id = p_union_id AND ua.user_id = p_user_id)
              );
            $$;
            CREATE OR REPLACE FUNCTION public.fn_club_role(p_user_id uuid, p_club_id uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
              SELECT CASE WHEN EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = p_user_id) THEN 'owner'
                     ELSE (SELECT m.role FROM public.club_members m WHERE m.user_id = p_user_id AND m.club_id = p_club_id LIMIT 1) END;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_is_club_staff(p_club_id uuid, p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
              SELECT p_user_id IS NOT NULL AND (
                EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = p_club_id AND m.user_id = p_user_id
                  AND COALESCE(m.is_active, true) AND COALESCE(m.status, 'active') IN ('active', 'approved')
                  AND m.role IN ('owner', 'co_owner', 'admin'))
                OR EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = p_user_id)
              );
            $$;
            CREATE OR REPLACE FUNCTION public.fn_cashier_lock_authority(uuid, uuid, uuid, uuid) RETURNS void LANGUAGE sql AS $$ SELECT; $$;
            CREATE OR REPLACE FUNCTION public.fn_club_cashier_can_transact(p_club_id uuid, p_actor uuid, p_player uuid) RETURNS boolean LANGUAGE sql AS $$
              SELECT EXISTS (
                SELECT 1 FROM public.club_members m
                 WHERE m.club_id = p_club_id AND m.user_id = p_player AND m.agent_id = p_actor
              ) OR public.fn_ca_is_club_staff(p_club_id, p_actor);
            $$;
            CREATE OR REPLACE FUNCTION public.fn_club_bank_role(p_club_id uuid, p_user_id uuid) RETURNS text LANGUAGE sql AS $$
              SELECT public.fn_club_role(p_user_id, p_club_id);
            $$;
            CREATE OR REPLACE FUNCTION public.fn_club_notice_role(p_club_id uuid, p_user_id uuid) RETURNS text LANGUAGE sql AS $$
              SELECT public.fn_club_role(p_user_id, p_club_id);
            $$;
            CREATE OR REPLACE FUNCTION public.fn_ensure_agent_row(p_club_id uuid, p_user_id uuid, p_role text) RETURNS uuid LANGUAGE plpgsql AS $$
            DECLARE v_id uuid;
            BEGIN
              INSERT INTO public.agents(club_id, user_id, agent_wallet_balance) VALUES (p_club_id, p_user_id, 0)
              ON CONFLICT (club_id, user_id) DO NOTHING;
              SELECT id INTO v_id FROM public.agents WHERE club_id = p_club_id AND user_id = p_user_id;
              RETURN v_id;
            END;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_declare_ledger(p_cat text, p_cp text, p_entity uuid, p_meta jsonb, p_key text, p_note text) RETURNS void LANGUAGE plpgsql AS $$
            BEGIN
              PERFORM set_config('app.ledger_idempotency_key', COALESCE(p_key, ''), true);
            END;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_trg_write_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
              IF COALESCE(current_setting('app.ledger_idempotency_key', true), '') <> '' THEN
                INSERT INTO public.chip_ledger(idempotency_key) VALUES (current_setting('app.ledger_idempotency_key', true));
              END IF;
              RETURN NEW;
            END;
            $$;
            CREATE TRIGGER trg_cm_ledger AFTER UPDATE OF chip_balance ON public.club_members FOR EACH ROW EXECUTE FUNCTION public.fn_trg_write_ledger();
            CREATE TRIGGER trg_ag_ledger AFTER UPDATE OF agent_wallet_balance ON public.agents FOR EACH ROW EXECUTE FUNCTION public.fn_trg_write_ledger();
            CREATE OR REPLACE FUNCTION public.fn_notify_display_name(p_user uuid) RETURNS text LANGUAGE sql AS $$
              SELECT COALESCE((SELECT display_name FROM public.profiles WHERE id = p_user), 'Player');
            $$;
            CREATE OR REPLACE FUNCTION public.fn_cashier_event_payload(e public.accounting_cashier_events) RETURNS jsonb LANGUAGE sql AS $$
              SELECT jsonb_build_object('event_id', e.id, 'event_kind', e.event_kind, 'amount', e.amount);
            $$;
            CREATE OR REPLACE FUNCTION public.fn_cashier_operation_receipt(p_event_id uuid, p_replayed boolean) RETURNS jsonb LANGUAGE sql AS $$
              SELECT jsonb_build_object(
                'success', true,
                'replayed', p_replayed,
                'event_id', e.id,
                'cashout_id', e.cashout_id,
                'event_kind', e.event_kind,
                'amount', round(e.amount, 2)::text
              ) FROM public.accounting_cashier_events e WHERE e.id = p_event_id;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_summary(p_club_id uuid, p_user_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
            DECLARE
              v_wallet numeric := 0;
              v_locked numeric := 0;
              v_profit numeric := 0;
              v_open integer := 0;
            BEGIN
              SELECT COALESCE(m.chip_balance, 0) INTO v_wallet FROM public.club_members m WHERE m.club_id = p_club_id AND m.user_id = p_user_id;
              SELECT COALESCE(sum(g.remaining), 0), count(*)::integer INTO v_locked, v_open
                FROM public.ca_promo_play_through_grants g
               WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL AND g.remaining > 0;
              SELECT COALESCE(sum(c.amount), 0) INTO v_profit
                FROM public.ca_promo_profit_custody c
                JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
                LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = c.grant_id
               WHERE c.club_id = p_club_id AND c.user_id = p_user_id AND c.amount > 0 AND o.grant_id IS NULL;
              RETURN jsonb_build_object(
                'wallet', v_wallet,
                'cashable', GREATEST(v_wallet - v_locked - v_profit, 0),
                'locked', v_locked,
                'profit_locked', v_profit,
                'percent', CASE WHEN v_locked <= 0 THEN 100 ELSE 25 END,
                'fee_remaining', v_locked * 3,
                'open_grants', v_open,
                'integrity_held', 0
              );
            END;
            $$;
        """)

        db.run(PREIMAGE_TRANSITION_SQL)
        db.run("""
            CREATE OR REPLACE FUNCTION public.fn_cashout_request_v2(p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
             RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
            AS $$ SELECT public.fn_cashier_cashout_transition('hold', p_club_id, NULL, p_amount, p_expected_actor_id, p_op_id, p_note); $$;
            CREATE OR REPLACE FUNCTION public.fn_cashout_approve_v2(p_cashout_id uuid, p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
             RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
            AS $$ SELECT public.fn_cashier_cashout_transition('approval', p_club_id, p_cashout_id, p_amount, p_expected_actor_id, p_op_id, p_note); $$;
            CREATE OR REPLACE FUNCTION public.fn_cashout_release_v2(p_cashout_id uuid, p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
             RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
            AS $$ SELECT public.fn_cashier_cashout_transition('release', p_club_id, p_cashout_id, p_amount, p_expected_actor_id, p_op_id, p_note); $$;
        """)

        # Seed baseline entities before prior migration.
        db.run(f"""
            INSERT INTO public.profiles(id, display_name, username, is_horse) VALUES
              ('{UNION_OWNER}', 'Union Lead', 'unionlead', false),
              ('{UNION_ADMIN}', 'Union Admin', 'unionadmin', false),
              ('{CLUB_OWNER}', 'Club Owner', 'clubowner', false),
              ('{CLUB_ADMIN}', 'Club Admin', 'clubadmin', false),
              ('{AGENT}', 'Agent One', 'agentone', false),
              ('{PLAYER}', 'Human Player', 'humanplayer', false),
              ('{HORSE}', 'AI Horse', 'aihorse', true),
              ('{OUTSIDER}', 'Outsider', 'outsider', false);
            INSERT INTO public.unions(id, name, owner_id, settings) VALUES
              ('{MIDWAY_UNION}', 'Midway Union', '{UNION_OWNER}', '{{"eco_rate":0.1}}'::jsonb);
            INSERT INTO public.union_admins(union_id, user_id, role) VALUES
              ('{MIDWAY_UNION}', '{UNION_ADMIN}', 'admin');
            INSERT INTO public.clubs(id, name, owner_id, union_id, settings) VALUES
              ('{CLUB_A}', 'Alpha Club', '{CLUB_OWNER}', '{MIDWAY_UNION}', '{{"rake_cap":15}}'::jsonb),
              ('{CLUB_B}', 'Beta Club', '{CLUB_OWNER}', NULL, '{{"rake_cap":15}}'::jsonb),
              ('{CLUB_STANDALONE}', 'Solo Club', '{CLUB_OWNER}', NULL, '{{"rake_cap":15}}'::jsonb);
            INSERT INTO public.union_clubs(union_id, club_id) VALUES
              ('{MIDWAY_UNION}', '{CLUB_A}'),
              ('{MIDWAY_UNION}', '{CLUB_B}');
            INSERT INTO public.club_members(club_id, user_id, role, agent_id, chip_balance) VALUES
              ('{CLUB_A}', '{CLUB_OWNER}', 'owner', NULL, 1000),
              ('{CLUB_A}', '{CLUB_ADMIN}', 'admin', NULL, 1000),
              ('{CLUB_A}', '{AGENT}', 'agent', '{CLUB_OWNER}', 1000),
              ('{CLUB_A}', '{PLAYER}', 'player', '{AGENT}', 500),
              ('{CLUB_A}', '{HORSE}', 'player', '{AGENT}', 500),
              ('{CLUB_B}', '{CLUB_OWNER}', 'owner', NULL, 1000),
              ('{CLUB_B}', '{PLAYER}', 'player', '{CLUB_OWNER}', 500),
              ('{CLUB_STANDALONE}', '{CLUB_OWNER}', 'owner', NULL, 1000),
              ('{CLUB_STANDALONE}', '{PLAYER}', 'player', '{CLUB_OWNER}', 500);
        """)

        # Apply prior migration 20261219211200 to establish the exact live pre-images!
        db.run(PRIOR_MIGRATION.read_text())

        # Verify all 3 live production pre-image MD5s match BEFORE our migration.
        check(
            "Pre-image MD5 fn_club_min_cashout_setting",
            db.scalar("SELECT md5(pg_get_functiondef('public.fn_club_min_cashout_setting(uuid)'::regprocedure))"),
            "e136aaf7e3567b7acd1ee7c329d87875",
        )
        check(
            "Pre-image MD5 fn_set_club_min_cashout",
            db.scalar("SELECT md5(pg_get_functiondef('public.fn_set_club_min_cashout(uuid,numeric)'::regprocedure))"),
            "33b1cccd1b7178fcc1a9f36d3a00a63c",
        )
        check(
            "Pre-image MD5 fn_cashier_cashout_transition",
            db.scalar("SELECT md5(pg_get_functiondef('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure))"),
            "bf5c5df41d7e7189fbf01c1c0f577baa",
        )

        if print_postimage_only:
            mig_text = MIGRATION.read_text()
            mig_no_post = mig_text.split("DO $postimage$")[0] + "\nCOMMIT;\n"
            db.run(mig_no_post)
            for sig in [
                "public.fn_club_min_cashout_setting(uuid)",
                "public.fn_set_club_min_cashout(uuid,numeric)",
                "public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)",
            ]:
                h = db.scalar(f"SELECT md5(pg_get_functiondef('{sig}'::regprocedure))")
                print(f"POSTIMAGE {sig}: {h}")
            return 0

        # Apply our real migration (runs preimage pin, DDL, probes, postimage pin, postcheck).
        db.run(MIGRATION.read_text())

        # Verify @live-proof passes.
        live_proof = db.scalar("""
            SELECT (
              to_regclass('public.ca_cashout_settings_audit') IS NOT NULL
              AND to_regprocedure('public.fn_cashout_settings_audit_history(text,uuid,integer)') IS NOT NULL
              AND to_regprocedure('public.fn_union_min_cashout_setting(uuid)') IS NOT NULL
              AND to_regprocedure('public.fn_set_union_min_cashout(uuid,numeric)') IS NOT NULL
              AND to_regprocedure('public.fn_club_effective_cashout_cooldown_hours(uuid)') IS NOT NULL
              AND to_regprocedure('public.fn_set_club_cashout_cooldown(uuid,integer)') IS NOT NULL
              AND to_regprocedure('public.fn_ca_promo_operator_health_summary(text,uuid)') IS NOT NULL
              AND to_regprocedure('public.fn_cashier_player_cashout_verification(uuid,uuid)') IS NOT NULL
              AND position('UNION_CASHOUT_CONTROLS_20261221' IN pg_get_functiondef('public.fn_club_min_cashout_setting(uuid)'::regprocedure)) > 0
              AND position('UNION_CASHOUT_CONTROLS_20261221' IN pg_get_functiondef('public.fn_set_club_min_cashout(uuid,numeric)'::regprocedure)) > 0
              AND position('UNION_CASHOUT_CONTROLS_20261221' IN pg_get_functiondef('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure)) > 0
            )::text;
        """)
        check("Migration @live-proof passes", live_proof, "true")

        # ------------------------------------------------------------------
        # 1. Union Min Cashout Standard + Inheritance + Club Override + Auth
        # ------------------------------------------------------------------
        # Non-operator is refused
        non_op_read = db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{OUTSIDER}', false);
            SELECT COALESCE(public.fn_union_min_cashout_setting('{MIDWAY_UNION}')::text, 'NULL');
        """)
        check("Non-operator cannot read union min cashout", non_op_read, "NULL")

        non_op_write = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{OUTSIDER}', false);
            SELECT public.fn_set_union_min_cashout('{MIDWAY_UNION}', 100);
        """))
        check("Non-operator refused fn_set_union_min_cashout", non_op_write.get("reason"), "not_a_union_operator")

        # Club B sets an explicit club override of 25 before union raises standard to 100
        club_b_override = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{CLUB_OWNER}', false);
            SELECT public.fn_set_club_min_cashout('{CLUB_B}', 25);
        """))
        check("Club B sets custom min cashout to 25", club_b_override["min_cashout"], 25)

        # Union admin sets union standard to 100 -> Club A inherits 100, Club B keeps 25
        u_set = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{UNION_ADMIN}', false);
            SELECT public.fn_set_union_min_cashout('{MIDWAY_UNION}', 100);
        """))
        check("Union admin updates union min_cashout to 100", u_set["min_cashout"], 100)
        check("Union eco_rate preserved", db.scalar(f"SELECT settings->>'eco_rate' FROM public.unions WHERE id='{MIDWAY_UNION}'"), "0.1")

        clubs_by_id = {c["club_id"]: c for c in u_set["clubs"]}
        check("Club A inherits union standard 100", clubs_by_id[CLUB_A]["effective_min_cashout"], 100)
        check("Club A source is union_default", clubs_by_id[CLUB_A]["source"], "union_default")
        check("Club B retains club override 25", clubs_by_id[CLUB_B]["effective_min_cashout"], 25)
        check("Club B source is club", clubs_by_id[CLUB_B]["source"], "club")

        # Union owner resets union standard to NULL (platform default 50)
        u_reset = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{UNION_OWNER}', false);
            SELECT public.fn_set_union_min_cashout('{MIDWAY_UNION}', NULL);
        """))
        check("Union reset returns default 50", u_reset["min_cashout"], 50)
        check("Union reset is_custom=False", u_reset["is_custom"], False)
        clubs_after_reset = {c["club_id"]: c for c in u_reset["clubs"]}
        check("Club A returns to 50 after union reset", clubs_after_reset[CLUB_A]["effective_min_cashout"], 50)

        # ------------------------------------------------------------------
        # 2. Audit Log Records Club & Union Changes + Access Control
        # ------------------------------------------------------------------
        union_audit = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{UNION_OWNER}', false);
            SELECT public.fn_cashout_settings_audit_history('union', '{MIDWAY_UNION}', 10);
        """))
        check("Union audit history ok", union_audit["ok"], True)
        check("Union audit recorded 2 changes (50->100, 100->NULL)", len(union_audit["entries"]), 2)
        check("Latest union audit entry is reset to NULL", union_audit["entries"][0]["new_value"], None)
        check("Latest union audit actor_name populated", union_audit["entries"][0]["actor_name"], "Union Lead")

        outsider_audit = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{OUTSIDER}', false);
            SELECT public.fn_cashout_settings_audit_history('club', '{CLUB_B}', 10);
        """))
        check("Outsider refused club audit history", outsider_audit["reason"], "not_authorized")

        club_b_audit = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{CLUB_OWNER}', false);
            SELECT public.fn_cashout_settings_audit_history('club', '{CLUB_B}', 10);
        """))
        check("Club B audit recorded min_cashout change", len(club_b_audit["entries"]), 1)
        check("Club B audit setting_key=min_cashout", club_b_audit["entries"][0]["setting_key"], "min_cashout")
        check("Club B audit new_value=25", club_b_audit["entries"][0]["new_value"], 25)

        # ------------------------------------------------------------------
        # 3. Club Cash-Out Cooldown Guard + Audit Logging
        # ------------------------------------------------------------------
        # Invalid cooldown refused
        bad_cd = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{CLUB_ADMIN}', false);
            SELECT public.fn_set_club_cashout_cooldown('{CLUB_A}', 200);
        """))
        check("Cooldown > 168 refused", bad_cd["reason"], "invalid_cooldown")

        # Set 24h cooldown on Club A
        cd_set = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{CLUB_ADMIN}', false);
            SELECT public.fn_set_club_cashout_cooldown('{CLUB_A}', 24);
        """))
        check("Club A cooldown set to 24h", cd_set["cashout_cooldown_hours"], 24)
        check("Club A setting reader includes cashout_cooldown_hours=24",
              json.loads(db.scalar(f"SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false); SELECT public.fn_club_min_cashout_setting('{CLUB_A}');"))["cashout_cooldown_hours"],
              24)

        # Club A audit recorded cooldown change
        club_a_audit = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{CLUB_OWNER}', false);
            SELECT public.fn_cashout_settings_audit_history('club', '{CLUB_A}', 10);
        """))
        check("Club A audit recorded cashout_cooldown_hours", club_a_audit["entries"][0]["setting_key"], "cashout_cooldown_hours")
        check("Club A audit new_value=24", club_a_audit["entries"][0]["new_value"], 24)

        # First cashout hold (50) succeeds, then Agent approves it
        hold1 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_A}', 50.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000001', 'first');
        """))
        check("First cashout hold succeeds", hold1["success"], True)
        app1 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{AGENT}', false);
            SELECT public.fn_cashout_approve_v2('{hold1["cashout_id"]}', '{CLUB_A}', 50.00, '{AGENT}', 'c0000000-0000-4000-8000-000000000002', 'paid');
        """))
        check("First cashout approved", app1["success"], True)

        # Second cashout immediately inside 24h cooldown is BLOCKED with cashier_cooldown_active + ISO UTC DETAIL
        blocked_res = db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_A}', 50.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000003', 'too soon');
        """, expect_error=True)
        check("Second cashout inside cooldown fails", blocked_res.returncode != 0, True)
        check("Error contains cashier_cooldown_active", "cashier_cooldown_active" in blocked_res.stderr, True)
        check("Error DETAIL has ISO UTC timestamp", "DETAIL:" in blocked_res.stderr and "Z" in blocked_res.stderr, True)

        # Replay of first hold op_id STILL succeeds even during cooldown!
        replay1 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_A}', 50.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000001', 'first');
        """))
        check("Idempotent replay still succeeds inside cooldown", replay1["replayed"], True)

        # Backdate approved cashout past 24h -> second cashout now succeeds!
        db.run(f"""
            UPDATE public.cashout_requests
               SET completed_at = clock_timestamp() - interval '25 hours',
                   updated_at = clock_timestamp() - interval '25 hours'
             WHERE id = '{hold1["cashout_id"]}';
        """)
        hold2 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_A}', 50.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000004', 'after cooldown');
        """))
        check("Cashout succeeds after 24h cooldown expires", hold2["success"], True)

        # Also test disabling cooldown (0) allows immediate cashout after approval
        app2 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{AGENT}', false);
            SELECT public.fn_cashout_approve_v2('{hold2["cashout_id"]}', '{CLUB_A}', 50.00, '{AGENT}', 'c0000000-0000-4000-8000-000000000005', 'paid 2');
        """))
        check("Second cashout approved", app2["success"], True)
        db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{CLUB_OWNER}', false);
            SELECT public.fn_set_club_cashout_cooldown('{CLUB_A}', 0);
        """)
        hold3 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_A}', 50.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000006', 'cooldown disabled');
        """))
        check("Cashout succeeds immediately when cooldown is 0", hold3["success"], True)

        # ------------------------------------------------------------------
        # 4. Operator Promo & Cash-Out Health Summary (Human vs AI Horse)
        # ------------------------------------------------------------------
        g_human_soon = "d0000000-0000-4000-8000-000000000001"
        g_human_later = "d0000000-0000-4000-8000-000000000002"
        g_horse = "d0000000-0000-4000-8000-000000000003"
        db.run(f"""
            INSERT INTO public.ca_promo_play_through_grants(id, club_id, user_id, amount, remaining, source_ref, expires_at) VALUES
              ('{g_human_soon}', '{CLUB_A}', '{PLAYER}', 100.00, 80.00, 'ref-h-1', clock_timestamp() + interval '3 days'),
              ('{g_human_later}', '{CLUB_B}', '{PLAYER}', 60.00, 60.00, 'ref-h-2', clock_timestamp() + interval '20 days'),
              ('{g_horse}', '{CLUB_A}', '{HORSE}', 200.00, 200.00, 'ref-ai-1', clock_timestamp() + interval '2 days');
            INSERT INTO public.ca_promo_profit_gates(grant_id, unlocked_at) VALUES
              ('{g_human_soon}', NULL),
              ('{g_horse}', NULL);
            INSERT INTO public.ca_promo_profit_custody(grant_id, club_id, user_id, kind, entity_id, amount) VALUES
              ('{g_human_soon}', '{CLUB_A}', '{PLAYER}', 'player_wallet', '{PLAYER}', 35.50),
              ('{g_horse}', '{CLUB_A}', '{HORSE}', 'player_wallet', '{HORSE}', 99.00);
        """)

        # Union health summary aggregates both Club A & Club B, separates human vs horse
        u_health = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{UNION_OWNER}', false);
            SELECT public.fn_ca_promo_operator_health_summary('union', '{MIDWAY_UNION}');
        """))
        check("Union health ok", u_health["ok"], True)
        check("Union health human_open_grants=2", u_health["human_open_grants"], 2)
        check("Union health human_locked_principal=140.00", float(u_health["human_locked_principal"]), 140.0)
        check("Union health human_profit_locked=35.50 (excludes horse)", float(u_health["human_profit_locked"]), 35.5)
        check("Union health human_expiring_7d_grants=1", u_health["human_expiring_7d_grants"], 1)
        check("Union health human_expiring_7d_amount=80.00", float(u_health["human_expiring_7d_amount"]), 80.0)
        check("Union health horse_open_grants=1", u_health["horse_open_grants"], 1)
        check("Union health horse_locked_principal=200.00", float(u_health["horse_locked_principal"]), 200.0)
        check("Union health pending_cashouts_count=1", u_health["pending_cashouts_count"], 1)
        check("Union health pending_cashouts_amount=50.00", float(u_health["pending_cashouts_amount"]), 50.0)
        check("Union health clubs_total=2", u_health["clubs_total"], 2)
        check("Union health clubs_custom_min_cashout=1 (Club B)", u_health["clubs_custom_min_cashout"], 1)
        check("Union health clubs_standard_min_cashout=1 (Club A)", u_health["clubs_standard_min_cashout"], 1)

        # Club health summary scopes strictly to Club A
        c_health = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{CLUB_ADMIN}', false);
            SELECT public.fn_ca_promo_operator_health_summary('club', '{CLUB_A}');
        """))
        check("Club A health human_open_grants=1", c_health["human_open_grants"], 1)
        check("Club A health human_locked_principal=80.00", float(c_health["human_locked_principal"]), 80.0)

        # Outsider refused health summary
        bad_health = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{OUTSIDER}', false);
            SELECT public.fn_ca_promo_operator_health_summary('union', '{MIDWAY_UNION}');
        """))
        check("Outsider refused operator health summary", bad_health["reason"], "not_authorized")

        # ------------------------------------------------------------------
        # 5. Agent Verified Cashable Breakdown RPC
        # ------------------------------------------------------------------
        db.run(f"""
            INSERT INTO public.rakeback_periods(user_id, club_id, period_start, period_end, rake_generated, rakeback_rate, rakeback_amount, status) VALUES
              ('{PLAYER}', '{CLUB_A}', '2026-12-07', '2026-12-13', 200.00, 0.15, 30.00, 'pending'),
              ('{PLAYER}', '{CLUB_A}', '2026-11-30', '2026-12-06', 100.00, 0.15, 15.00, 'paid');
        """)

        # Assigned agent reads player breakdown
        ver_agent = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{AGENT}', false);
            SELECT public.fn_cashier_player_cashout_verification('{CLUB_A}', '{PLAYER}');
        """))
        check("Agent verification ok", ver_agent["ok"], True)
        check("Player wallet is 350 (500 - 50 - 50 - 50)", float(ver_agent["wallet"]), 350.0)
        check("Player locked is 80", float(ver_agent["locked"]), 80.0)
        check("Player profit_locked is 35.50", float(ver_agent["profit_locked"]), 35.5)
        check("Player cashable is 234.50", float(ver_agent["cashable"]), 234.5)
        check("Player pending_rakeback is 30.00 (excludes paid)", float(ver_agent["pending_rakeback"]), 30.0)
        check("Effective min cashout is 50.00", float(ver_agent["effective_min_cashout"]), 50.0)

        # Club staff also authorized
        ver_staff = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{CLUB_OWNER}', false);
            SELECT public.fn_cashier_player_cashout_verification('{CLUB_A}', '{PLAYER}');
        """))
        check("Club staff verification ok", ver_staff["ok"], True)

        # Outsider / plain player refused
        ver_player = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashier_player_cashout_verification('{CLUB_A}', '{PLAYER}');
        """))
        check("Plain player refused staff/agent verification RPC", ver_player["reason"], "not_authorized")

        print(f"\nALL {checks} NATIVE PG17 CHECKS PASSED.")
        return 0
    finally:
        subprocess.run(
            [f"{PG_BIN}/pg_ctl", "-D", pgdata, "-m", "immediate", "stop"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        shutil.rmtree(pgdata, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
