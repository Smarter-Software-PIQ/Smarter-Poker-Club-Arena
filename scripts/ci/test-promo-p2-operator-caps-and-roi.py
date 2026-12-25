#!/usr/bin/env python3
"""Native PostgreSQL 17 proof for Phase 2 Track B:
Operator Risk Controls, Max Cash-Out Caps, Stale Cash-Out Auto-Return TTL,
Union Rescue Escalation, Expiring-Soon Human Drill-Down, Per-Player Promo
Forensic Ledger, Freeroll Shared-Device/IP Farming Guard, Promo ROI Analytics,
CSV Audit Export, and Per-Campaign Promo Multiplier/Expiry Presets.
"""

from __future__ import annotations

import importlib.util
import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG_MIN = ROOT / "supabase/migrations/20261219211200_club_minimum_cashout_50_standard_and_per_club_setting.sql"
MIG_P1 = ROOT / "supabase/migrations/20261221130500_union_min_cashout_audit_cooldown_and_operator_health.sql"
MIG_P2 = ROOT / "supabase/migrations/20261221210500_promo_p2_operator_caps_drilldown_sla_farming_roi_presets.sql"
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
PLAYER_A = "10000000-0000-4000-8000-000000000004"
PLAYER_B = "10000000-0000-4000-8000-000000000007"
PLAYER_C = "10000000-0000-4000-8000-000000000008"
HORSE = "10000000-0000-4000-8000-000000000006"
OUTSIDER = "10000000-0000-4000-8000-000000000005"

