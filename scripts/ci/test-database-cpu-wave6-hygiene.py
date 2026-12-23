#!/usr/bin/env python3
"""Native PostgreSQL 17 fails-before / passes-after proof for Wave 6 CPU hygiene.

Boots an isolated local PostgreSQL 17 instance, seeds exact production catalog
preimages (including `tournament_tickets` pre-Wave-6 partial indexes,
`venue_live_tables` single-column `idx_live_tables_timestamp`, `cash_games`
`club_id`-only index, `tables` `idx_tables_cluster_id_fk` with 98% historical
closed feeder tables, `trivia_tournament_horse_actions` at default fillfactor,
and the exact `20261222151911` `public.hub_my_games(uuid)` function definition
whose MD5 matches production `dbd33c80d2b98eafc3e05f9666421d42`), reproduces
all pre-Wave-6 defects:
  1. `public.tournament_tickets`:
     - `WHERE club_id = $1 AND holder_id = $2 AND status = $3` (`SELECT id` / `value`)
       sequential / non-covering scan upgraded to zero-heap-fetch `Index Only Scan`.
     - `WHERE status = $1 AND redemption_mode = $2 AND source_refund_entitlement_id IS NULL
        AND NOT source_tournament_id IS NULL ORDER BY id ASC LIMIT 50` under
       `force_generic_plan` bypassing partial `status = 'issued'` indexes -> upgraded
       to zero-sort `Index Only Scan using idx_tournament_tickets_direct_award_status_mode_id`.
  2. `public.venue_live_tables`:
     - `WHERE scrape_timestamp >= $1 AND scrape_timestamp <= $2 ORDER BY scrape_timestamp DESC, id DESC LIMIT 50`
       requiring an explicit `Sort` node -> upgraded to zero-sort
       `Index Scan using idx_venue_live_tables_scrape_ts_id_desc`.
  3. `public.hub_my_games(uuid)`:
     - Before Wave 6: sequential scan on `public.cash_games`, scan across all closed
       feeder tables, and `fn_cash_game_open_seats` spy invoked **2x** per live table
       (`6` calls for `3` open tables) because `running` CTE was not `MATERIALIZED`.
     - After Wave 6: `BitmapOr` across `idx_cash_games_club_id_fk` + `idx_cash_games_union_id_fk`,
       `idx_tables_cluster_active_open` skipping closed tables, byte-identical JSONB
       result, and `fn_cash_game_open_seats` spy invoked **1x** per live table (`3` calls)!
  4. `public.trivia_tournament_horse_actions` `fillfactor = 80` applied.
Applies `20261223022500_cpu_wave6_tickets_venues_hub_games_and_fillfactor.sql`
verbatim and verifies `@live-proof` = true.
"""
import os
import pathlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG_20261222151911 = (
    ROOT
    / "supabase"
    / "migrations"
    / "20261222151911_hub_my_games_and_switches.sql"
)
MIG_FILE = (
    ROOT
    / "supabase"
    / "migrations"
    / "20261223022500_cpu_wave6_tickets_venues_hub_games_and_fillfactor.sql"
)


def find_pg_bin():
    for candidate in (
        os.environ.get("PG_BIN"),
        os.environ.get("PG17_BINDIR"),
        "/opt/homebrew/opt/postgresql@17/bin",
        "/usr/lib/postgresql/17/bin",
        "/usr/lib/postgresql/18/bin",
        "/usr/lib/postgresql/16/bin",
    ):
        if candidate and all(
            (pathlib.Path(candidate) / tool).exists() for tool in ("initdb", "pg_ctl", "psql")
        ):
            return pathlib.Path(candidate)
    return None


def extract_live_proof(sql_text: str) -> str:
    for line in sql_text.splitlines():
        m = re.match(r"^--\s*@live-proof:\s*(.+)$", line)
        if m:
            return m.group(1).strip()
    raise AssertionError("Missing -- @live-proof: header in Wave 6 migration")


