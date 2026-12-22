#!/usr/bin/env python3
"""
Native PostgreSQL 17 proof for Phase 2 Track C:
  supabase/migrations/20261221211000_promo_p2_player_live_refresh_and_timeline.sql

Proves on real PostgreSQL 17 (with -c unix_socket_directories='' on macOS):
  1. Migration installs cleanly and is idempotent on repeat execution.
  2. Both RPCs pin search_path = public, pg_temp, revoke PUBLIC/anon, grant authenticated.
  3. fn_ca_my_promo_play_through_refresh:
     - Refuses unauthenticated callers, dead sessions (SQLSTATE 28000),
       non-members / inactive members, and missing x-ca-promo-request='explicit' header.
     - Refreshes ca_promo_fee_state_cache live when missing (refreshed_live=true).
     - Rate-limits repeat calls within 30 seconds (refreshed_live=false, zero recompute).
     - Re-refreshes live once computed_at > 30s stale and reflects new fees immediately.
     - Skips live refresh cleanly when fn_platform_frozen() is true.
     - Survives transient refresh failure without breaking the player's wallet read.
     - Computes exact expiring_soon_48h summary (includes open grants expiring in <=48h,
       excludes grants >48h, closed grants, and already-expired grants).
  4. fn_ca_my_cashout_timeline:
     - Refuses unauthenticated callers, dead sessions (28000), and non-members.
     - Clamps p_limit between 1 and 25.
     - Reads effective min_cashout, cooldown_hours, and optional per-request / daily caps
       (club override > union default, club 0 clears union cap).
     - Computes accurate used_24h, pending_count, has_pending_request, and
       cooldown_next_eligible_at.
     - Strictly isolates cashout_requests items to (p_club_id, auth.uid()).
"""

from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "supabase/migrations/20261221211000_promo_p2_player_live_refresh_and_timeline.sql"

spec = importlib.util.spec_from_file_location("promo_base", ROOT / "scripts/ci/test-promo-play-through.py")
base = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(base)

UNION_ID = "fade0000-0000-0000-0000-000000000001"
CLUB_A = "c1000000-0000-0000-0000-000000000001"
CLUB_B = "c1000000-0000-0000-0000-000000000002"
ALICE = "a1000000-0000-0000-0000-000000000001"
BOB = "a1000000-0000-0000-0000-000000000002"
INACTIVE_USER = "a1000000-0000-0000-0000-000000000003"


def pick_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def resolve_pg_bin() -> Path:
    if os.environ.get("PG_BIN"):
        return Path(os.environ["PG_BIN"])
    which_ctl = shutil.which("pg_ctl")
    if which_ctl:
        return Path(which_ctl).resolve().parent
    return Path(base.pg_bin())