sys.path.insert(0, str(ROOT / "scripts/ci"))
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

    def run_file(self, path: pathlib.Path) -> None:
        cmd = [
            f"{PG_BIN}/psql",
            "-h", "127.0.0.1",
            "-p", str(self.port),
            "-U", "postgres",
            "-d", "postgres",
            "-v", "ON_ERROR_STOP=1",
            "-f", str(path),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode != 0:
            raise RuntimeError(f"psql -f {path} failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}")


def main() -> int:
    print_postimage_only = "--print-postimage" in sys.argv
    base_tmp = os.environ.get("TMPDIR") or tempfile.gettempdir()
    pgdata = tempfile.mkdtemp(prefix="promo-p2-operator-risk-pg17-", dir=base_tmp)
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
            [
                f"{PG_BIN}/pg_ctl", "-D", pgdata,
                "-o", f"-p {port} -c unix_socket_directories='' -h 127.0.0.1",
                "-l", f"{pgdata}/pg.log", "start",
            ],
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
            CREATE TABLE public.club_notice_board (
              id uuid PRIMARY KEY,
              club_id uuid NOT NULL,
              author_id uuid NOT NULL,
              content text NOT NULL,
              status text NOT NULL,
              is_pinned boolean NOT NULL DEFAULT false,
              is_deleted boolean NOT NULL DEFAULT false,
              cashout_id uuid,
              created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
              updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
            );
            CREATE TABLE public.club_notice_board_audit (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              notice_id uuid NOT NULL,
              actor_id uuid NOT NULL,
              action text NOT NULL,
              after_row jsonb,
              created_at timestamptz NOT NULL DEFAULT clock_timestamp()
            );
            CREATE TABLE public.club_cashout_escalations (
              cashout_id uuid PRIMARY KEY,
              notice_id uuid NOT NULL UNIQUE,
              club_id uuid NOT NULL,
              actor_id uuid NOT NULL,
              op_id uuid NOT NULL,
              created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
              UNIQUE (actor_id, op_id)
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
              fee_target numeric GENERATED ALWAYS AS (round(amount * multiplier, 4)) STORED,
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
            CREATE TABLE public.anti_cheat_device_sightings (
              user_id uuid NOT NULL,
              device_id text NOT NULL,
              ip text NOT NULL DEFAULT '',
              user_agent text,
              first_seen timestamptz NOT NULL DEFAULT now(),
              last_seen timestamptz NOT NULL DEFAULT now(),
              hits integer NOT NULL DEFAULT 1,
              PRIMARY KEY (user_id, device_id, ip)
            );
            CREATE TABLE public.anti_farming_ips (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              user_id uuid NOT NULL,
              ip_address text NOT NULL,
              action_type text NOT NULL DEFAULT 'freeroll',
              amount integer NOT NULL DEFAULT 0,
              created_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.abuse_logs (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              user_id uuid,
              action text,
              severity text DEFAULT 'low',
              details jsonb DEFAULT '{}'::jsonb,
              ip_address text,
              fingerprint text,
              resolved boolean DEFAULT false,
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
        """)

        db.run(f"""
            INSERT INTO public.profiles(id, display_name, username, is_horse) VALUES
              ('{UNION_OWNER}', 'Union Lead', 'unionlead', false),
              ('{UNION_ADMIN}', 'Union Admin', 'unionadmin', false),
              ('{CLUB_OWNER}', 'Club Owner', 'clubowner', false),
              ('{CLUB_ADMIN}', 'Club Admin', 'clubadmin', false),
              ('{AGENT}', 'Agent One', 'agentone', false),
              ('{PLAYER_A}', 'Alice Human', 'alicehuman', false),
              ('{PLAYER_B}', 'Bob Human', 'bobhuman', false),
              ('{PLAYER_C}', 'Carol Clean', 'carolclean', false),
              ('{HORSE}', 'AI Horse', 'aihorse', true),
              ('{OUTSIDER}', 'Outsider', 'outsider', false);
            INSERT INTO public.unions(id, name, owner_id, settings) VALUES
              ('{MIDWAY_UNION}', 'Midway Union', '{UNION_OWNER}', '{{"eco_rate":0.1}}'::jsonb);
            INSERT INTO public.union_admins(union_id, user_id, role) VALUES
              ('{MIDWAY_UNION}', '{UNION_ADMIN}', 'admin');
            INSERT INTO public.clubs(id, name, owner_id, union_id, chip_treasury, settings) VALUES
              ('{CLUB_A}', 'Alpha Club', '{CLUB_OWNER}', '{MIDWAY_UNION}', 5000, '{{"rake_cap":15}}'::jsonb),
              ('{CLUB_B}', 'Beta Club', '{CLUB_OWNER}', NULL, 5000, '{{"rake_cap":15}}'::jsonb),
              ('{CLUB_STANDALONE}', 'Solo Club', '{CLUB_OWNER}', NULL, 5000, '{{"rake_cap":15}}'::jsonb);
            INSERT INTO public.union_clubs(union_id, club_id) VALUES
              ('{MIDWAY_UNION}', '{CLUB_A}'),
              ('{MIDWAY_UNION}', '{CLUB_B}');
            INSERT INTO public.club_members(club_id, user_id, role, agent_id, chip_balance) VALUES
              ('{CLUB_A}', '{CLUB_OWNER}', 'owner', NULL, 1000),
              ('{CLUB_A}', '{CLUB_ADMIN}', 'admin', NULL, 1000),
              ('{CLUB_A}', '{AGENT}', 'agent', NULL, 1000),
              ('{CLUB_A}', '{PLAYER_A}', 'player', '{AGENT}', 2500),
              ('{CLUB_A}', '{PLAYER_B}', 'player', '{AGENT}', 1200),
              ('{CLUB_A}', '{PLAYER_C}', 'player', '{AGENT}', 900),
              ('{CLUB_A}', '{HORSE}', 'player', '{AGENT}', 5000),
              ('{CLUB_B}', '{CLUB_OWNER}', 'owner', NULL, 1000),
              ('{CLUB_B}', '{PLAYER_B}', 'player', '{CLUB_OWNER}', 1200),
              ('{CLUB_STANDALONE}', '{CLUB_OWNER}', 'owner', NULL, 1000),
              ('{CLUB_STANDALONE}', '{PLAYER_A}', 'player', '{CLUB_OWNER}', 1500);
        """)

        # Install prerequisite migrations first.
        db.run_file(MIG_MIN)
        db.run_file(MIG_P1)

        if print_postimage_only:
            sql_text = MIG_P2.read_text(encoding="utf-8")
            # Strip the postimage check block just to compute the exact PG17 MD5.
            patched = sql_text.replace("PENDING_PG17_POSTIMAGE_MD5", "")
            # Replace postimage DO block with no-op so it installs and prints MD5.
            idx = patched.index("DO $postimage$")
            end_idx = patched.index("END $postimage$;", idx) + len("END $postimage$;")
            patched = patched[:idx] + "DO $postimage$ BEGIN NULL; END $postimage$;" + patched[end_idx:]
            tmp_sql = pathlib.Path(pgdata) / "mig_p2_print.sql"
            tmp_sql.write_text(patched, encoding="utf-8")
            db.run_file(tmp_sql)
            md5 = db.scalar("SELECT md5(pg_get_functiondef('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure));")
            print(f"POSTIMAGE_MD5={md5}")
            return 0

        # Install Phase 2 Track B migration verbatim (including pre-image & post-image pins!).
        db.run_file(MIG_P2)

        def as_user(uid: str, expr: str) -> dict:
            raw = db.scalar(f"SELECT set_config('request.jwt.claim.sub', '{uid}', false); SELECT ({expr})::text;")
            return json.loads(raw) if raw else {}

        # ------------------------------------------------------------------
        # 1. Union & Club Max Cash-Out Caps + Auto-Expire TTL + Validation
        # ------------------------------------------------------------------
        # Default caps are 0 (disabled)
        caps_init = as_user(PLAYER_A, f"public.fn_club_effective_cashout_caps('{CLUB_A}')")
        check("default_caps_zero", (caps_init["max_cashout_per_request"], caps_init["max_daily_cashout"], caps_init["cashout_auto_expire_hours"], caps_init["source"]), (0, 0, 0, "standard_default"))

        # Outsider cannot read or write caps
        outsider_read = db.scalar(f"SELECT set_config('request.jwt.claim.sub', '{OUTSIDER}', false); SELECT public.fn_club_effective_cashout_caps('{CLUB_A}') IS NULL;")
        check("outsider_cannot_read_caps", outsider_read, "t")

        outsider_write = as_user(OUTSIDER, f"public.fn_set_union_cashout_risk_controls('{MIDWAY_UNION}', 500, 1000, 24)")
        check("outsider_cannot_write_union_caps", outsider_write["ok"], False)

        # Validation: daily < per_request refused
        bad_daily = as_user(UNION_OWNER, f"public.fn_set_union_cashout_risk_controls('{MIDWAY_UNION}', 500, 200, 24)")
        check("refuse_daily_below_per_request", (bad_daily["ok"], bad_daily["reason"]), (False, "daily_below_per_request"))

        # Validation: cap < min_cashout (50) refused
        bad_below_min = as_user(UNION_OWNER, f"public.fn_set_union_cashout_risk_controls('{MIDWAY_UNION}', 25, 100, 24)")
        check("refuse_cap_below_min", (bad_below_min["ok"], bad_below_min["reason"]), (False, "cap_below_min_cashout"))

        # Validation: invalid TTL (>720) refused
        bad_ttl = as_user(UNION_OWNER, f"public.fn_set_union_cashout_risk_controls('{MIDWAY_UNION}', 500, 1000, 999)")
        check("refuse_ttl_over_720", (bad_ttl["ok"], bad_ttl["reason"]), (False, "invalid_auto_expire_hours"))

        # Valid union defaults apply to Club A and Club B (union_clubs), not standalone
        set_u = as_user(UNION_OWNER, f"public.fn_set_union_cashout_risk_controls('{MIDWAY_UNION}', 500, 800, 48)")
        check("union_caps_saved", (set_u["ok"], set_u["max_cashout_per_request"], set_u["max_daily_cashout"], set_u["cashout_auto_expire_hours"]), (True, 500, 800, 48))

        caps_a = as_user(CLUB_OWNER, f"public.fn_club_effective_cashout_caps('{CLUB_A}')")
        check("club_a_inherits_union_caps", (caps_a["max_cashout_per_request"], caps_a["max_daily_cashout"], caps_a["cashout_auto_expire_hours"], caps_a["source"]), (500, 800, 48, "union_default"))

        caps_b = as_user(CLUB_OWNER, f"public.fn_club_effective_cashout_caps('{CLUB_B}')")
        check("club_b_inherits_union_caps_via_union_clubs", (caps_b["max_cashout_per_request"], caps_b["max_daily_cashout"], caps_b["cashout_auto_expire_hours"], caps_b["source"]), (500, 800, 48, "union_default"))

        # Club A overrides per-request=300, daily=500, ttl=12; preserves existing rake_cap=15!
        set_c = as_user(CLUB_ADMIN, f"public.fn_set_club_cashout_risk_controls('{CLUB_A}', 300, 500, 12)")
        check("club_a_override_saved", (set_c["ok"], set_c["max_cashout_per_request"], set_c["max_daily_cashout"], set_c["cashout_auto_expire_hours"], set_c["source"]), (True, 300, 500, 12, "club"))
        rake_cap_preserved = db.scalar(f"SELECT settings->>'rake_cap' FROM public.clubs WHERE id = '{CLUB_A}';")
        check("club_settings_other_keys_preserved", rake_cap_preserved, "15")

        # Audit trail logged both union and club changes
        audit_cnt = int(db.scalar("SELECT count(*) FROM public.ca_cashout_settings_audit WHERE setting_key IN ('max_cashout_per_request','max_daily_cashout','cashout_auto_expire_hours');"))
        check("caps_audit_rows_recorded", audit_cnt, 6)

        # Dead session refused with 28000
        revoked_res = db.run(
            f"SELECT set_config('app.test_session_live', '0', false); SELECT set_config('request.jwt.claim.sub', '{CLUB_ADMIN}', false); SELECT public.fn_set_club_cashout_risk_controls('{CLUB_A}', 200, 400, 12);",
            expect_error=True,
        )
        check("dead_session_refused_on_caps_write", "SESSION_REVOKED" in revoked_res.stderr, True)
        db.run("SELECT set_config('app.test_session_live', '1', false);")

        # ------------------------------------------------------------------
        # 2. Atomic Enforcement in fn_cashier_cashout_transition
        # ------------------------------------------------------------------
        # Player A requests 350 (> max_per_request 300) -> cashier_max_cashout_exceeded
        over_req = db.run(
            f"SELECT set_config('request.jwt.claim.sub', '{PLAYER_A}', false); SELECT public.fn_cashout_request_v2('{CLUB_A}', 350.00, '{PLAYER_A}', gen_random_uuid(), NULL);",
            expect_error=True,
        )
        check("enforce_max_per_request_refusal", "cashier_max_cashout_exceeded" in over_req.stderr, True)

        # Player A requests 300 (<= 300) -> succeeds!
        hold1_raw = db.scalar(
            f"SELECT set_config('request.jwt.claim.sub', '{PLAYER_A}', false); SELECT public.fn_cashout_request_v2('{CLUB_A}', 300.00, '{PLAYER_A}', gen_random_uuid(), 'first')::text;"
        )
        hold1 = json.loads(hold1_raw)
        check("hold_within_per_request_cap_succeeds", hold1["success"], True)
        co1_id = hold1["cashout_id"]

        # Agent approves hold1 (300 approved in last 24h)
        app1_raw = db.scalar(
            f"SELECT set_config('request.jwt.claim.sub', '{AGENT}', false); SELECT public.fn_cashout_approve_v2('{co1_id}', '{CLUB_A}', 300.00, '{AGENT}', gen_random_uuid(), 'ok')::text;"
        )
        check("agent_approves_hold1", json.loads(app1_raw)["success"], True)

        # Player A requests 250 (<= 300 per-req, but 300 + 250 = 550 > 500 daily cap) -> cashier_daily_cashout_cap_exceeded (DETAIL = 200.00)
        over_daily = db.run(
            f"SELECT set_config('request.jwt.claim.sub', '{PLAYER_A}', false); SELECT public.fn_cashout_request_v2('{CLUB_A}', 250.00, '{PLAYER_A}', gen_random_uuid(), NULL);",
            expect_error=True,
        )
        check("enforce_daily_cap_refusal", "cashier_daily_cashout_cap_exceeded" in over_daily.stderr and "200.00" in over_daily.stderr, True)

        # Player A requests 200 (300 + 200 = 500 <= 500 daily cap) -> succeeds!
        hold2_raw = db.scalar(
            f"SELECT set_config('request.jwt.claim.sub', '{PLAYER_A}', false); SELECT public.fn_cashout_request_v2('{CLUB_A}', 200.00, '{PLAYER_A}', gen_random_uuid(), 'second')::text;"
        )
        hold2 = json.loads(hold2_raw)
        check("hold_exact_remaining_daily_cap_succeeds", hold2["success"], True)
        co2_id = hold2["cashout_id"]

        # ------------------------------------------------------------------
        # 3. Union Admin Rescue Escalation
        # ------------------------------------------------------------------
        # Outsider refused
        esc_out = as_user(OUTSIDER, f"public.fn_cashout_union_rescue_escalate('{CLUB_A}', '{co2_id}', 'outsider try')")
        check("outsider_rescue_escalate_refused", (esc_out["ok"], esc_out["reason"]), (False, "not_authorized"))

        # Union Admin rescues pending cashout to club bank notice board
        esc_ok = as_user(UNION_ADMIN, f"public.fn_cashout_union_rescue_escalate('{CLUB_A}', '{co2_id}', 'Agent unresponsive >12h')")
        check("union_admin_rescue_escalate_ok", (esc_ok["ok"], esc_ok["already_escalated"], esc_ok["approval_destination"]), (True, False, "club_bank"))
        esc_exists = db.scalar(f"SELECT count(*) FROM public.club_cashout_escalations WHERE cashout_id = '{co2_id}';")
        check("club_cashout_escalations_row_created", esc_exists, "1")
        notice_exists = db.scalar(f"SELECT count(*) FROM public.club_notice_board WHERE cashout_id = '{co2_id}' AND status = 'pending_payout';")
        check("club_notice_board_row_created", notice_exists, "1")
        esc_audit = db.scalar("SELECT count(*) FROM public.ca_cashout_settings_audit WHERE setting_key = 'cashout_union_rescue_escalate';")
        check("rescue_escalation_audited", esc_audit, "1")

        # Idempotent second call returns already_escalated = true
        esc_dup = as_user(UNION_OWNER, f"public.fn_cashout_union_rescue_escalate('{CLUB_A}', '{co2_id}', 'dup')")
        check("rescue_escalate_idempotent", (esc_dup["ok"], esc_dup["already_escalated"]), (True, True))

        # ------------------------------------------------------------------
        # 4. Stale Cash-Out Auto-Return Sweeper (12h Club A TTL)
        # ------------------------------------------------------------------
        # Player B creates a cashout of 150, then we backdate it 14h (> 12h Club A TTL).
        hold3_raw = db.scalar(
            f"SELECT set_config('request.jwt.claim.sub', '{PLAYER_B}', false); SELECT public.fn_cashout_request_v2('{CLUB_A}', 150.00, '{PLAYER_B}', gen_random_uuid(), 'stale test')::text;"
        )
        co3_id = json.loads(hold3_raw)["cashout_id"]
        bal_b_held = db.scalar(f"SELECT chip_balance FROM public.club_members WHERE club_id = '{CLUB_A}' AND user_id = '{PLAYER_B}';")
        check("player_b_balance_debited_on_hold", bal_b_held, "1050.00")

        db.run(f"UPDATE public.cashout_requests SET created_at = clock_timestamp() - interval '14 hours', updated_at = clock_timestamp() - interval '14 hours' WHERE id = '{co3_id}';")
        db.run(f"UPDATE public.chip_escrow SET locked_at = (SELECT created_at FROM public.cashout_requests WHERE id = '{co3_id}') WHERE cashout_request_id = '{co3_id}';")

        # Run sweeper as system (empty jwt sub)
        sweep_raw = db.scalar("SELECT set_config('request.jwt.claim.sub', '', false); SELECT public.fn_ca_expire_club_stale_cashouts(50)::text;")
        sweep = json.loads(sweep_raw)
        check("stale_sweeper_expired_co3", (sweep["ok"], sweep["expired_count"], co3_id in sweep["expired_ids"]), (True, 1, True))
        bal_b_refunded = db.scalar(f"SELECT chip_balance FROM public.club_members WHERE club_id = '{CLUB_A}' AND user_id = '{PLAYER_B}';")
        check("player_b_balance_refunded_on_expiry", bal_b_refunded, "1200.00")
        co3_status = db.scalar(f"SELECT status FROM public.cashout_requests WHERE id = '{co3_id}';")
        check("co3_status_expired", co3_status, "expired")

        # ------------------------------------------------------------------
        # 5. Expiring-Soon Human Drill-Down & Per-Player Forensic Ledger
        # ------------------------------------------------------------------
        db.run(f"""
            INSERT INTO public.ca_promo_play_through_grants (club_id, user_id, amount, remaining, multiplier, source_kind, source_ref, granted_at, expires_at, closed_at, close_reason) VALUES
              ('{CLUB_A}', '{PLAYER_A}', 100, 80, 4, 'other_promo', 'freeroll_win:g1', now() - interval '25 days', now() + interval '2 days', NULL, NULL),
              ('{CLUB_A}', '{PLAYER_B}', 200, 200, 4, 'other_promo', 'leaderboard_win:g2', now() - interval '24 days', now() + interval '5 days', NULL, NULL),
              ('{CLUB_A}', '{HORSE}', 500, 500, 4, 'other_promo', 'freeroll_win:h1', now() - interval '25 days', now() + interval '1 day', NULL, NULL),
              ('{CLUB_A}', '{PLAYER_C}', 50, 0, 4, 'wheel_prize', 'chip_ledger:w1', now() - interval '5 days', now() + interval '25 days', now() - interval '1 day', 'met'),
              ('{CLUB_A}', '{PLAYER_A}', 75, 0, 4, 'union_promo', 'chip_ledger:u1', now() - interval '10 days', now() - interval '1 day', now() - interval '1 day', 'expired'),
              ('{CLUB_A}', '{PLAYER_B}', 40, 0, 4, 'agent_promo', 'chip_ledger:a1', now() - interval '3 days', now() + interval '27 days', now() - interval '1 day', 'spent'),
              ('{CLUB_A}', '{PLAYER_C}', 60, 60, 4, 'promo_ticket_prize', 'free_buy_funding:t1', now() - interval '2 days', now() + interval '28 days', NULL, NULL);
            INSERT INTO public.rakeback_periods(user_id, club_id, period_start, period_end, rake_generated, rakeback_amount, status) VALUES
              ('{PLAYER_A}', '{CLUB_A}', current_date - 7, current_date, 500, 45.50, 'pending');
        """)

        exp_res = as_user(UNION_OWNER, f"public.fn_ca_promo_operator_expiring_humans('union', '{MIDWAY_UNION}', 7, 50)")
        check("expiring_humans_excludes_horse", (exp_res["ok"], len(exp_res["players"])), (True, 2))
        check("expiring_humans_sorted_by_soonest", exp_res["players"][0]["user_id"], PLAYER_A)
        check("expiring_humans_principal_exact", exp_res["players"][0]["remaining_principal"], 80)

        # Per-player forensic ledger
        forensic = as_user(AGENT, f"public.fn_ca_promo_player_forensic_ledger('{CLUB_A}', '{PLAYER_A}')")
        check("forensic_ledger_ok", forensic["ok"], True)
        check("forensic_ledger_pending_rakeback", forensic["pending_rakeback"], 45.5)
        check("forensic_ledger_grants_count", len(forensic["grants"]), 2)
        check("forensic_ledger_recent_cashouts_count", len(forensic["recent_cashouts"]), 2)
        check("forensic_ledger_caps_attached", forensic["effective_caps"]["max_cashout_per_request"], 300)

        # ------------------------------------------------------------------
        # 6. Freeroll Shared-Device / IP Farming Flags
        # ------------------------------------------------------------------
        db.run(f"""
            INSERT INTO public.anti_cheat_device_sightings(user_id, device_id, ip) VALUES
              ('{PLAYER_A}', 'dev-shared-001', '203.0.113.10'),
              ('{PLAYER_B}', 'dev-shared-001', '203.0.113.99'),
              ('{PLAYER_C}', 'dev-unique-003', '198.51.100.77');
            INSERT INTO public.anti_farming_ips(user_id, ip_address, action_type, amount) VALUES
              ('{PLAYER_B}', '203.0.113.55', 'freeroll', 50),
              ('{PLAYER_C}', '203.0.113.55', 'freeroll', 50);
            INSERT INTO public.abuse_logs(user_id, action, severity, ip_address, resolved) VALUES
              ('{PLAYER_A}', 'multi_account_alert', 'high', '203.0.113.10', false);
        """)

        flags_res = as_user(AGENT, f"public.fn_ca_freeroll_shared_infra_flags('{CLUB_A}', ARRAY['{PLAYER_A}','{PLAYER_B}','{PLAYER_C}']::uuid[])")
        check("farming_flags_ok", (flags_res["ok"], len(flags_res["flags"])), (True, 3))
        by_u = {f["user_id"]: f for f in flags_res["flags"]}
        check("player_a_high_risk_device_and_abuse", (by_u[PLAYER_A]["shared_device_accounts"], by_u[PLAYER_A]["open_abuse_flags"], by_u[PLAYER_A]["risk_level"]), (1, 1, "high"))
        check("player_b_high_risk_device_and_ip", (by_u[PLAYER_B]["shared_device_accounts"], by_u[PLAYER_B]["shared_ip_accounts"], by_u[PLAYER_B]["risk_level"]), (1, 1, "high"))
        check("player_c_watch_risk_shared_ip_only", (by_u[PLAYER_C]["shared_device_accounts"], by_u[PLAYER_C]["shared_ip_accounts"], by_u[PLAYER_C]["risk_level"]), (0, 1, "watch"))

        # ------------------------------------------------------------------
        # 7. Promo ROI Summary & CSV Audit Export
        # ------------------------------------------------------------------
        roi = as_user(UNION_OWNER, f"public.fn_ca_promo_roi_summary('union', '{MIDWAY_UNION}', 30)")
        check("roi_ok", roi["ok"], True)
        buckets = {b["bucket"]: b for b in roi["buckets"]}
        check("roi_bucket_freeroll_excludes_horse", (buckets["freeroll"]["granted"], buckets["freeroll"]["open_locked"], buckets["freeroll"]["human_players"]), (100, 80, 1))
        check("roi_bucket_leaderboard", (buckets["leaderboard"]["granted"], buckets["leaderboard"]["open_locked"]), (200, 200))
        check("roi_bucket_wheel_unlocked", (buckets["wheel_arcade"]["granted"], buckets["wheel_arcade"]["unlocked"]), (50, 50))
        check("roi_bucket_club_union_expired", (buckets["club_union_promo"]["granted"], buckets["club_union_promo"]["expired_reclaimed"]), (75, 75))
        check("roi_bucket_agent_spent", (buckets["agent_promo"]["granted"], buckets["agent_promo"]["spent"]), (40, 40))
        check("roi_bucket_promo_ticket", (buckets["promo_ticket"]["granted"], buckets["promo_ticket"]["open_locked"]), (60, 60))
        check("roi_total_cashouts_approved", roi["total_cashouts_approved"], 300)
        check("roi_total_granted", roi["total_granted"], 525)

        exp_csv = as_user(UNION_OWNER, f"public.fn_ca_promo_audit_export('union', '{MIDWAY_UNION}', 30)")
        check("audit_export_ok", exp_csv["ok"], True)
        check("audit_export_has_grants_cashouts_audit", (len(exp_csv["promo_grants"]) == 6, len(exp_csv["cashout_requests"]) >= 3, len(exp_csv["settings_audit"]) >= 7), (True, True, True))

        # ------------------------------------------------------------------
        # 8. Per-Campaign Promo Multiplier & Expiry Presets
        # ------------------------------------------------------------------
        # Bounds rejections
        bad_p1 = as_user(UNION_OWNER, f"public.fn_set_promo_campaign_preset('union', '{MIDWAY_UNION}', 'freeroll', 7, 8, 30)")
        check("preset_profit_over_6_refused", (bad_p1["ok"], bad_p1["reason"]), (False, "invalid_profit_multiplier"))
        bad_p2 = as_user(UNION_OWNER, f"public.fn_set_promo_campaign_preset('union', '{MIDWAY_UNION}', 'freeroll', 5, 4, 30)")
        check("preset_principal_below_profit_refused", (bad_p2["ok"], bad_p2["reason"]), (False, "principal_below_profit"))
        bad_p3 = as_user(UNION_OWNER, f"public.fn_set_promo_campaign_preset('union', '{MIDWAY_UNION}', 'freeroll', 2, 4, 5)")
        check("preset_expiry_below_7_refused", (bad_p3["ok"], bad_p3["reason"]), (False, "invalid_expiry_days"))

        # Save union freeroll preset -> inherited by Club A
        ok_u_preset = as_user(UNION_OWNER, f"public.fn_set_promo_campaign_preset('union', '{MIDWAY_UNION}', 'freeroll', 3, 5, 21)")
        check("union_preset_saved", (ok_u_preset["ok"], ok_u_preset["presets"]["freeroll"]["profit_multiplier"], ok_u_preset["presets"]["freeroll"]["principal_multiplier"], ok_u_preset["presets"]["freeroll"]["expiry_days"]), (True, 3, 5, 21))

        club_presets = as_user(CLUB_ADMIN, f"public.fn_ca_promo_campaign_presets('club', '{CLUB_A}')")
        check("club_inherits_union_preset", (club_presets["ok"], club_presets["presets"]["freeroll"]["expiry_days"], club_presets["presets"]["freeroll"]["source"]), (True, 21, "union_default"))

        # Club overrides freeroll preset
        ok_c_preset = as_user(CLUB_ADMIN, f"public.fn_set_promo_campaign_preset('club', '{CLUB_A}', 'freeroll', 2, 6, 14)")
        check("club_preset_override_saved", (ok_c_preset["ok"], ok_c_preset["presets"]["freeroll"]["principal_multiplier"], ok_c_preset["presets"]["freeroll"]["expiry_days"], ok_c_preset["presets"]["freeroll"]["source"]), (True, 6, 14, "club"))

        preset_audit = int(db.scalar("SELECT count(*) FROM public.ca_cashout_settings_audit WHERE setting_key = 'promo_campaign_presets';"))
        check("preset_audit_rows_logged", preset_audit, 2)

        print(f"\nALL {checks} PG17 CHECKS PASSED!")
        return 0
    finally:
        subprocess.run(
            [f"{PG_BIN}/pg_ctl", "-D", pgdata, "-m", "immediate", "stop"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        shutil.rmtree(pgdata, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
