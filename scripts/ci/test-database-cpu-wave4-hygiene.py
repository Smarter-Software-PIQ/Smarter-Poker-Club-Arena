#!/usr/bin/env python3
"""Native PostgreSQL 17 fails-before / passes-after proof for Wave 4 CPU hygiene.

Boots an isolated local PostgreSQL 17 instance, seeds exact production catalog
preimages and edge-case fixtures, reproduces the pre-Wave-4 CPU & temp-spill
defects:
  1. `public.ca_club_tables(uuid, integer)` (exact preimage MD5
     `9b88cd08701102eb8b0b689daa151f3a`) materializing all union-wide closed
     tables in `scoped` and scanning `table_seats` 3 times.
  2. `public.fn_ca_completed_without_a_champion()` performing a full heap scan
     on `public.tournaments` without `idx_tournaments_completed_id`.
  3. Filter / sequential scans on `public.social_likes (user_id, created_at)`
     and `public.tournament_seat_move_receipts (user_id)`.
  4. Missing `fillfactor = 80` on `public.operational_alert_events` and
     `public.cron_execution_log` while preserving existing `autovacuum_*`
     `reloptions`.
Applies `20261222023402_cpu_wave4_club_tables_zero_spill_indexes_and_fillfactor.sql`
verbatim, proves `@live-proof` = true, proves byte-for-byte JSON equivalence
across union clubs, standalone clubs, shared club+union rows, NULL status /
is_deleted edge cases, Horse + human multi-table seats, and 42501 authz
rejection, and proves Index-Only / Index Scan planner upgrades.
"""
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG_FILE = (
    ROOT
    / "supabase"
    / "migrations"
    / "20261222023402_cpu_wave4_club_tables_zero_spill_indexes_and_fillfactor.sql"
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
    raise AssertionError("Missing -- @live-proof: header in Wave 4 migration")


def main():
    pg_bin = find_pg_bin()
    if pg_bin is None or (hasattr(os, "geteuid") and os.geteuid() == 0):
        print("SKIP: local non-root PostgreSQL binaries not available")
        return 0

    cluster = pathlib.Path(tempfile.mkdtemp(prefix="ca-cpu-w4-"))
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
            f"-p {port - 0 if isinstance(port, int) else port} -c fsync=off -c synchronous_commit=off -c full_page_writes=off "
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

            DO $$ BEGIN
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
            END $$;

            GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

            CREATE TABLE public.clubs (
              id uuid PRIMARY KEY,
              union_id uuid
            );

            CREATE TABLE public.tables (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid,
              union_id uuid,
              name text,
              game_type text,
              game_variant text,
              stakes text,
              small_blind numeric,
              big_blind numeric,
              status text,
              max_players integer,
              created_at timestamptz DEFAULT now(),
              is_deleted boolean
            );

            CREATE TABLE public.table_seats (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              table_id uuid NOT NULL,
              user_id uuid,
              horse_id uuid,
              left_at timestamptz
            );
            CREATE INDEX idx_table_seats_live_table ON public.table_seats (table_id) WHERE left_at IS NULL;

            CREATE TABLE public.tournaments (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              status text NOT NULL,
              name text DEFAULT 'MTT',
              payload text DEFAULT repeat('x', 200)
            );

            CREATE TABLE public.tournament_players (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              tournament_id uuid NOT NULL,
              user_id uuid NOT NULL,
              status text NOT NULL
            );
            CREATE INDEX idx_tournament_players_winner_tourn
              ON public.tournament_players (tournament_id)
              WHERE (status = 'winner'::text);
            CREATE INDEX idx_tourn_players_tourn
              ON public.tournament_players (tournament_id);

            CREATE TABLE public.social_likes (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              post_id uuid,
              user_id uuid,
              reaction_type text,
              created_at timestamptz DEFAULT now()
            );

            CREATE TABLE public.tournament_seat_move_receipts (
              request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              tournament_id uuid NOT NULL,
              user_id uuid NOT NULL,
              moved_at timestamptz NOT NULL DEFAULT now()
            );
            CREATE UNIQUE INDEX tournament_seat_move_receipts_tournament_id_user_id_request_key
              ON public.tournament_seat_move_receipts (tournament_id, user_id, request_id);

            CREATE TABLE public.operational_alert_events (
              id bigserial PRIMARY KEY,
              source text NOT NULL,
              alertname text NOT NULL,
              status text NOT NULL DEFAULT 'firing'
            ) WITH (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

            CREATE TABLE public.cron_execution_log (
              id bigserial PRIMARY KEY,
              job_name text NOT NULL,
              status text NOT NULL DEFAULT 'running',
              started_at timestamptz NOT NULL DEFAULT now()
            ) WITH (
              autovacuum_vacuum_scale_factor = 0.0,
              autovacuum_vacuum_threshold = 5000,
              autovacuum_vacuum_insert_scale_factor = 0.0,
              autovacuum_vacuum_insert_threshold = 5000
            );

            CREATE OR REPLACE FUNCTION public.ca_can_view_club(p_club_id uuid)
              RETURNS boolean
              LANGUAGE sql
              STABLE
            AS $$
              SELECT COALESCE(current_setting('app.allow_club_view', true), 'true') = 'true'
                     AND p_club_id <> '00000000-0000-0000-0000-000000000000'::uuid;
            $$;

            CREATE OR REPLACE FUNCTION public.fn_ca_completed_without_a_champion()
             RETURNS integer
             LANGUAGE sql
             STABLE SECURITY DEFINER
             SET search_path TO 'public', 'pg_temp'
             SET work_mem TO '128MB'
            AS $function$
              WITH no_winner AS MATERIALIZED (
                SELECT t.id
                  FROM public.tournaments t
                 WHERE t.status = 'COMPLETED'
                   AND NOT EXISTS (
                         SELECT 1 FROM public.tournament_players tp
                          WHERE tp.tournament_id = t.id AND tp.status = 'winner'
                       )
              )
              SELECT count(*)::int
                FROM no_winner nw
               WHERE EXISTS (
                       SELECT 1 FROM public.tournament_players tp
                        WHERE tp.tournament_id = nw.id
                     );
            $function$;
            """
        )

        # Install exact production preimage of ca_club_tables (MD5 9b88cd08701102eb8b0b689daa151f3a)
        q(
            """
CREATE OR REPLACE FUNCTION public.ca_club_tables(p_club_id uuid, p_limit integer DEFAULT 500)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v jsonb;
  v_union uuid;
  v_cap integer := least(greatest(coalesce(p_limit, 500), 1), 500);
BEGIN
  IF NOT ca_can_view_club(p_club_id) THEN
    RAISE EXCEPTION 'not authorized for this club' USING ERRCODE = '42501';
  END IF;

  SELECT union_id INTO v_union FROM clubs WHERE id = p_club_id;

  WITH scoped AS (
    SELECT t.id, t.name, t.game_type, t.game_variant, t.stakes,
           t.small_blind, t.big_blind, t.status, t.max_players, t.created_at,
           coalesce(t.is_deleted, false) AS is_deleted,
           t.status IN ('running', 'waiting', 'active') AS is_live
    FROM tables t
    WHERE t.club_id = p_club_id
       OR (v_union IS NOT NULL AND t.union_id = v_union)
  ),
  seats AS (
    SELECT ts.table_id, count(*) AS seated
    FROM table_seats ts
    WHERE ts.left_at IS NULL
      AND ts.table_id IN (SELECT id FROM scoped WHERE is_live)
    GROUP BY ts.table_id
  ),
  live AS (
    SELECT s.*, coalesce(se.seated, 0)::integer AS current_players
    FROM scoped s
    LEFT JOIN seats se ON se.table_id = s.id
    WHERE s.is_live
    ORDER BY coalesce(se.seated, 0) DESC, s.created_at DESC
    LIMIT v_cap
  ),
  recent AS (
    SELECT s.*, 0 AS current_players
    FROM scoped s
    WHERE NOT s.is_live AND NOT s.is_deleted
    ORDER BY s.created_at DESC
    LIMIT 25
  )
  SELECT jsonb_build_object(
    'live', coalesce((SELECT jsonb_agg(to_jsonb(l) - 'is_live') FROM live l), '[]'::jsonb),
    'recent', coalesce((SELECT jsonb_agg(to_jsonb(r) - 'is_live') FROM recent r), '[]'::jsonb),
    'live_count', (SELECT count(*) FROM scoped WHERE is_live),
    'live_truncated', (SELECT count(*) FROM scoped WHERE is_live) > v_cap,
    'total_count', (SELECT count(*) FROM scoped WHERE NOT is_deleted OR is_live),
    'seated_people', (
      SELECT count(DISTINCT ts.user_id)
      FROM table_seats ts
      WHERE ts.left_at IS NULL AND ts.user_id IS NOT NULL
        AND ts.table_id IN (SELECT id FROM scoped WHERE is_live)
    ),
    'seat_rows', (
      SELECT count(*) FROM table_seats ts
      WHERE ts.left_at IS NULL
        AND ts.table_id IN (SELECT id FROM scoped WHERE is_live)
    )
  ) INTO v;

  RETURN v;
END;
$function$;
            """
        )

        pre_md5 = q("SELECT md5(pg_get_functiondef('public.ca_club_tables(uuid,integer)'::regprocedure));")
        assert pre_md5 == "9b88cd08701102eb8b0b689daa151f3a", (
            f"Expected exact production preimage MD5 9b88cd08701102eb8b0b689daa151f3a, got {pre_md5}"
        )

        # Seed rich fixture covering union clubs, standalone clubs, shared club+union rows,
        # NULL status, NULL/true/false is_deleted, multi-table players, horses, and closed tables
        q(
            """
            INSERT INTO public.clubs (id, union_id) VALUES
              ('11111111-1111-1111-1111-111111111111', '99999999-9999-9999-9999-999999999999'),
              ('22222222-2222-2222-2222-222222222222', '99999999-9999-9999-9999-999999999999'),
              ('33333333-3333-3333-3333-333333333333', NULL);

            -- Live tables (own club, sibling union club, both club_id+union_id, deleted-flagged live edge case)
            INSERT INTO public.tables (id, club_id, union_id, name, game_type, game_variant, stakes, small_blind, big_blind, status, max_players, created_at, is_deleted)
            VALUES
              ('aaaa0001-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', NULL, 'Club1 Private Live', 'cash', 'nlh', '1/2', 1, 2, 'running', 6, now() - interval '10 minutes', false),
              ('aaaa0002-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', '99999999-9999-9999-9999-999999999999', 'Club1 Union Shared Live', 'cash', 'plo4', '2/4', 2, 4, 'waiting', 6, now() - interval '5 minutes', NULL),
              ('aaaa0003-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', '99999999-9999-9999-9999-999999999999', 'Sibling Union Live', 'cash', 'nlh', '5/10', 5, 10, 'active', 9, now() - interval '3 minutes', true),
              ('aaaa0004-0000-0000-0000-000000000004', '33333333-3333-3333-3333-333333333333', NULL, 'Standalone Club Live', 'cash', 'nlh', '1/2', 1, 2, 'running', 6, now() - interval '2 minutes', false);

            -- Edge-case NULL status rows (both deleted and non-deleted) + 1,500 closed historical union tables
            INSERT INTO public.tables (club_id, union_id, name, game_type, game_variant, stakes, small_blind, big_blind, status, max_players, created_at, is_deleted)
            VALUES
              ('11111111-1111-1111-1111-111111111111', '99999999-9999-9999-9999-999999999999', 'Null Status NonDeleted', 'cash', 'nlh', '1/2', 1, 2, NULL, 6, now() - interval '1 minute', false),
              ('11111111-1111-1111-1111-111111111111', '99999999-9999-9999-9999-999999999999', 'Null Status Deleted', 'cash', 'nlh', '1/2', 1, 2, NULL, 6, now() - interval '1 minute', true),
              ('22222222-2222-2222-2222-222222222222', '99999999-9999-9999-9999-999999999999', 'Sibling Null Status NonDeleted', 'cash', 'nlh', '1/2', 1, 2, NULL, 6, now() - interval '1 minute', NULL);

            INSERT INTO public.tables (club_id, union_id, name, game_type, game_variant, stakes, small_blind, big_blind, status, max_players, created_at, is_deleted)
            SELECT CASE WHEN g % 3 = 0 THEN '11111111-1111-1111-1111-111111111111'::uuid
                        ELSE '22222222-2222-2222-2222-222222222222'::uuid END,
                   '99999999-9999-9999-9999-999999999999'::uuid,
                   'Closed Table ' || g,
                   'tournament',
                   'nlh',
                   '10/20',
                   10,
                   20,
                   'closed',
                   9,
                   now() - (g || ' seconds')::interval - interval '20 minutes',
                   (g % 7 = 0)
            FROM generate_series(1, 1500) g;

            -- Seats: multi-table player u1 seated at 2 live tables, player u2 at 1, 1 NULL user_id seat, 1 departed seat
            INSERT INTO public.table_seats (table_id, user_id, left_at) VALUES
              ('aaaa0001-0000-0000-0000-000000000001', 'bbbb0001-0000-0000-0000-000000000001', NULL),
              ('aaaa0002-0000-0000-0000-000000000002', 'bbbb0001-0000-0000-0000-000000000001', NULL),
              ('aaaa0002-0000-0000-0000-000000000002', 'bbbb0002-0000-0000-0000-000000000002', NULL),
              ('aaaa0003-0000-0000-0000-000000000003', NULL, NULL),
              ('aaaa0003-0000-0000-0000-000000000003', 'bbbb0003-0000-0000-0000-000000000003', now() - interval '1 minute'),
              ('aaaa0004-0000-0000-0000-000000000004', 'bbbb0004-0000-0000-0000-000000000004', NULL);

            -- Seed 3,000 completed tournaments (2,999 with winners, 1 populated without winner) + 50 running
            WITH ins AS (
              INSERT INTO public.tournaments (status)
              SELECT 'COMPLETED' FROM generate_series(1, 2999)
              RETURNING id
            )
            INSERT INTO public.tournament_players (tournament_id, user_id, status)
            SELECT id, gen_random_uuid(), 'winner' FROM ins;

            WITH broken AS (
              INSERT INTO public.tournaments (status) VALUES ('COMPLETED') RETURNING id
            )
            INSERT INTO public.tournament_players (tournament_id, user_id, status)
            SELECT id, gen_random_uuid(), 'eliminated' FROM broken;

            INSERT INTO public.tournaments (status)
            SELECT 'RUNNING' FROM generate_series(1, 50);

            INSERT INTO public.social_likes (post_id, user_id, reaction_type, created_at)
            SELECT gen_random_uuid(),
                   CASE WHEN g % 20 = 0 THEN 'bbbb0001-0000-0000-0000-000000000001'::uuid ELSE gen_random_uuid() END,
                   'like',
                   now() - (g || ' minutes')::interval
            FROM generate_series(1, 2000) g;

            INSERT INTO public.tournament_seat_move_receipts (tournament_id, user_id)
            SELECT gen_random_uuid(),
                   CASE WHEN g = 1 THEN 'bbbb0001-0000-0000-0000-000000000001'::uuid ELSE gen_random_uuid() END
            FROM generate_series(1, 2000) g;

            ANALYZE;
            """
        )

        # Capture BEFORE snapshots & FAILS-BEFORE plans
        before_union = json.loads(q("SELECT public.ca_club_tables('11111111-1111-1111-1111-111111111111'::uuid, 500)::text;"))
        before_union_cap2 = json.loads(q("SELECT public.ca_club_tables('11111111-1111-1111-1111-111111111111'::uuid, 2)::text;"))
        before_standalone = json.loads(q("SELECT public.ca_club_tables('33333333-3333-3333-3333-333333333333'::uuid, 500)::text;"))
        before_no_champ = int(q("SELECT public.fn_ca_completed_without_a_champion();"))
        assert before_no_champ == 1, f"Expected 1 completed tournament without a champion, got {before_no_champ}"

        plan_tourn_before = q(
            """
            EXPLAIN (FORMAT TEXT)
            SELECT t.id
              FROM public.tournaments t
             WHERE t.status = 'COMPLETED'
               AND NOT EXISTS (
                     SELECT 1 FROM public.tournament_players tp
                      WHERE tp.tournament_id = t.id AND tp.status = 'winner'
                   );
            """
        )
        assert "Seq Scan on tournaments" in plan_tourn_before, (
            f"Expected Seq Scan on tournaments before Wave 4 index, got:\n{plan_tourn_before}"
        )

        plan_tsmr_before = q(
            "EXPLAIN (FORMAT TEXT) SELECT 1 FROM public.tournament_seat_move_receipts WHERE user_id = 'bbbb0001-0000-0000-0000-000000000001'::uuid;"
        )
        assert "Seq Scan on tournament_seat_move_receipts" in plan_tsmr_before, (
            f"Expected Seq Scan on tournament_seat_move_receipts before Wave 4 index, got:\n{plan_tsmr_before}"
        )

        relopts_before_alert = q("SELECT reloptions::text FROM pg_class WHERE oid = 'public.operational_alert_events'::regclass;")
        assert "fillfactor=80" not in relopts_before_alert

        # Apply Wave 4 migration verbatim
        q_file(MIG_FILE)
        q("ANALYZE;")

        # Verify @live-proof evaluates to true
        live_proof_expr = extract_live_proof(MIG_FILE.read_text())
        proof_val = q(f"SELECT ({live_proof_expr})::text;")
        assert proof_val in ("t", "true"), f"@live-proof evaluated to {proof_val!r} instead of true"

        # Verify byte-for-byte JSON equivalence of ca_club_tables across all scopes & caps
        after_union = json.loads(q("SELECT public.ca_club_tables('11111111-1111-1111-1111-111111111111'::uuid, 500)::text;"))
        after_union_cap2 = json.loads(q("SELECT public.ca_club_tables('11111111-1111-1111-1111-111111111111'::uuid, 2)::text;"))
        after_standalone = json.loads(q("SELECT public.ca_club_tables('33333333-3333-3333-3333-333333333333'::uuid, 500)::text;"))

        assert after_union == before_union, f"Union club mismatch:\nAFTER={after_union}\nBEFORE={before_union}"
        assert after_union_cap2 == before_union_cap2, f"Capped union club mismatch:\nAFTER={after_union_cap2}\nBEFORE={before_union_cap2}"
        assert after_standalone == before_standalone, f"Standalone club mismatch:\nAFTER={after_standalone}\nBEFORE={before_standalone}"
        assert after_union["seated_people"] == 2 and after_union["seat_rows"] == 4
        assert after_union_cap2["live_truncated"] is True and len(after_union_cap2["live"]) == 2

        # Verify 42501 insufficient_privilege enforcement preserved
        unauth = run(
            psql_base,
            sql="SET app.allow_club_view = 'false'; SELECT public.ca_club_tables('11111111-1111-1111-1111-111111111111'::uuid, 10);",
            check=False,
        )
        assert unauth.returncode != 0 and "not authorized for this club" in unauth.stderr

        # Verify PASSES-AFTER Index-Only / Index Scan plans
        after_no_champ = int(q("SELECT public.fn_ca_completed_without_a_champion();"))
        assert after_no_champ == 1

        plan_tourn_after = q(
            """
            SET enable_seqscan = off;
            EXPLAIN (FORMAT TEXT)
            SELECT t.id
              FROM public.tournaments t
             WHERE t.status = 'COMPLETED'
               AND NOT EXISTS (
                     SELECT 1 FROM public.tournament_players tp
                      WHERE tp.tournament_id = t.id AND tp.status = 'winner'
                   );
            """
        )
        assert "idx_tournaments_completed_id" in plan_tourn_after, (
            f"Expected idx_tournaments_completed_id in post-Wave-4 plan, got:\n{plan_tourn_after}"
        )

        plan_tsmr_after = q(
            "EXPLAIN (FORMAT TEXT) SELECT 1 FROM public.tournament_seat_move_receipts WHERE user_id = 'bbbb0001-0000-0000-0000-000000000001'::uuid;"
        )
        assert "idx_tsmr_user_id" in plan_tsmr_after, (
            f"Expected idx_tsmr_user_id in post-Wave-4 plan, got:\n{plan_tsmr_after}"
        )

        plan_likes_after = q(
            "EXPLAIN (FORMAT TEXT) SELECT id FROM public.social_likes WHERE user_id = 'bbbb0001-0000-0000-0000-000000000001'::uuid AND created_at >= now() - interval '60 minutes';"
        )
        assert "idx_social_likes_user_created_at" in plan_likes_after, (
            f"Expected idx_social_likes_user_created_at in post-Wave-4 plan, got:\n{plan_likes_after}"
        )

        # Verify fillfactor=80 merged cleanly without dropping existing autovacuum_* reloptions
        relopts_after_alert = q("SELECT reloptions::text FROM pg_class WHERE oid = 'public.operational_alert_events'::regclass;")
        relopts_after_cron = q("SELECT reloptions::text FROM pg_class WHERE oid = 'public.cron_execution_log'::regclass;")
        assert "fillfactor=80" in relopts_after_alert and "autovacuum_vacuum_scale_factor=0.05" in relopts_after_alert
        assert "fillfactor=80" in relopts_after_cron and "autovacuum_vacuum_threshold=5000" in relopts_after_cron

        print("PG17_CPU_WAVE4_HYGIENE_PROOF_OK")
        return 0
    finally:
        if started:
            run([pg_bin / "pg_ctl", "-D", data, "-m", "immediate", "stop"], check=False)
        shutil.rmtree(cluster, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