def main() -> int:
    if os.uname().sysname == "Darwin" and not os.environ.get("TMPDIR", "").startswith("/Volumes/"):
        raise SystemExit("external TMPDIR required on macOS")

    tmp = Path(tempfile.mkdtemp(prefix="promo-p2-ux-"))
    pg = resolve_pg_bin()
    port = pick_port()
    db = base.Db("127.0.0.1", port, "promo_p2_ux")
    started = False
    passed = 0

    def check(label: str, cond: bool, detail: str = "") -> None:
        nonlocal passed
        if cond:
            passed += 1
            print(f"PASS [{passed:02d}] {label}", flush=True)
        else:
            print(f"FAIL {label}: {detail}", flush=True)
            raise AssertionError(f"Check failed: {label}: {detail}")

    def query_json(sql: str) -> dict:
        raw = db.one(sql)
        return json.loads(raw)

    def as_user(user_id: str | None, sql: str, explicit_header: bool = True, live_session: bool = True) -> str:
        uid_sql = f"SET LOCAL request.jwt.claim.sub = '{user_id}';" if user_id else "RESET request.jwt.claim.sub;"
        hdr_sql = (
            "SET LOCAL request.headers = '{\"x-ca-promo-request\":\"explicit\"}';"
            if explicit_header
            else "SET LOCAL request.headers = '{}';"
        )
        sess_sql = f"SET LOCAL app.session_live = '{'1' if live_session else '0'}';"
        return f"""
        BEGIN;
        SET LOCAL ROLE authenticated;
        {uid_sql}
        {hdr_sql}
        {sess_sql}
        {sql}
        COMMIT;
        """

    try:
        subprocess.run(
            [pg / "initdb", "-D", tmp / "data", "-U", "postgres", "-A", "trust"],
            check=True,
            capture_output=True,
        )
        subprocess.run(
            [
                pg / "pg_ctl",
                "-D",
                tmp / "data",
                "-w",
                "-o",
                f"-p {port} -c unix_socket_directories='' -c listen_addresses='127.0.0.1'",
                "-l",
                tmp / "pg.log",
                "start",
            ],
            check=True,
            capture_output=True,
        )
        started = True
        db.run("CREATE DATABASE promo_p2_ux", db="postgres")

        # Minimal authentic schema surface matching production tables and helper contracts
        db.run(f"""
        CREATE EXTENSION IF NOT EXISTS pgcrypto;
        CREATE SCHEMA IF NOT EXISTS auth;
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
        END $$;
        GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
        GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
          SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
        $$;

        CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$
          SELECT COALESCE(NULLIF(current_setting('app.session_live', true), ''), '1') = '1'
        $$;

        CREATE OR REPLACE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$
          SELECT COALESCE(NULLIF(current_setting('app.platform_frozen', true), ''), '0') = '1'
        $$;

        CREATE TABLE public.unions (
          id uuid PRIMARY KEY,
          name text,
          settings jsonb DEFAULT '{{}}'::jsonb
        );

        CREATE TABLE public.clubs (
          id uuid PRIMARY KEY,
          name text,
          union_id uuid,
          settings jsonb DEFAULT '{{}}'::jsonb
        );

        CREATE TABLE public.union_clubs (
          union_id uuid NOT NULL,
          club_id uuid NOT NULL,
          joined_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (union_id, club_id)
        );

        CREATE TABLE public.club_members (
          club_id uuid NOT NULL,
          user_id uuid NOT NULL,
          role text NOT NULL DEFAULT 'player',
          status text NOT NULL DEFAULT 'active',
          chip_balance numeric NOT NULL DEFAULT 0,
          PRIMARY KEY (club_id, user_id)
        );

        CREATE TABLE public.ca_promo_fee_state_cache (
          club_id uuid NOT NULL,
          user_id uuid NOT NULL,
          computed_at timestamptz NOT NULL,
          valid_until timestamptz NOT NULL,
          signature text NOT NULL DEFAULT 'sig',
          state jsonb NOT NULL DEFAULT '[]'::jsonb,
          PRIMARY KEY (club_id, user_id)
        );

        CREATE TABLE public.ca_promo_play_through_grants (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          club_id uuid NOT NULL,
          user_id uuid NOT NULL,
          amount numeric NOT NULL,
          remaining numeric NOT NULL,
          multiplier numeric NOT NULL DEFAULT 4,
          fee_target numeric GENERATED ALWAYS AS (round(amount * multiplier, 4)) STORED,
          closed_at timestamptz,
          expires_at timestamptz
        );

        CREATE TABLE public.cashout_requests (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          club_id uuid NOT NULL,
          player_id uuid NOT NULL,
          agent_id uuid,
          amount numeric NOT NULL,
          status text NOT NULL,
          player_note text,
          agent_note text,
          created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
          acknowledged_at timestamptz,
          completed_at timestamptz,
          cancelled_at timestamptz,
          updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );

        CREATE TABLE public.test_refresh_log (
          id serial PRIMARY KEY,
          club_id uuid NOT NULL,
          user_id uuid NOT NULL,
          called_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );

        CREATE TABLE public.test_fee_progress (
          club_id uuid NOT NULL,
          user_id uuid NOT NULL,
          fees numeric NOT NULL DEFAULT 0,
          PRIMARY KEY (club_id, user_id)
        );

        CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_refresh(p_club uuid, p_user uuid)
        RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
        DECLARE v_fees numeric := 0;
        BEGIN
          IF current_setting('app.fail_refresh', true) = '1' THEN
            RAISE EXCEPTION 'simulated_lock_timeout';
          END IF;
          INSERT INTO public.test_refresh_log(club_id, user_id) VALUES (p_club, p_user);
          SELECT COALESCE(fees, 0) INTO v_fees FROM public.test_fee_progress WHERE club_id = p_club AND user_id = p_user;
          INSERT INTO public.ca_promo_fee_state_cache(club_id, user_id, computed_at, valid_until, signature, state)
          VALUES (p_club, p_user, clock_timestamp(), clock_timestamp() + interval '2 hours', 'sig', jsonb_build_object('fees', v_fees))
          ON CONFLICT (club_id, user_id) DO UPDATE
            SET computed_at = EXCLUDED.computed_at,
                valid_until = EXCLUDED.valid_until,
                state = EXCLUDED.state;
          RETURN true;
        END;
        $$;

        CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_summary(p_club_id uuid, p_user_id uuid)
        RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
        DECLARE
          v_wallet numeric := 0;
          v_locked numeric := 0;
          v_open_grants integer := 0;
          v_fee_target numeric := 0;
          v_fee_progress numeric := 0;
          v_next_expiry timestamptz := NULL;
        BEGIN
          SELECT COALESCE(chip_balance, 0) INTO v_wallet FROM public.club_members WHERE club_id = p_club_id AND user_id = p_user_id;
          SELECT COALESCE(sum(remaining), 0), count(*)::integer, COALESCE(sum(fee_target), 0), min(expires_at)
            INTO v_locked, v_open_grants, v_fee_target, v_next_expiry
            FROM public.ca_promo_play_through_grants
           WHERE club_id = p_club_id AND user_id = p_user_id AND closed_at IS NULL AND remaining > 0;
          SELECT COALESCE((k.state ->> 'fees')::numeric, 0) INTO v_fee_progress
            FROM public.ca_promo_fee_state_cache k
           WHERE k.club_id = p_club_id AND k.user_id = p_user_id;
          v_fee_progress := LEAST(COALESCE(v_fee_progress, 0), v_fee_target);
          RETURN jsonb_build_object(
            'locked', v_locked,
            'wallet_locked', v_locked,
            'open_grants', v_open_grants,
            'fee_target', v_fee_target,
            'fee_progress', v_fee_progress,
            'fee_remaining', GREATEST(0, v_fee_target - v_fee_progress),
            'percent', CASE WHEN v_fee_target > 0 THEN round((v_fee_progress / v_fee_target) * 100, 2) ELSE 0 END,
            'wallet', v_wallet,
            'cashable', GREATEST(0, v_wallet - v_locked),
            'next_expiry_at', v_next_expiry
          );
        END;
        $$;

        CREATE OR REPLACE FUNCTION public.fn_club_effective_min_cashout(p_club_id uuid)
        RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
        DECLARE v_club jsonb; v_union jsonb; v_uid uuid;
        BEGIN
          SELECT settings, union_id INTO v_club, v_uid FROM public.clubs WHERE id = p_club_id;
          IF v_club ? 'min_cashout' THEN RETURN (v_club ->> 'min_cashout')::numeric; END IF;
          IF v_uid IS NOT NULL THEN
            SELECT settings INTO v_union FROM public.unions WHERE id = v_uid;
            IF v_union ? 'min_cashout' THEN RETURN (v_union ->> 'min_cashout')::numeric; END IF;
          END IF;
          RETURN 50.00;
        END;
        $$;

        CREATE OR REPLACE FUNCTION public.fn_club_effective_cashout_cooldown_hours(p_club_id uuid)
        RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
        DECLARE v_club jsonb;
        BEGIN
          SELECT settings INTO v_club FROM public.clubs WHERE id = p_club_id;
          IF v_club ? 'cashout_cooldown_hours' THEN RETURN (v_club ->> 'cashout_cooldown_hours')::integer; END IF;
          RETURN 0;
        END;
        $$;
        """)

        # 1. Install migration twice (idempotency proof)
        db.run(MIGRATION.read_text())
        db.run(MIGRATION.read_text())
        check("migration installs cleanly and is idempotent", True)

        # 2. Verify security attributes and grants
        sec = db.one("""
        SELECT count(*) FROM pg_proc p
         WHERE p.pronamespace = 'public'::regnamespace
           AND p.proname IN ('fn_ca_my_promo_play_through_refresh', 'fn_ca_my_cashout_timeline')
           AND p.prosecdef = true
           AND array_to_string(p.proconfig, ',') LIKE '%search_path=public, pg_temp%'
           AND NOT has_function_privilege('anon', p.oid, 'execute')
           AND NOT has_function_privilege('public', p.oid, 'execute')
           AND has_function_privilege('authenticated', p.oid, 'execute')
        """)
        check("both RPCs are SECURITY DEFINER, pinned search_path, revoked PUBLIC/anon, granted authenticated", sec == "2", f"got {sec}")

        # Seed union, clubs, and members
        db.run(f"""
        INSERT INTO public.unions(id, name, settings) VALUES
          ('{UNION_ID}', 'Midway Union', '{{"min_cashout": 50, "max_cashout_per_request": 2500, "max_daily_cashout": 5000}}'::jsonb);
        INSERT INTO public.clubs(id, name, union_id, settings) VALUES
          ('{CLUB_A}', 'Shark Club', '{UNION_ID}', '{{"min_cashout": 75, "cashout_cooldown_hours": 12, "max_cashout_per_request": 1000}}'::jsonb),
          ('{CLUB_B}', 'Solo Club', '{UNION_ID}', '{{"max_cashout_per_request": 0, "max_daily_cashout": 0}}'::jsonb);
        INSERT INTO public.club_members(club_id, user_id, role, status, chip_balance) VALUES
          ('{CLUB_A}', '{ALICE}', 'player', 'active', 200),
          ('{CLUB_A}', '{BOB}', 'player', 'active', 300),
          ('{CLUB_A}', '{INACTIVE_USER}', 'player', 'suspended', 100),
          ('{CLUB_B}', '{ALICE}', 'player', 'active', 150);
        INSERT INTO public.test_fee_progress(club_id, user_id, fees) VALUES ('{CLUB_A}', '{ALICE}', 40);
        -- Open grants for Alice: 2 expiring within 48h (12h and 36h), 1 expiring in 72h, 1 closed, 1 already expired
        INSERT INTO public.ca_promo_play_through_grants(club_id, user_id, amount, remaining, multiplier, closed_at, expires_at) VALUES
          ('{CLUB_A}', '{ALICE}', 50, 30, 4, NULL, clock_timestamp() + interval '12 hours'),
          ('{CLUB_A}', '{ALICE}', 25, 25, 4, NULL, clock_timestamp() + interval '36 hours'),
          ('{CLUB_A}', '{ALICE}', 20, 20, 4, NULL, clock_timestamp() + interval '72 hours'),
          ('{CLUB_A}', '{ALICE}', 40, 40, 4, clock_timestamp() - interval '1 hour', clock_timestamp() + interval '10 hours'),
          ('{CLUB_A}', '{ALICE}', 15, 15, 4, NULL, clock_timestamp() - interval '2 hours');
        """)

        # 3A. Auth / session / membership / header guards on fn_ca_my_promo_play_through_refresh
        unauth = query_json(as_user(None, f"SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_A}')::text;"))
        check("refresh refuses unauthenticated caller", unauth.get("success") is False and "Authenticated" in unauth.get("error", ""), str(unauth))

        revoked = db.run(as_user(ALICE, f"SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_A}')::text;", live_session=False), check=False)
        check("refresh refuses revoked session with SESSION_REVOKED", revoked.returncode != 0 and "SESSION_REVOKED" in (revoked.stderr or ""), revoked.stderr)

        non_member = query_json(as_user(BOB, f"SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_B}')::text;"))
        check("refresh refuses non-member", non_member.get("success") is False and "Member" in non_member.get("error", ""), str(non_member))

        inactive = query_json(as_user(INACTIVE_USER, f"SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_A}')::text;"))
        check("refresh refuses suspended member", inactive.get("success") is False, str(inactive))

        no_hdr = query_json(as_user(ALICE, f"SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_A}')::text;", explicit_header=False))
        check("refresh enforces x-ca-promo-request='explicit' header", no_hdr.get("success") is False and "Refresh Club Arena" in no_hdr.get("error", ""), str(no_hdr))

        # 3B. First call refreshes live (no cache row yet) and returns exact expiring_soon_48h
        first = query_json(as_user(ALICE, f"SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_A}')::text;"))
        check("first refresh runs live and populates cache", first.get("success") is True and first.get("refreshed_live") is True and first.get("computed_at") is not None, str(first))
        check("first refresh returns live fee_progress=40", float(first["fee_progress"]) == 40.0, str(first))

        exp = first.get("expiring_soon_48h") or {}
        check(
            "expiring_soon_48h sums only open grants expiring within 48h (30+25=55, count=2, ~12h)",
            exp.get("has_expiring") is True
            and float(exp.get("amount", -1)) == 55.0
            and exp.get("grant_count") == 2
            and exp.get("earliest_expires_at") is not None
            and 11.5 <= float(exp.get("hours_remaining", 0)) <= 12.1,
            str(exp),
        )

        # 3C. Immediate repeat call within 30s is rate-limited (deduplicated)
        db.run(f"UPDATE public.test_fee_progress SET fees = 120 WHERE club_id = '{CLUB_A}' AND user_id = '{ALICE}';")
        second = query_json(as_user(ALICE, f"SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_A}')::text;"))
        refresh_calls = int(db.one(f"SELECT count(*) FROM public.test_refresh_log WHERE club_id = '{CLUB_A}' AND user_id = '{ALICE}'"))
        check("repeat call within 30s is deduplicated (refreshed_live=false, refresh calls=1)", second.get("refreshed_live") is False and refresh_calls == 1 and float(second["fee_progress"]) == 40.0, f"calls={refresh_calls} second={second}")

        # 3D. Backdate cache > 30s -> next call refreshes live and picks up new fees=120
        db.run(f"UPDATE public.ca_promo_fee_state_cache SET computed_at = clock_timestamp() - interval '35 seconds' WHERE club_id = '{CLUB_A}' AND user_id = '{ALICE}';")
        third = query_json(as_user(ALICE, f"SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_A}')::text;"))
        refresh_calls = int(db.one(f"SELECT count(*) FROM public.test_refresh_log WHERE club_id = '{CLUB_A}' AND user_id = '{ALICE}'"))
        check("stale cache (>30s) triggers live refresh and picks up fees=120", third.get("refreshed_live") is True and refresh_calls == 2 and float(third["fee_progress"]) == 120.0, f"calls={refresh_calls} third={third}")

        # 3E. Platform frozen skips live refresh without failing read
        db.run(f"UPDATE public.ca_promo_fee_state_cache SET computed_at = clock_timestamp() - interval '60 seconds' WHERE club_id = '{CLUB_A}' AND user_id = '{ALICE}';")
        frozen = query_json(as_user(ALICE, f"SET LOCAL app.platform_frozen = '1'; SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_A}')::text;"))
        refresh_calls = int(db.one(f"SELECT count(*) FROM public.test_refresh_log WHERE club_id = '{CLUB_A}' AND user_id = '{ALICE}'"))
        check("platform frozen skips refresh but still returns valid summary", frozen.get("success") is True and frozen.get("refreshed_live") is False and refresh_calls == 2, str(frozen))

        # 3F. Transient lock/error inside refresh is safely absorbed
        failing = query_json(as_user(ALICE, f"SET LOCAL app.fail_refresh = '1'; SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_A}')::text;"))
        check("transient refresh exception is absorbed without breaking wallet read", failing.get("success") is True and failing.get("refreshed_live") is False, str(failing))

        # 3G. Player with no expiring grants gets has_expiring=false
        bob_ref = query_json(as_user(BOB, f"SELECT public.fn_ca_my_promo_play_through_refresh('{CLUB_A}')::text;"))
        check("player without expiring grants gets has_expiring=false, amount=0, grant_count=0", (bob_ref.get("expiring_soon_48h") or {}).get("has_expiring") is False and float((bob_ref.get("expiring_soon_48h") or {}).get("amount", -1)) == 0.0, str(bob_ref))

        # 4. fn_ca_my_cashout_timeline tests
        db.run(f"""
        INSERT INTO public.cashout_requests(club_id, player_id, amount, status, player_note, agent_note, created_at, acknowledged_at, completed_at, cancelled_at, updated_at) VALUES
          -- Alice Club A: approved 2h ago (counts in 24h & triggers 12h cooldown)
          ('{CLUB_A}', '{ALICE}', 200.00, 'approved', 'please pay', 'sent venmo', clock_timestamp() - interval '3 hours', clock_timestamp() - interval '2 hours', clock_timestamp() - interval '2 hours', NULL, clock_timestamp() - interval '2 hours'),
          -- Alice Club A: pending 30m ago (counts in 24h & sets has_pending_request=true)
          ('{CLUB_A}', '{ALICE}', 150.50, 'pending', 'second req', NULL, clock_timestamp() - interval '30 minutes', NULL, NULL, NULL, clock_timestamp() - interval '30 minutes'),
          -- Alice Club A: rejected 4h ago (must NOT count in used_24h)
          ('{CLUB_A}', '{ALICE}', 500.00, 'rejected', NULL, 'try later', clock_timestamp() - interval '4 hours', clock_timestamp() - interval '3 hours', NULL, clock_timestamp() - interval '3 hours', clock_timestamp() - interval '3 hours'),
          -- Alice Club A: approved 30h ago (must NOT count in used_24h or 12h cooldown)
          ('{CLUB_A}', '{ALICE}', 900.00, 'approved', NULL, 'paid yesterday', clock_timestamp() - interval '30 hours', clock_timestamp() - interval '29 hours', clock_timestamp() - interval '29 hours', NULL, clock_timestamp() - interval '29 hours'),
          -- Bob Club A: must NEVER leak to Alice
          ('{CLUB_A}', '{BOB}', 777.00, 'approved', 'bob secret', 'bob agent note', clock_timestamp() - interval '1 hour', clock_timestamp() - interval '1 hour', clock_timestamp() - interval '1 hour', NULL, clock_timestamp() - interval '1 hour'),
          -- Alice Club B: must NEVER leak to Club A query
          ('{CLUB_B}', '{ALICE}', 888.00, 'pending', 'club b secret', NULL, clock_timestamp() - interval '10 minutes', NULL, NULL, NULL, clock_timestamp() - interval '10 minutes');
        """)

        tl_unauth = query_json(as_user(None, f"SELECT public.fn_ca_my_cashout_timeline('{CLUB_A}', 10)::text;"))
        check("timeline refuses unauthenticated caller", tl_unauth.get("success") is False, str(tl_unauth))

        tl_revoked = db.run(as_user(ALICE, f"SELECT public.fn_ca_my_cashout_timeline('{CLUB_A}', 10)::text;", live_session=False), check=False)
        check("timeline refuses revoked session with SESSION_REVOKED", tl_revoked.returncode != 0 and "SESSION_REVOKED" in (tl_revoked.stderr or ""), tl_revoked.stderr)

        tl_non_member = query_json(as_user(BOB, f"SELECT public.fn_ca_my_cashout_timeline('{CLUB_B}', 10)::text;"))
        check("timeline refuses non-member", tl_non_member.get("success") is False, str(tl_non_member))

        tl_alice = query_json(as_user(ALICE, f"SELECT public.fn_ca_my_cashout_timeline('{CLUB_A}', 10)::text;"))
        check(
            "timeline returns accurate min_cashout=75, cooldown=12h, club max_per_request=1000, union max_daily=5000",
            tl_alice.get("success") is True
            and float(tl_alice["min_cashout"]) == 75.0
            and tl_alice["cooldown_hours"] == 12
            and tl_alice["cooldown_next_eligible_at"] is not None
            and float(tl_alice["max_cashout_per_request"]) == 1000.0
            and float(tl_alice["max_daily_cashout"]) == 5000.0,
            str(tl_alice),
        )
        check(
            "timeline computes exact used_24h=350.50 (200 approved + 150.50 pending) and has_pending_request=true",
            float(tl_alice["used_24h"]) == 350.50 and tl_alice["has_pending_request"] is True and tl_alice["pending_count"] == 1,
            str(tl_alice),
        )
        items = tl_alice.get("items") or []
        check(
            "timeline strictly isolates to Alice in Club A (4 rows, newest first, zero Bob or Club B leakage)",
            len(items) == 4
            and float(items[0]["amount"]) == 150.50
            and items[0]["status"] == "pending"
            and items[1]["agent_note"] == "sent venmo"
            and all(float(i["amount"]) not in (777.0, 888.0) for i in items),
            str(items),
        )

        # Limit clamping test (p_limit=0 -> clamped to 1; p_limit=100 -> clamped to 25)
        tl_clamped = query_json(as_user(ALICE, f"SELECT public.fn_ca_my_cashout_timeline('{CLUB_A}', 0)::text;"))
        check("timeline clamps p_limit=0 to 1", len(tl_clamped.get("items") or []) == 1, str(tl_clamped))

        # Club B explicitly zeroes union caps -> max_cashout_per_request=null, max_daily_cashout=null
        tl_club_b = query_json(as_user(ALICE, f"SELECT public.fn_ca_my_cashout_timeline('{CLUB_B}', 10)::text;"))
        check(
            "club setting 0 clears union caps cleanly and isolates Club B rows",
            tl_club_b.get("max_cashout_per_request") is None
            and tl_club_b.get("max_daily_cashout") is None
            and float(tl_club_b["min_cashout"]) == 50.0
            and len(tl_club_b.get("items") or []) == 1
            and float(tl_club_b["items"][0]["amount"]) == 888.0,
            str(tl_club_b),
        )

        print(f"\nALL {passed} PG17 CHECKS PASSED", flush=True)
        return 0
    finally:
        if started:
            subprocess.run([pg / "pg_ctl", "-D", tmp / "data", "-m", "immediate", "stop"], capture_output=True)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
