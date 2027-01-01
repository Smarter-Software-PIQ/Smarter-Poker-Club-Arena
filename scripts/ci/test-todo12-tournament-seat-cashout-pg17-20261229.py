#!/usr/bin/env python3
"""Isolated PostgreSQL 17 fail-before / pass-after proof for migration 20261229193500."""
import os
import shutil
import socket
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIG_PATH = ROOT / "supabase/migrations/20261229193500_todo12_tournament_seat_cashout_guard_and_sng_recovery.sql"


def find_pg_bin() -> str:
    for cand in [
        os.environ.get("PG_BIN", ""),
        "/opt/homebrew/opt/postgresql@17/bin",
        "/usr/lib/postgresql/17/bin",
    ]:
        if cand and os.path.isfile(os.path.join(cand, "initdb")):
            return cand
    raise SystemExit("PG17 initdb not found")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main() -> None:
    pg_bin = find_pg_bin()
    base_tmp = os.environ.get("TMPDIR") or tempfile.gettempdir()
    workdir = tempfile.mkdtemp(prefix="pg17-tourney-seat-", dir=base_tmp)
    datadir = os.path.join(workdir, "data")
    port = free_port()

    def run(cmd, **kw):
        return subprocess.run(cmd, check=True, text=True, capture_output=True, **kw)

    def psql(sql: str, check: bool = True):
        return subprocess.run(
            [
                os.path.join(pg_bin, "psql"),
                "-h",
                "127.0.0.1",
                "-p",
                str(port),
                "-U",
                "postgres",
                "-d",
                "postgres",
                "-v",
                "ON_ERROR_STOP=1",
                "-Atqc",
                sql,
            ],
            check=check,
            text=True,
            capture_output=True,
        )

    try:
        run([os.path.join(pg_bin, "initdb"), "-D", datadir, "-U", "postgres", "-A", "trust", "--no-locale", "-E", "UTF8"])
        run(
            [
                os.path.join(pg_bin, "pg_ctl"),
                "-D",
                datadir,
                "-l",
                os.path.join(workdir, "pg.log"),
                "-o",
                f"-c unix_socket_directories= -p {port} -h 127.0.0.1 -c fsync=off -c full_page_writes=off",
                "start",
            ]
        )

        setup_sql = """
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
        END $$;
        CREATE SCHEMA IF NOT EXISTS auth;
        CREATE SCHEMA IF NOT EXISTS smarter_private;
        CREATE SCHEMA IF NOT EXISTS realtime;
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid; $$;
        CREATE OR REPLACE FUNCTION realtime.send(p jsonb, e text, t text, priv boolean) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;

        CREATE TABLE public.clubs (id uuid PRIMARY KEY, asset text DEFAULT 'chips');
        CREATE TABLE public.tournaments (
          id uuid PRIMARY KEY,
          status text NOT NULL,
          format_contract text DEFAULT 'sng-v1',
          max_players integer DEFAULT 2,
          variant text DEFAULT 'sng',
          starting_chips integer DEFAULT 300,
          current_players integer DEFAULT 2
        );
        CREATE TABLE public.tables (
          id uuid PRIMARY KEY,
          club_id uuid REFERENCES public.clubs(id),
          tournament_id uuid REFERENCES public.tournaments(id),
          status text DEFAULT 'waiting',
          current_players integer DEFAULT 2,
          hands_dealt integer DEFAULT 0
        );
        CREATE TABLE public.tournament_players (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tournament_id uuid REFERENCES public.tournaments(id),
          user_id uuid NOT NULL,
          status text NOT NULL,
          chips integer NOT NULL DEFAULT 300,
          table_id uuid,
          seat_number integer
        );
        CREATE TABLE public.table_seats (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          table_id uuid REFERENCES public.tables(id),
          user_id uuid NOT NULL,
          seat_number integer NOT NULL,
          stack numeric NOT NULL DEFAULT 300,
          joined_at timestamptz NOT NULL DEFAULT now(),
          left_at timestamptz,
          leave_pending boolean NOT NULL DEFAULT false,
          occupancy_id uuid NOT NULL DEFAULT gen_random_uuid()
        );
        CREATE TABLE public.seat_cashout_receipts (
          occupancy_id uuid PRIMARY KEY,
          user_id uuid NOT NULL,
          table_id uuid NOT NULL,
          seat_id uuid NOT NULL,
          seat_number integer NOT NULL,
          receipt jsonb NOT NULL
        );
        CREATE TABLE public.lightning_pool_session (id uuid PRIMARY KEY, anchor_seat_id uuid, exited_at timestamptz);
        CREATE TABLE smarter_private.lightning_top_up_intents (request_id uuid PRIMARY KEY, table_id uuid, user_id uuid, status text, created_at timestamptz DEFAULT now());
        CREATE TABLE public.tournament_manager_wakes (
          id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          tournament_id uuid NOT NULL,
          reason text NOT NULL,
          generation bigint NOT NULL DEFAULT 1,
          created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
          consumed_at timestamptz
        );

        CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;
        CREATE OR REPLACE FUNCTION public.fn_poker_diamond_cashout(u uuid, t uuid, s integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;
        CREATE OR REPLACE FUNCTION public.fn_cash_leave_check(u uuid, t uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"allowed":true}'::jsonb; $$;
        CREATE OR REPLACE FUNCTION public.atomic_credit_wallet_and_log(u uuid, a numeric, cat text, d text, tb uuid, h uuid, tr uuid, k text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;
        CREATE OR REPLACE FUNCTION public.fn_cash_session_close(u uuid, t uuid, s numeric, r text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_tournament_recorded_seat_first(t uuid, lock_it boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT true; $$;
        CREATE OR REPLACE FUNCTION smarter_private.tournament_rebuy_lane_held(t uuid, u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false; $$;
        CREATE OR REPLACE FUNCTION public.fn_tournament_primary_table(p_t uuid) RETURNS uuid LANGUAGE sql AS $$
          SELECT id FROM public.tables WHERE tournament_id = p_t LIMIT 1;
        $$;
        CREATE OR REPLACE FUNCTION public.fn_poker_diamond_tournament(t uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false; $$;
        CREATE OR REPLACE FUNCTION public.fn_spin_book_entry(t uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;

        CREATE OR REPLACE FUNCTION public.fn_ca_lock_tournament_seat_acquisition(p_t uuid, p_tb uuid, p_u uuid) RETURNS jsonb LANGUAGE sql AS $$
          SELECT '{"ok":true}'::jsonb;
        $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_assign_tournament_player_seat_locked(p_t uuid, p_u uuid, p_tb uuid, p_seat integer) RETURNS jsonb LANGUAGE plpgsql AS $$
        BEGIN
          UPDATE public.table_seats
             SET left_at = NULL, stack = 300, occupancy_id = gen_random_uuid()
           WHERE table_id = p_tb AND user_id = p_u AND seat_number = p_seat;
          UPDATE public.tables
             SET current_players = (SELECT count(*) FROM public.table_seats WHERE table_id = p_tb AND left_at IS NULL)
           WHERE id = p_tb;
          RETURN jsonb_build_object('ok', true, 'seat_number', p_seat);
        END $$;

        -- Pre-fix vulnerable atomic_seat_cashout_locked & fn_sync_seat_first_player_count
        CREATE OR REPLACE FUNCTION public.atomic_seat_cashout_locked(p_user_id uuid, p_table_id uuid, p_seat_number integer DEFAULT NULL, p_leave_mode text DEFAULT NULL)
          RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
        DECLARE v_seat record; v_tournament uuid;
        BEGIN
          SELECT tournament_id INTO v_tournament FROM public.tables WHERE id = p_table_id;
          SELECT * INTO v_seat FROM public.table_seats WHERE table_id = p_table_id AND user_id = p_user_id AND seat_number = p_seat_number AND left_at IS NULL FOR UPDATE;
          IF NOT FOUND THEN RETURN '{"ok":true,"stack":0,"reason":"no_active_seat"}'::jsonb; END IF;
          UPDATE public.table_seats SET left_at = now() WHERE id = v_seat.id;
          UPDATE public.tables SET current_players = (SELECT count(*) FROM public.table_seats WHERE table_id = p_table_id AND left_at IS NULL) WHERE id = p_table_id;
          RETURN jsonb_build_object('ok', true, 'stack', 0, 'tournament_table', v_tournament IS NOT NULL);
        END $$;

        CREATE OR REPLACE FUNCTION public.fn_sync_seat_first_player_count(p_tournament_id uuid)
          RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $$
        DECLARE v_table uuid; v_seats integer;
        BEGIN
          v_table := public.fn_tournament_primary_table(p_tournament_id);
          SELECT count(*) INTO v_seats FROM public.table_seats WHERE table_id = v_table AND left_at IS NULL;
          UPDATE public.tables SET current_players = v_seats WHERE id = v_table;
          UPDATE public.tournaments SET current_players = v_seats WHERE id = p_tournament_id;
          RETURN v_seats;
        END $$;

        INSERT INTO public.clubs(id, asset) VALUES ('fade0000-0000-0000-0000-000000000001', 'chips');
        INSERT INTO public.tournaments(id, status, current_players) VALUES
          ('3d18c3e7-7a34-454b-a843-0288562f9fdd', 'RUNNING', 2),
          ('11111111-2222-3333-4444-555555555555', 'REGISTERING', 1);
        INSERT INTO public.tables(id, club_id, tournament_id, current_players, hands_dealt) VALUES
          ('6cd1f886-07b9-42bb-9704-b9c87e4d78d9', 'fade0000-0000-0000-0000-000000000001', '3d18c3e7-7a34-454b-a843-0288562f9fdd', 2, 0),
          ('22222222-3333-4444-5555-666666666666', 'fade0000-0000-0000-0000-000000000001', '11111111-2222-3333-4444-555555555555', 1, 0),
          ('33333333-4444-5555-6666-777777777777', 'fade0000-0000-0000-0000-000000000001', NULL, 1, 0);
        INSERT INTO public.tournament_players(tournament_id, user_id, status, chips, table_id, seat_number) VALUES
          ('3d18c3e7-7a34-454b-a843-0288562f9fdd', 'e55f038b-a62b-432a-857e-91ae61d42217', 'playing', 300, '6cd1f886-07b9-42bb-9704-b9c87e4d78d9', 1),
          ('3d18c3e7-7a34-454b-a843-0288562f9fdd', '4b2d172a-b413-4ae5-9965-32aeefa0e849', 'playing', 300, '6cd1f886-07b9-42bb-9704-b9c87e4d78d9', 2),
          ('11111111-2222-3333-4444-555555555555', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 'registered', 300, '22222222-3333-4444-5555-666666666666', 1);
        INSERT INTO public.table_seats(table_id, user_id, seat_number, stack, left_at) VALUES
          ('6cd1f886-07b9-42bb-9704-b9c87e4d78d9', 'e55f038b-a62b-432a-857e-91ae61d42217', 1, 300, NULL),
          ('6cd1f886-07b9-42bb-9704-b9c87e4d78d9', '4b2d172a-b413-4ae5-9965-32aeefa0e849', 2, 300, NULL),
          ('22222222-3333-4444-5555-666666666666', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 1, 300, NULL),
          ('33333333-4444-5555-6666-777777777777', 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff', 1, 150, NULL);
        """
        psql(setup_sql)

        # FAIL-BEFORE reproduction: calling atomic_seat_cashout_locked + fn_sync_seat_first_player_count
        # on RUNNING SNG 3d18c3e7 vacates Rick0461's seat AND clobbers tournaments.current_players to 1!
        psql("SELECT public.atomic_seat_cashout_locked('e55f038b-a62b-432a-857e-91ae61d42217', '6cd1f886-07b9-42bb-9704-b9c87e4d78d9', 1, 'voluntary');")
        psql("SELECT public.fn_sync_seat_first_player_count('3d18c3e7-7a34-454b-a843-0288562f9fdd');")
        assert psql("SELECT count(*) FROM public.table_seats WHERE table_id = '6cd1f886-07b9-42bb-9704-b9c87e4d78d9' AND left_at IS NULL;").stdout.strip() == "1"
        assert psql("SELECT current_players FROM public.tournaments WHERE id = '3d18c3e7-7a34-454b-a843-0288562f9fdd';").stdout.strip() == "1"

        # Apply migration 20261229193500
        mig_sql = MIG_PATH.read_text(encoding="utf-8")
        run(
            [
                os.path.join(pg_bin, "psql"),
                "-h",
                "127.0.0.1",
                "-p",
                str(port),
                "-U",
                "postgres",
                "-d",
                "postgres",
                "-v",
                "ON_ERROR_STOP=1",
                "-f",
                "-",
            ],
            input=mig_sql,
        )

        # PASS-AFTER 1: Migration recovered 3d18c3e7 (both seats active, current_players = 2, wake queued)
        assert psql("SELECT count(*) FROM public.table_seats WHERE table_id = '6cd1f886-07b9-42bb-9704-b9c87e4d78d9' AND left_at IS NULL;").stdout.strip() == "2"
        assert psql("SELECT current_players FROM public.tournaments WHERE id = '3d18c3e7-7a34-454b-a843-0288562f9fdd';").stdout.strip() == "2"
        assert psql("SELECT count(*) FROM public.tournament_manager_wakes WHERE tournament_id = '3d18c3e7-7a34-454b-a843-0288562f9fdd';").stdout.strip() == "1"
        print("ok - PG17 fail-before/pass-after: dark SNG 3d18c3e7 recovered to 2 seated players with wake")

        # PASS-AFTER 2: Calling atomic_seat_cashout_locked on RUNNING playing participant now FAILS CLOSED
        refused = psql(
            "SELECT public.atomic_seat_cashout_locked('e55f038b-a62b-432a-857e-91ae61d42217', '6cd1f886-07b9-42bb-9704-b9c87e4d78d9', 1, 'voluntary');",
            check=False,
        )
        assert refused.returncode != 0
        assert "TOURNAMENT_PLAYER_STILL_ACTIVE" in refused.stderr
        assert psql("SELECT count(*) FROM public.table_seats WHERE table_id = '6cd1f886-07b9-42bb-9704-b9c87e4d78d9' AND left_at IS NULL;").stdout.strip() == "2"
        print("ok - PG17 fail-before/pass-after: atomic_seat_cashout_locked refuses RUNNING playing participant")

        # PASS-AFTER 3: REGISTERING seat-first unseat and normal cash table cashout still succeed
        reg_res = psql("SELECT (public.atomic_seat_cashout_locked('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', '22222222-3333-4444-5555-666666666666', 1, 'voluntary')->>'ok')::text;").stdout.strip()
        assert reg_res == "true"
        psql("SELECT public.fn_sync_seat_first_player_count('11111111-2222-3333-4444-555555555555');")
        assert psql("SELECT current_players FROM public.tournaments WHERE id = '11111111-2222-3333-4444-555555555555';").stdout.strip() == "0"

        cash_res = psql("SELECT (public.atomic_seat_cashout_locked('bbbbbbbb-cccc-dddd-eeee-ffffffffffff', '33333333-4444-5555-6666-777777777777', 1, 'voluntary')->>'stack')::text;").stdout.strip()
        assert cash_res == "150"

        # PASS-AFTER 4: fn_sync_seat_first_player_count does NOT clobber tournaments.current_players when RUNNING
        psql("UPDATE public.table_seats SET left_at = now() WHERE table_id = '6cd1f886-07b9-42bb-9704-b9c87e4d78d9' AND seat_number = 1;")
        psql("SELECT public.fn_sync_seat_first_player_count('3d18c3e7-7a34-454b-a843-0288562f9fdd');")
        assert psql("SELECT current_players FROM public.tables WHERE id = '6cd1f886-07b9-42bb-9704-b9c87e4d78d9';").stdout.strip() == "1"
        assert psql("SELECT current_players FROM public.tournaments WHERE id = '3d18c3e7-7a34-454b-a843-0288562f9fdd';").stdout.strip() == "2"
        print("ok - PG17 fail-before/pass-after: REGISTERING & cash cashouts preserved; RUNNING current_players protected")

        for line in mig_sql.splitlines():
            if line.startswith("-- @live-proof: "):
                expr = line[len("-- @live-proof: ") :].strip()
                ans = psql(f"SELECT ({expr})::text;").stdout.strip()
                assert ans == "true", f"@live-proof failed ({ans}): {expr}"
        print("ok - PG17 all @live-proof expressions evaluated to true")
    finally:
        subprocess.run([os.path.join(pg_bin, "pg_ctl"), "-D", datadir, "-m", "immediate", "stop"], capture_output=True)
        shutil.rmtree(workdir, ignore_errors=True)


if __name__ == "__main__":
    main()