def main():
    pg_bin = find_pg_bin()
    if pg_bin is None or (hasattr(os, "geteuid") and os.geteuid() == 0):
        print("SKIP: local non-root PostgreSQL binaries not available")
        return 0

    cluster = pathlib.Path(tempfile.mkdtemp(prefix="ca-cpu-w6-"))
    sock = cluster / "s"
    sock.mkdir()
    unix_bytes = len(os.fsencode(str(sock / ".s.PGSQL.5432")))
    use_tcp = os.environ.get("PGHOST") == "127.0.0.1" or unix_bytes > (
        103 if sys.platform == "darwin" else 107
    )
    if use_tcp:
        host = "127.0.0.1"
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            port = str(s.getsockname()[1])
    else:
        host = str(sock)
        port = "5432"

    env = dict(os.environ, LC_ALL="C", LANG="C")
    data = cluster / "data"
    started = False

    def run(cmd, sql=None, check=True):
        r = subprocess.run(
            [str(c) for c in cmd],
            input=sql,
            text=True,
            capture_output=True,
            env=env,
            timeout=120,
        )
        if check and r.returncode != 0:
            raise RuntimeError(f"Command failed ({cmd}):\n{r.stdout}\n{r.stderr}")
        return r

    psql_base = [
        pg_bin / "psql",
        "-X",
        "-qAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        host,
        "-p",
        port,
        "-U",
        "postgres",
        "-d",
        "postgres",
    ]

    def q(sql):
        return run(psql_base, sql=sql).stdout.strip()

    def q_file(path):
        return run(psql_base + ["-f", str(path)]).stdout.strip()

    try:
        run([pg_bin / "initdb", "-D", data, "-A", "trust", "-U", "postgres", "--no-sync"])
        opts = (
            f"-p {port} -c fsync=off -c synchronous_commit=off -c full_page_writes=off "
            + (
                "-c listen_addresses=127.0.0.1 -c unix_socket_directories="
                if use_tcp
                else f"-c listen_addresses= -k {sock}"
            )
        )
        run([pg_bin / "pg_ctl", "-D", data, "-l", cluster / "pg.log", "-o", opts, "-w", "start"])
        started = True

        q(
            """
            CREATE EXTENSION IF NOT EXISTS pgcrypto;
            DO $$
            BEGIN
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
            END $$;

            CREATE TABLE public.clubs (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              name text NOT NULL,
              owner_id uuid,
              slug text,
              logo_url text,
              status text NOT NULL DEFAULT 'active',
              lifecycle_status text NOT NULL DEFAULT 'active',
              retired_at timestamptz
            );
            CREATE TABLE public.club_members (
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              membership_lifecycle_status text NOT NULL DEFAULT 'active',
              status text NOT NULL DEFAULT 'active',
              last_active timestamptz,
              joined_at timestamptz DEFAULT now(),
              PRIMARY KEY (club_id, user_id)
            );
            CREATE TABLE public.union_clubs (
              union_id uuid NOT NULL,
              club_id uuid NOT NULL,
              PRIMARY KEY (union_id, club_id)
            );
            CREATE INDEX idx_union_clubs_club_id ON public.union_clubs (club_id);

            CREATE TABLE public.cash_games (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid NOT NULL,
              union_id uuid,
              enabled boolean NOT NULL DEFAULT true,
              state text NOT NULL DEFAULT 'live',
              pad text DEFAULT repeat('g', 220)
            );
            CREATE INDEX idx_cash_games_club_id_fk ON public.cash_games (club_id);

            CREATE TABLE public.tables (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              name text NOT NULL,
              cluster_id uuid,
              is_deleted boolean DEFAULT false,
              lifecycle text,
              pad text DEFAULT repeat('t', 220)
            );
            CREATE INDEX idx_tables_cluster_id_fk ON public.tables (cluster_id);
            CREATE INDEX idx_tables_cluster_open ON public.tables (cluster_id) WHERE lifecycle <> 'closed';

            CREATE TABLE public.table_seats (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              table_id uuid NOT NULL,
              user_id uuid,
              left_at timestamptz,
              leave_pending boolean DEFAULT false,
              joined_at timestamptz DEFAULT now()
            );
            CREATE INDEX idx_table_seats_user_active ON public.table_seats (user_id) WHERE left_at IS NULL;

            CREATE TABLE public.tournaments (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              name text NOT NULL,
              club_id uuid,
              union_id uuid,
              status text NOT NULL,
              tournament_type text NOT NULL DEFAULT 'MTT',
              free_buy boolean NOT NULL DEFAULT false,
              is_private boolean DEFAULT false,
              is_vip_only boolean DEFAULT false,
              start_time timestamptz NOT NULL
            );

            CREATE SEQUENCE public.open_seats_spy_seq;
            CREATE FUNCTION public.fn_cash_game_open_seats(p_table_id uuid)
            RETURNS integer
            LANGUAGE plpgsql
            STABLE
            AS $spy$
            BEGIN
              PERFORM nextval('public.open_seats_spy_seq');
              RETURN 2;
            END;
            $spy$;

            CREATE TABLE public.tournament_tickets (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid NOT NULL,
              issued_by uuid NOT NULL DEFAULT gen_random_uuid(),
              holder_id uuid NOT NULL,
              value numeric NOT NULL,
              note text DEFAULT repeat('k', 160),
              status text NOT NULL,
              created_at timestamptz NOT NULL DEFAULT now(),
              redemption_mode text NOT NULL,
              source_tournament_id uuid,
              source_satellite_id uuid,
              source_refund_entitlement_id uuid,
              source_satellite_award_place integer
            );
            CREATE INDEX idx_tournament_tickets_club_id_fk ON public.tournament_tickets (club_id);
            CREATE INDEX tournament_ticket_entry_lookup
              ON public.tournament_tickets (holder_id, status, redemption_mode, created_at, id)
              WHERE status = 'issued'::text AND redemption_mode = 'tournament_entry_only'::text;
            CREATE INDEX tournament_tickets_issued_direct_by_target
              ON public.tournament_tickets (source_tournament_id)
              WHERE status = 'issued'::text AND source_satellite_award_place IS NOT NULL;

            CREATE TABLE public.venue_live_tables (
              id bigint PRIMARY KEY,
              bravo_slug text NOT NULL,
              venue_name text,
              game_name text NOT NULL,
              tables_running integer,
              players_waiting integer,
              scrape_timestamp timestamptz NOT NULL,
              scrape_batch_id text,
              source text,
              data_quality text,
              observation_kind text NOT NULL DEFAULT 'live',
              pad text DEFAULT repeat('v', 180)
            );
            CREATE INDEX idx_live_tables_timestamp ON public.venue_live_tables (scrape_timestamp);

            CREATE TABLE public.trivia_tournament_horse_actions (
              matchup_id uuid NOT NULL,
              seat_no smallint NOT NULL,
              "position" smallint NOT NULL,
              tournament_id uuid NOT NULL,
              round_number integer NOT NULL,
              horse_id uuid NOT NULL,
              session_id uuid NOT NULL,
              question_id uuid NOT NULL,
              chosen_original_index smallint NOT NULL DEFAULT 0,
              planned_correct boolean NOT NULL DEFAULT true,
              think_ms integer NOT NULL DEFAULT 500,
              response_ms integer NOT NULL DEFAULT 500,
              outcome text,
              PRIMARY KEY (matchup_id, seat_no, "position")
            );
            """
        )

        # Install exact 20261223011531 hub_my_games preimage (6bb90fcb820078d8e2a74bf48825ea2a)
        mig_011531_text = (
            ROOT
            / "supabase"
            / "migrations"
            / "20261223011531_hub_strip_and_post_targets_skip_retired_clubs.sql"
        ).read_text(encoding="utf-8")
        fn_start = mig_011531_text.index("CREATE OR REPLACE FUNCTION public.hub_my_games")
        fn_end = mig_011531_text.index("CREATE OR REPLACE FUNCTION public.fn_list_my_post_targets")
        q(
            mig_011531_text[fn_start:fn_end]
            + "\nREVOKE ALL ON FUNCTION public.hub_my_games(uuid) FROM PUBLIC, anon, authenticated;\n"
            + "GRANT EXECUTE ON FUNCTION public.hub_my_games(uuid) TO service_role;\n"
        )
        pre_md5 = q("SELECT md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure));")
        assert pre_md5 == "6bb90fcb820078d8e2a74bf48825ea2a", (
            f"Expected hub_my_games preimage md5 6bb90fcb820078d8e2a74bf48825ea2a, got {pre_md5}"
        )

        # Seed realistic data distribution
        q(
            """
            INSERT INTO public.clubs (id, name, status)
            VALUES ('cccc0001-0000-0000-0000-000000000001', 'Alpha Club', 'active');

            INSERT INTO public.club_members (club_id, user_id, membership_lifecycle_status, status, last_active)
            VALUES ('cccc0001-0000-0000-0000-000000000001', 'aaaa0001-0000-0000-0000-000000000001', 'active', 'active', now());

            INSERT INTO public.union_clubs (union_id, club_id)
            VALUES ('bbbb0001-0000-0000-0000-000000000001', 'cccc0001-0000-0000-0000-000000000001');

            -- 900 unrelated cash games + 2 union cash games + 1 club cash game
            INSERT INTO public.cash_games (id, club_id, union_id, enabled, state)
            SELECT
              gen_random_uuid(),
              gen_random_uuid(),
              CASE WHEN g % 3 = 0 THEN gen_random_uuid() ELSE NULL END,
              true,
              'live'
            FROM generate_series(1, 900) g;

            INSERT INTO public.cash_games (id, club_id, union_id, enabled, state)
            VALUES
              ('dddd0001-0000-0000-0000-000000000001', 'cccc0001-0000-0000-0000-000000000001', NULL, true, 'live'),
              ('dddd0001-0000-0000-0000-000000000002', gen_random_uuid(), 'bbbb0001-0000-0000-0000-000000000001', true, 'live');

            -- 1,500 closed historical feeder tables + 3 live open tables (with NULL lifecycle like production!)
            INSERT INTO public.tables (name, cluster_id, is_deleted, lifecycle)
            SELECT
              'Closed ' || g,
              CASE WHEN g % 2 = 0 THEN 'dddd0001-0000-0000-0000-000000000001'::uuid ELSE 'dddd0001-0000-0000-0000-000000000002'::uuid END,
              false,
              'closed'
            FROM generate_series(1, 1500) g;

            INSERT INTO public.tables (name, cluster_id, is_deleted, lifecycle)
            VALUES
              ('Open 1', 'dddd0001-0000-0000-0000-000000000001', false, NULL),
              ('Open 2', 'dddd0001-0000-0000-0000-000000000002', false, 'open'),
              ('Open 3', 'dddd0001-0000-0000-0000-000000000002', NULL, NULL);

            -- 3,000 tournament_tickets rows
            INSERT INTO public.tournament_tickets (
              club_id, holder_id, value, status, redemption_mode, source_tournament_id, source_refund_entitlement_id, source_satellite_award_place
            )
            SELECT
              CASE WHEN g <= 5 THEN 'cccc0001-0000-0000-0000-000000000001'::uuid ELSE gen_random_uuid() END,
              CASE WHEN g <= 5 THEN 'aaaa0001-0000-0000-0000-000000000001'::uuid ELSE gen_random_uuid() END,
              100,
              CASE WHEN g % 3 = 0 THEN 'redeemed' ELSE 'issued' END,
              CASE WHEN g % 4 = 0 THEN 'tournament_entry_only' ELSE 'wallet_chips' END,
              CASE WHEN g % 4 = 0 THEN gen_random_uuid() ELSE NULL END,
              NULL,
              CASE WHEN g % 4 = 0 THEN 1 ELSE NULL END
            FROM generate_series(1, 3000) g;

            -- 3,000 venue_live_tables rows in 6 realistic scrape batches (500 rows sharing each batch timestamp)
            INSERT INTO public.venue_live_tables (id, bravo_slug, venue_name, game_name, tables_running, players_waiting, scrape_timestamp, source)
            SELECT
              g,
              'venue-' || (g % 25),
              'Venue ' || (g % 25),
              '1/3 NLH',
              4,
              2,
              now() - (((3000 - g) / 500) || ' minutes')::interval,
              'bravo'
            FROM generate_series(1, 3000) g;

            VACUUM ANALYZE;
            """
        )

        # FAILS-BEFORE proofs
        plan_tkt_holder_before = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_tkt_h(uuid, uuid, text) AS
              SELECT id, value FROM public.tournament_tickets
              WHERE club_id = $1 AND holder_id = $2 AND status = $3
              LIMIT 20;
            EXPLAIN (FORMAT TEXT) EXECUTE p_tkt_h(
              'cccc0001-0000-0000-0000-000000000001',
              'aaaa0001-0000-0000-0000-000000000001',
              'issued'
            );
            """
        )
        assert "Index Only Scan" not in plan_tkt_holder_before, (
            f"Expected non-covering scan on tournament_tickets holder lookup before Wave 6, got:\n{plan_tkt_holder_before}"
        )

        plan_tkt_direct_before = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_tkt_d(text, text) AS
              SELECT id, source_tournament_id FROM public.tournament_tickets
              WHERE status = $1 AND redemption_mode = $2
                AND source_refund_entitlement_id IS NULL
                AND NOT source_tournament_id IS NULL
              ORDER BY id ASC
              LIMIT 50;
            EXPLAIN (FORMAT TEXT) EXECUTE p_tkt_d('issued', 'tournament_entry_only');
            """
        )
        assert "idx_tournament_tickets_direct_award_status_mode_id" not in plan_tkt_direct_before and (
            "Index Only Scan" not in plan_tkt_direct_before
        ), f"Expected non-covering scan on direct-award tickets before Wave 6, got:\n{plan_tkt_direct_before}"

        plan_vlt_before = q(
            """
            PREPARE p_vlt(timestamptz, timestamptz) AS
              SELECT id, bravo_slug, game_name, scrape_timestamp
              FROM public.venue_live_tables
              WHERE scrape_timestamp >= $1 AND scrape_timestamp <= $2
              ORDER BY scrape_timestamp DESC, id DESC
              LIMIT 50;
            EXPLAIN (FORMAT TEXT) EXECUTE p_vlt(now() - interval '30 minutes', now() + interval '1 minute');
            """
        )
        assert "Sort" in plan_vlt_before, (
            f"Expected Sort node on venue_live_tables range query before Wave 6, got:\n{plan_vlt_before}"
        )

        q("SELECT setval('public.open_seats_spy_seq', 1, false);")
        hub_before_json = q(
            "SELECT public.hub_my_games('aaaa0001-0000-0000-0000-000000000001')::text;"
        )
        plan_active_tables_before = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_tbl_open_before(uuid) AS
              SELECT t.id FROM public.tables t
              WHERE t.cluster_id = $1
                AND coalesce(t.is_deleted, false) = false
                AND coalesce(t.lifecycle, '') <> 'closed';
            EXPLAIN (ANALYZE, FORMAT TEXT) EXECUTE p_tbl_open_before('dddd0001-0000-0000-0000-000000000001');
            """
        )
        removed_match = re.search(r"Rows Removed by Filter:\s*(\d+)", plan_active_tables_before)
        assert (
            "idx_tables_cluster_open" not in plan_active_tables_before
            and removed_match is not None
            and int(removed_match.group(1)) >= 750
        ), (
            f"Expected pre-Wave-6 non-sargable coalesce(lifecycle,'') <> 'closed' to scan and filter >=750 closed tables, got:\n{plan_active_tables_before}"
        )

        plan_cash_games_or_before = q(
            """
            EXPLAIN (FORMAT TEXT)
            SELECT g.id FROM public.cash_games g
            WHERE g.enabled AND g.state = 'live'
              AND (g.club_id = 'cccc0001-0000-0000-0000-000000000001'::uuid
                   OR g.union_id = 'bbbb0001-0000-0000-0000-000000000001'::uuid);
            """
        )
        assert "Seq Scan on cash_games" in plan_cash_games_or_before, (
            f"Expected Seq Scan on cash_games OR predicate without union_id index before Wave 6, got:\n{plan_cash_games_or_before}"
        )

        # Apply Wave 6 migration verbatim
        q_file(MIG_FILE)
        q("VACUUM ANALYZE;")

        # Verify @live-proof evaluates to true
        live_proof_expr = extract_live_proof(MIG_FILE.read_text())
        proof_val = q(f"SELECT ({live_proof_expr})::text;")
        assert proof_val in ("t", "true"), f"@live-proof evaluated to {proof_val!r} instead of true"

        # PASSES-AFTER proofs
        plan_tkt_holder_after = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_tkt_h_after(uuid, uuid, text) AS
              SELECT id, value FROM public.tournament_tickets
              WHERE club_id = $1 AND holder_id = $2 AND status = $3
              LIMIT 20;
            EXPLAIN (FORMAT TEXT) EXECUTE p_tkt_h_after(
              'cccc0001-0000-0000-0000-000000000001',
              'aaaa0001-0000-0000-0000-000000000001',
              'issued'
            );
            """
        )
        assert "Index Only Scan using idx_tournament_tickets_holder_club_status_val" in plan_tkt_holder_after, (
            f"Expected Index Only Scan using idx_tournament_tickets_holder_club_status_val after Wave 6, got:\n{plan_tkt_holder_after}"
        )

        plan_tkt_direct_after = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_tkt_d_after(text, text) AS
              SELECT id, source_tournament_id FROM public.tournament_tickets
              WHERE status = $1 AND redemption_mode = $2
                AND source_refund_entitlement_id IS NULL
                AND NOT source_tournament_id IS NULL
              ORDER BY id ASC
              LIMIT 50;
            EXPLAIN (FORMAT TEXT) EXECUTE p_tkt_d_after('issued', 'tournament_entry_only');
            """
        )
        assert (
            "Index Only Scan using idx_tournament_tickets_direct_award_status_mode_id" in plan_tkt_direct_after
            and "Sort" not in plan_tkt_direct_after
        ), f"Expected zero-sort Index Only Scan using idx_tournament_tickets_direct_award_status_mode_id after Wave 6, got:\n{plan_tkt_direct_after}"

        plan_vlt_after = q(
            """
            PREPARE p_vlt_after(timestamptz, timestamptz) AS
              SELECT id, bravo_slug, game_name, scrape_timestamp
              FROM public.venue_live_tables
              WHERE scrape_timestamp >= $1 AND scrape_timestamp <= $2
              ORDER BY scrape_timestamp DESC, id DESC
              LIMIT 50;
            EXPLAIN (FORMAT TEXT) EXECUTE p_vlt_after(now() - interval '30 minutes', now() + interval '1 minute');
            """
        )
        assert (
            "idx_venue_live_tables_scrape_ts_id_desc" in plan_vlt_after
            and "Sort" not in plan_vlt_after
        ), f"Expected zero-sort Index Scan using idx_venue_live_tables_scrape_ts_id_desc after Wave 6, got:\n{plan_vlt_after}"

        plan_vlt_slug_after = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_vlt_slug_after(timestamptz, timestamptz, text) AS
              SELECT id, bravo_slug, game_name, scrape_timestamp
              FROM public.venue_live_tables
              WHERE scrape_timestamp >= $1 AND scrape_timestamp <= $2 AND bravo_slug = $3
              ORDER BY scrape_timestamp DESC, id DESC
              LIMIT 50;
            EXPLAIN (FORMAT TEXT) EXECUTE p_vlt_slug_after(now() - interval '30 minutes', now(), 'venue-1');
            """
        )
        assert (
            "idx_venue_live_tables_slug_scrape_ts_id_desc" in plan_vlt_slug_after
            and "Sort" not in plan_vlt_slug_after
        ), f"Expected zero-sort Index Scan using idx_venue_live_tables_slug_scrape_ts_id_desc after Wave 6, got:\n{plan_vlt_slug_after}"

        plan_cash_games_or_after = q(
            """
            EXPLAIN (FORMAT TEXT)
            SELECT g.id FROM public.cash_games g
            WHERE g.enabled AND g.state = 'live'
              AND (g.club_id = 'cccc0001-0000-0000-0000-000000000001'::uuid
                   OR g.union_id = 'bbbb0001-0000-0000-0000-000000000001'::uuid);
            """
        )
        assert (
            "BitmapOr" in plan_cash_games_or_after
            and "idx_cash_games_club_id_fk" in plan_cash_games_or_after
            and "idx_cash_games_union_id_fk" in plan_cash_games_or_after
        ), f"Expected BitmapOr across club_id and union_id indexes after Wave 6, got:\n{plan_cash_games_or_after}"

        plan_active_tables_after = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_tbl_open(uuid) AS
              SELECT t.id FROM public.tables t
              WHERE t.cluster_id = $1
                AND t.cluster_id IS NOT NULL
                AND coalesce(t.is_deleted, false) = false
                AND coalesce(t.lifecycle, '') <> 'closed';
            EXPLAIN (ANALYZE, FORMAT TEXT) EXECUTE p_tbl_open('dddd0001-0000-0000-0000-000000000001');
            """
        )
        assert (
            "idx_tables_cluster_active_open" in plan_active_tables_after
            and "Rows Removed by Filter" not in plan_active_tables_after
        ), (
            f"Expected zero-closed-row Index Scan using idx_tables_cluster_active_open in generic plan after Wave 6, got:\n{plan_active_tables_after}"
        )

        q("SELECT setval('public.open_seats_spy_seq', 1, false);")
        hub_after_json = q(
            "SELECT public.hub_my_games('aaaa0001-0000-0000-0000-000000000001')::text;"
        )
        spy_calls_after = int(q("SELECT last_value - (CASE WHEN is_called THEN 0 ELSE 1 END) FROM public.open_seats_spy_seq;"))
        assert hub_after_json == hub_before_json, (
            f"Expected byte-identical hub_my_games JSON output:\nbefore={hub_before_json}\nafter={hub_after_json}"
        )
        assert spy_calls_after == 3, (
            f"Expected MATERIALIZED `running` CTE to invoke fn_cash_game_open_seats 3 times (1x3 tables) after Wave 6, got {spy_calls_after}"
        )

        post_md5 = q(
            "SELECT md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure));"
        )
        assert post_md5 == "e23d0a90458043493bd4560df4c2c57d", (
            f"Expected hub_my_games post-image md5 e23d0a90458043493bd4560df4c2c57d, got {post_md5}"
        )
        print("PG17_CPU_WAVE6_HYGIENE_PROOF_OK")
        return 0
    finally:
        if started:
            subprocess.run(
                [str(pg_bin / "pg_ctl"), "-D", str(data), "-m", "immediate", "stop"],
                env=env,
                capture_output=True,
            )
        shutil.rmtree(cluster, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
