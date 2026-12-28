#!/usr/bin/env python3
"""
Native PostgreSQL 17 proof for Kings Club weekly & referral rakeback promo chips:
  - 20261227234200_kings_club_weekly_rakeback_is_promo_chips.sql
  - 20261228140500_kings_club_rakeback_promo_hardening.sql

Proves on real PostgreSQL 17:
  1. Weekly rakeback on Kings Club from club_treasury (>= 1 chip):
     creates 4x promo grant, seeds custody, emits 'Weekly Rakeback' notice.
  2. Weekly rakeback on Kings Club from KingFish agent_wallet (< 1 chip):
     creates 4x promo grant, records milestone, suppresses extra bell notice.
  3. Weekly rakeback on Kings Club from ANY OTHER AGENT:
     creates 0 promo grants (normal unrestricted chips).
  4. Weekly rakeback to an active agent/staff, Horse, or another club:
     creates 0 promo grants.
  5. Referral & downline rakeback on Kings Club (monday_auto >= 1 chip,
     downline < 1 chip, manual_claim >= 1 chip):
     creates 4x promo grants, emits 'Referral Rakeback' notice only for >= 1 chip,
     excludes agents, Horses, and other clubs.
  6. Idempotency: repeat calls return 0 and create no duplicate grants.
  7. Zero-leak watchdog (fn_ca_promo_untracked_leak_check):
     flags untracked Kings Club weekly & referral rakeback legs (leak_count = 2)
     and reports ok = true, leak_count = 0 once all eligible legs are tracked.
  8. Daily digest (fn_ca_promo_daily_digest):
     returns exact rakeback_promo breakdown for Kings Club (weekly vs. referral).
  9. @live-proof SQL expression evaluates to true.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
MIG_1 = ROOT / "supabase/migrations/20261227234200_kings_club_weekly_rakeback_is_promo_chips.sql"
MIG_2 = ROOT / "supabase/migrations/20261228145123_kings_club_rakeback_promo_hardening.sql"
MIG_3 = ROOT / "supabase/migrations/20261228145125_kings_club_rakeback_promo_notice_wording.sql"

KC = "a41434bb-8d0c-400a-8f0d-e8b3d65afed4"
KF = "47965354-0e56-43ef-931c-ddaab82af765"
OTHER_CLUB = "11111111-1111-1111-1111-111111111111"
OTHER_AGENT = "22222222-2222-2222-2222-222222222222"

P_TREASURY = "33333333-3333-3333-3333-333333333331"
P_KINGFISH = "33333333-3333-3333-3333-333333333332"
P_OTHER_AG = "33333333-3333-3333-3333-333333333333"
P_IS_AGENT = "33333333-3333-3333-3333-333333333334"
P_HORSE = "33333333-3333-3333-3333-333333333335"
P_OTHER_CL = "33333333-3333-3333-3333-333333333336"
P_REF_BIG = "33333333-3333-3333-3333-333333333337"
P_REF_TINY = "33333333-3333-3333-3333-333333333338"


def find_pg_bin() -> Path:
    env_bin = os.environ.get("PG_BIN")
    if env_bin and Path(env_bin).is_dir():
        return Path(env_bin)
    for candidate in ("/usr/lib/postgresql/17/bin", "/opt/homebrew/opt/postgresql@17/bin", "/opt/homebrew/bin"):
        if (Path(candidate) / "initdb").exists():
            return Path(candidate)
    initdb = shutil.which("initdb")
    if not initdb:
        raise RuntimeError("PostgreSQL initdb not found")
    return Path(initdb).parent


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

    pg = find_pg_bin()
    tmp = Path(tempfile.mkdtemp(prefix="kcrb-proof-"))
    data = tmp / "data"
    port = pick_port()
    started = False

    def psql(sql: str) -> str:
        r = subprocess.run(
            [str(pg / "psql"), "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-c", sql],
            text=True,
            capture_output=True,
        )
        if r.returncode != 0:
            raise RuntimeError(f"SQL failed:\n{r.stderr}\n{r.stdout}")
        return r.stdout.strip()

    def psql_file(path: Path) -> None:
        r = subprocess.run(
            [str(pg / "psql"), "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-f", str(path)],
            text=True,
            capture_output=True,
        )
        if r.returncode != 0:
            raise RuntimeError(f"Migration {path.name} failed:\n{r.stderr}\n{r.stdout}")

    try:
        subprocess.run([str(pg / "initdb"), "-D", str(data), "--no-sync", "-U", "postgres", "-A", "trust"], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(
            [str(pg / "pg_ctl"), "-D", str(data), "-l", str(tmp / "pg.log"), "-o", f"-p {port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''", "start"],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        started = True

        # Minimal production-faithful schema & stub helpers for notice/watchdog/digest proofs
        psql(
            """
            DO $$ BEGIN
              CREATE ROLE anon;
              CREATE ROLE authenticated;
              CREATE ROLE service_role;
            EXCEPTION WHEN duplicate_object THEN NULL; END $$;
            CREATE SCHEMA IF NOT EXISTS smarter_private;

            CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid NOT NULL, promo_balance numeric NOT NULL DEFAULT 0);
            CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean NOT NULL DEFAULT false);
            CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text NOT NULL DEFAULT 'player', status text NOT NULL DEFAULT 'active', chip_balance numeric NOT NULL DEFAULT 0, PRIMARY KEY (club_id, user_id));
            CREATE TABLE public.agents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, user_id uuid, status text NOT NULL DEFAULT 'active');
            CREATE TABLE public.ca_promo_play_through_settings (id boolean PRIMARY KEY DEFAULT true, multiplier numeric NOT NULL DEFAULT 4, expiry_days integer, enforced_from timestamptz NOT NULL DEFAULT now() - interval '1 day');
            INSERT INTO public.ca_promo_play_through_settings (id, multiplier, expiry_days, enforced_from) VALUES (true, 4, NULL, now() - interval '1 day');

            CREATE TABLE public.chip_ledger (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              created_at timestamptz NOT NULL DEFAULT now(),
              club_id uuid,
              from_type text,
              from_entity_id uuid,
              from_label text,
              to_type text,
              to_entity_id uuid,
              amount numeric,
              category text,
              status text DEFAULT 'posted',
              tournament_id uuid,
              metadata jsonb DEFAULT '{}'::jsonb
            );

            CREATE TABLE public.ca_promo_play_through_grants (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              amount numeric NOT NULL,
              remaining numeric NOT NULL,
              multiplier numeric NOT NULL,
              fee_target numeric GENERATED ALWAYS AS (round(amount * multiplier, 2)) STORED,
              source_kind text NOT NULL CHECK (source_kind IN ('union_promo','club_promo','agent_promo','wheel_prize','promo_ticket_prize','promo_ticket_redeem','other_promo')),
              source_ref text NOT NULL,
              source_ledger_id uuid,
              funded_from_type text,
              funded_from_id uuid,
              cycle_started_at timestamptz NOT NULL,
              granted_at timestamptz NOT NULL,
              expires_at timestamptz,
              closed_at timestamptz,
              close_reason text,
              CONSTRAINT ca_promo_play_through_grants_source_once UNIQUE (source_ref),
              CONSTRAINT ca_promo_open_grants_never_expire CHECK ((closed_at IS NOT NULL) OR (expires_at IS NULL))
            );

            CREATE TABLE public.ca_promo_notice_milestones (
              grant_id uuid NOT NULL,
              milestone text NOT NULL,
              notification_id uuid,
              principal_amount numeric,
              fee_progress numeric,
              fee_target numeric,
              created_at timestamptz NOT NULL DEFAULT now(),
              PRIMARY KEY (grant_id, milestone)
            );

            CREATE TABLE public.notifications (
              id uuid PRIMARY KEY,
              user_id uuid NOT NULL,
              type text NOT NULL,
              title text NOT NULL,
              message text NOT NULL,
              link text,
              action_url text,
              data jsonb
            );

            CREATE TABLE public.ca_promo_daily_prizes (ledger_id uuid PRIMARY KEY);
            CREATE TABLE public.ca_promo_freeroll_payout_receipts (ledger_id uuid PRIMARY KEY);
            CREATE TABLE public.ca_promo_event_realization_receipts (ledger_id uuid PRIMARY KEY, principal numeric DEFAULT 0);
            CREATE TABLE public.ca_promo_profit_event_winnings_receipts (ledger_id uuid PRIMARY KEY, returned numeric DEFAULT 0);
            CREATE TABLE public.ca_promo_integrity_event_receipts (ledger_id uuid PRIMARY KEY, principal numeric DEFAULT 0);
            CREATE TABLE public.ca_promo_profit_event_integrity_overlap_returns (ledger_id uuid, amount numeric DEFAULT 0);
            CREATE TABLE public.ca_promo_unlock_receipts (grant_id uuid, chips numeric, step text, unlocked_at timestamptz);
            CREATE TABLE public.ca_promo_principal_return_receipts (grant_id uuid, amount numeric, reason text, created_at timestamptz);
            CREATE TABLE public.ca_promo_integrity_cases (id uuid PRIMARY KEY, hand_id uuid, source_club_id uuid, source_user_id uuid, created_at timestamptz);
            CREATE TABLE public.ca_promo_integrity_source_grants (hand_id uuid, club_id uuid, user_id uuid, funded_from_type text, funded_from_id uuid, amount numeric);

            CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
            CREATE FUNCTION public.fn_ca_promo_is_freeroll_tournament(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
            CREATE FUNCTION public.fn_ca_promo_plinko_award(uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
            CREATE FUNCTION public.fn_ca_promo_plinko_notice(uuid, text) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
            CREATE FUNCTION public.fn_ca_promo_notice_support_override(uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
            CREATE FUNCTION smarter_private.promo_rule_words(p_milestone text, p_club uuid, p_user uuid, p_grants uuid[], p_from text, p_principal numeric, p_target numeric)
              RETURNS text LANGUAGE sql AS $$
              SELECT 'You Received ' || trim_scale(p_principal)::text || ' Free Chips From ' || COALESCE(p_from, 'Your Club') || '.';
            $$;
            CREATE FUNCTION public.fn_ca_promo_grant_notice() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
              IF TG_OP = 'INSERT' THEN
                PERFORM public.fn_ca_promo_emit_notice(NEW.id, 'received', NEW.amount, 0, NEW.fee_target);
              END IF;
              RETURN NULL;
            END;
            $$;
            """
        )

        # Apply all three migrations in exact chronological order
        psql_file(MIG_1)
        psql_file(MIG_2)
        psql_file(MIG_3)

        # Attach both production triggers
        psql(
            """
            CREATE TRIGGER zzz_ca_promo_custody AFTER INSERT ON public.chip_ledger FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_custody_on_ledger();
            CREATE TRIGGER ca_promo_grant_notice AFTER INSERT OR UPDATE OF closed_at ON public.ca_promo_play_through_grants FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_grant_notice();
            """
        )

        # Seed clubs, profiles, members, agents
        psql(
            f"""
            INSERT INTO public.clubs VALUES ('{KC}', '{KF}', 0), ('{OTHER_CLUB}', '{OTHER_AGENT}', 0);
            INSERT INTO public.profiles VALUES
              ('{P_TREASURY}', false), ('{P_KINGFISH}', false), ('{P_OTHER_AG}', false),
              ('{P_IS_AGENT}', false), ('{P_HORSE}', true), ('{P_OTHER_CL}', false),
              ('{P_REF_BIG}', false), ('{P_REF_TINY}', false);
            INSERT INTO public.club_members (club_id, user_id, role) VALUES
              ('{KC}', '{P_TREASURY}', 'player'),
              ('{KC}', '{P_KINGFISH}', 'player'),
              ('{KC}', '{P_OTHER_AG}', 'player'),
              ('{KC}', '{P_IS_AGENT}', 'super_agent'),
              ('{KC}', '{P_HORSE}', 'player'),
              ('{KC}', '{P_REF_BIG}', 'player'),
              ('{KC}', '{P_REF_TINY}', 'player'),
              ('{OTHER_CLUB}', '{P_OTHER_CL}', 'player');
            INSERT INTO public.agents (club_id, user_id, status) VALUES ('{KC}', '{P_IS_AGENT}', 'active');
            """
        )

        # Insert all test ledger legs
        psql(
            f"""
            -- 1. Weekly Kings Club club_treasury -> human player >= 1 chip (promo + Weekly Rakeback notice)
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category)
            VALUES ('44444444-4444-4444-4444-444444444401', '2026-12-28 15:00:00+00', '{KC}', 'club_treasury', '{KC}', 'player_wallet', '{P_TREASURY}', 25.50, 'rakeback');

            -- 2. Weekly Kings Club KingFish agent_wallet -> human player < 1 chip (promo + NO bell notice)
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category)
            VALUES ('44444444-4444-4444-4444-444444444402', '2026-12-28 15:00:00+00', '{KC}', 'agent_wallet', '{KF}', 'player_wallet', '{P_KINGFISH}', 0.45, 'rakeback');

            -- 3. Weekly Kings Club OTHER AGENT -> human player (NO promo -> normal chips)
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category)
            VALUES ('44444444-4444-4444-4444-444444444403', '2026-12-28 15:00:00+00', '{KC}', 'agent_wallet', '{OTHER_AGENT}', 'player_wallet', '{P_OTHER_AG}', 40.00, 'rakeback');

            -- 4. Weekly Kings Club -> active super_agent (NO promo -> excluded)
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category)
            VALUES ('44444444-4444-4444-4444-444444444404', '2026-12-28 15:00:00+00', '{KC}', 'club_treasury', '{KC}', 'player_wallet', '{P_IS_AGENT}', 50.00, 'rakeback');

            -- 5. Weekly Kings Club -> Horse (NO promo -> exempt)
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category)
            VALUES ('44444444-4444-4444-4444-444444444405', '2026-12-28 15:00:00+00', '{KC}', 'club_treasury', '{KC}', 'player_wallet', '{P_HORSE}', 70.00, 'rakeback');

            -- 6. Weekly OTHER CLUB -> human player (NO promo)
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category)
            VALUES ('44444444-4444-4444-4444-444444444406', '2026-12-28 15:00:00+00', '{OTHER_CLUB}', 'club_treasury', '{OTHER_CLUB}', 'player_wallet', '{P_OTHER_CL}', 30.00, 'rakeback');

            -- 7. Referral rakeback monday_auto on Kings Club >= 1 chip (promo + Referral Rakeback notice)
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category, metadata)
            VALUES ('44444444-4444-4444-4444-444444444407', '2026-12-28 15:05:00+00', '{KC}', 'club_treasury', '{KC}', 'player_wallet', '{P_REF_BIG}', 12.00, 'treasury_transfer', '{{"kind":"club_referral_rake_monday_auto"}}'::jsonb);

            -- 8. Referral downline rakeback on Kings Club < 1 chip (promo + NO bell notice)
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category, metadata)
            VALUES ('44444444-4444-4444-4444-444444444408', '2026-12-28 15:05:00+00', '{KC}', 'club_treasury', '{KC}', 'player_wallet', '{P_REF_TINY}', 0.35, 'treasury_transfer', '{{"kind":"club_referral_downline_rakeback"}}'::jsonb);

            -- 9. Referral rakeback on Kings Club to active agent & Horse & other club (NO promo)
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category, metadata)
            VALUES
              ('44444444-4444-4444-4444-444444444409', '2026-12-28 15:05:00+00', '{KC}', 'club_treasury', '{KC}', 'player_wallet', '{P_IS_AGENT}', 15.00, 'treasury_transfer', '{{"kind":"club_referral_rake_manual_claim"}}'::jsonb),
              ('44444444-4444-4444-4444-444444444410', '2026-12-28 15:05:00+00', '{KC}', 'club_treasury', '{KC}', 'player_wallet', '{P_HORSE}', 10.00, 'treasury_transfer', '{{"kind":"club_referral_downline_rakeback"}}'::jsonb),
              ('44444444-4444-4444-4444-444444444411', '2026-12-28 15:05:00+00', '{OTHER_CLUB}', 'club_treasury', '{OTHER_CLUB}', 'player_wallet', '{P_OTHER_CL}', 20.00, 'treasury_transfer', '{{"kind":"club_referral_rake_monday_auto"}}'::jsonb);
            """
        )

        # Verify exact 4 grants created
        grants = psql(
            "SELECT user_id || ':' || amount || ':' || split_part(source_ref, ':', 1) || ':' || source_kind || ':' || funded_from_type || ':' || coalesce(expires_at::text,'NULL') "
            "FROM public.ca_promo_play_through_grants ORDER BY user_id;"
        )
        expected_grants = "\n".join(
            [
                f"{P_TREASURY}:25.50:weekly_rakeback:club_promo:promo_wallet:NULL",
                f"{P_KINGFISH}:0.45:weekly_rakeback:club_promo:promo_wallet:NULL",
                f"{P_REF_BIG}:12.00:referral_rakeback:club_promo:promo_wallet:NULL",
                f"{P_REF_TINY}:0.35:referral_rakeback:club_promo:promo_wallet:NULL",
            ]
        )
        assert grants == expected_grants, f"Grants mismatch:\nGot:\n{grants}\nExpected:\n{expected_grants}"

        # Verify notifications: ONLY >= 1 chip grants got bell notifications, with exact wording
        notices = psql("SELECT user_id || '|' || message FROM public.notifications ORDER BY user_id;")
        expected_notices = "\n".join(
            [
                f"{P_TREASURY}|You Received 25.5 Free Chips From Weekly Rakeback.",
                f"{P_REF_BIG}|You Received 12 Free Chips From Referral Rakeback.",
            ]
        )
        assert notices == expected_notices, f"Notices mismatch:\nGot:\n{notices}\nExpected:\n{expected_notices}"

        # Verify all 4 grants recorded their received milestone (2 with notification_id, 2 without)
        ms = psql("SELECT count(*) || ':' || count(notification_id) FROM public.ca_promo_notice_milestones WHERE milestone = 'received';")
        assert ms == "4:2", f"Milestones mismatch: {ms}"

        # Verify idempotency
        assert psql(f"SELECT public.fn_ca_promo_record_rakeback_grant('44444444-4444-4444-4444-444444444401', '{KC}', '{P_TREASURY}');") == "0"
        assert psql(f"SELECT public.fn_ca_promo_record_referral_rakeback_grant('44444444-4444-4444-4444-444444444407', '{KC}', '{P_REF_BIG}');") == "0"

        # Verify zero-leak watchdog: ok=true when tracked
        wd_ok = json.loads(psql("SELECT public.fn_ca_promo_untracked_leak_check('2026-12-28 08:00:00+00'::timestamptz)::text;"))
        assert wd_ok["ok"] is True and wd_ok["leak_count"] == 0, f"Watchdog expected 0 leaks, got: {wd_ok}"

        # Verify zero-leak watchdog catches BOTH untracked weekly & referral rakeback if trigger is bypassed
        psql(
            f"""
            ALTER TABLE public.chip_ledger DISABLE TRIGGER zzz_ca_promo_custody;
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category)
            VALUES ('55555555-5555-5555-5555-555555555501', '2026-12-28 15:10:00+00', '{KC}', 'agent_wallet', '{KF}', 'player_wallet', '{P_TREASURY}', 9.00, 'rakeback');
            INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category, metadata)
            VALUES ('55555555-5555-5555-5555-555555555502', '2026-12-28 15:10:00+00', '{KC}', 'club_treasury', '{KC}', 'player_wallet', '{P_REF_BIG}', 4.00, 'treasury_transfer', '{{"kind":"club_referral_downline_rakeback"}}'::jsonb);
            ALTER TABLE public.chip_ledger ENABLE TRIGGER zzz_ca_promo_custody;
            """
        )
        wd_leak = json.loads(psql("SELECT public.fn_ca_promo_untracked_leak_check('2026-12-28 08:00:00+00'::timestamptz)::text;"))
        sources = sorted(item["leak_source"] for item in wd_leak["leaks"])
        assert wd_leak["ok"] is False and wd_leak["leak_count"] == 2 and sources == ["kings_club_referral_rakeback", "kings_club_weekly_rakeback"], f"Watchdog failed to catch leaks: {wd_leak}"

        # Verify daily digest breakdown (backdate grants to yesterday Chicago so digest includes them)
        psql("UPDATE public.ca_promo_play_through_grants SET granted_at = ((clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1)::timestamp AT TIME ZONE 'America/Chicago' + interval '4 hours';")
        digest = json.loads(psql("SELECT public.fn_ca_promo_daily_digest(((clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1))::text;"))
        rb = digest["rakeback_promo"]
        assert len(rb) == 1 and rb[0]["club_id"] == KC, f"Unexpected rakeback_promo digest: {rb}"
        assert float(rb[0]["weekly_rakeback_given"]) == 25.95 and rb[0]["weekly_rakeback_count"] == 2
        assert float(rb[0]["referral_rakeback_given"]) == 12.35 and rb[0]["referral_rakeback_count"] == 2

        # Verify @live-proof expression
        lp = psql(
            "SELECT to_regprocedure('public.fn_ca_promo_record_referral_rakeback_grant(uuid,uuid,uuid)') IS NOT NULL "
            "AND position('KINGS_CLUB_RAKEBACK_HARDENING_20261228' in pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) > 0 "
            "AND position('Weekly Rakeback' in pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure)) > 0 "
            "AND position('kings_club_weekly_rakeback' in pg_get_functiondef('public.fn_ca_promo_untracked_leak_check(timestamp with time zone)'::regprocedure)) > 0 "
            "AND position('rakeback_promo' in pg_get_functiondef('public.fn_ca_promo_daily_digest(date)'::regprocedure)) > 0 "
            "AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_record_referral_rakeback_grant(uuid,uuid,uuid)', 'execute') "
            "AND NOT has_function_privilege('anon', 'public.fn_ca_promo_record_referral_rakeback_grant(uuid,uuid,uuid)', 'execute') "
            "AND NOT has_function_privilege('service_role', 'public.fn_ca_promo_record_referral_rakeback_grant(uuid,uuid,uuid)', 'execute');"
        )
        assert lp == "t", f"@live-proof failed: {lp}"

        verdict = {"status": "passed", "checks": 12}
        if args.output is not None:
            args.output.mkdir(parents=True, exist_ok=True)
            (args.output / "verdict.json").write_text(json.dumps(verdict, indent=2) + "\n")
        print(json.dumps(verdict))
        return 0
    finally:
        if started:
            subprocess.run([str(pg / "pg_ctl"), "-D", str(data), "-m", "immediate", "stop"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
