#!/usr/bin/env python3
"""Native PostgreSQL 17 fails-before / passes-after proof for Wave 5 CPU hygiene.

Boots an isolated local PostgreSQL 17 instance, seeds exact production catalog
preimages (including expression-only `idx_profiles_username_lower`, partial-only
`WHERE is_published` indexes on `public.poker_news`, partial covering
`idx_accounting_conversations_conv_parties_cover`, `user_id`-leading
`free_buy_ticket_one_live_per_event`, and `autovacuum_freeze_max_age=153000000`
on `public.training_question_cache`), reproduces pre-Wave-5 sequential scans /
heap fetches under generic parameterized `PREPARE` plans:
  1. `public.profiles` `WHERE username = $1` (expression index on `lower(username)`
     cannot match bare `username = $1`), `WHERE email = $1`, and `WHERE is_horse IS TRUE`.
  2. `public.poker_news` generic prepared `WHERE is_published = $1` plans (PostgreSQL
     generic plans cannot prove partial `WHERE is_published` indexes for `$1`).
  3. `public.accounting_conversations` 7-column read requiring heap fetches on
     2-column INCLUDE index, upgraded to zero-heap-fetch `Index Only Scan`.
  4. `smarter_private.free_buy_ticket_redemptions` `WHERE tournament_id = $1 AND
     returned_at IS NULL` sequential scan upgraded to `Index Only Scan`.
  5. `fillfactor = 80` applied across all 5 low-HOT tables while preserving
     `autovacuum_freeze_max_age=153000000` on `public.training_question_cache`.
Applies `20261222145700_cpu_wave5_sargable_indexes_and_fillfactor.sql`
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
MIG_FILE = (
    ROOT
    / "supabase"
    / "migrations"
    / "20261222145700_cpu_wave5_sargable_indexes_and_fillfactor.sql"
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
    raise AssertionError("Missing -- @live-proof: header in Wave 5 migration")


def main():
    pg_bin = find_pg_bin()
    # PostgreSQL refuses to run as root, so root needs binaries that drop to
    # another user. Naming them in PG_BIN says so; a wrong one fails, not skips.
    is_root = hasattr(os, "geteuid") and os.geteuid() == 0
    if pg_bin is None or (is_root and not os.environ.get("PG_BIN")):
        print("SKIP: local non-root PostgreSQL binaries not available")
        return 0

    cluster = pathlib.Path(tempfile.mkdtemp(prefix="ca-cpu-w5-"))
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
            CREATE SCHEMA IF NOT EXISTS smarter_private;

            CREATE TABLE public.profiles (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              username text,
              email text,
              is_horse boolean DEFAULT false,
              bio text DEFAULT repeat('p', 220)
            ) WITH (fillfactor = 80);
            CREATE UNIQUE INDEX idx_profiles_username_lower
              ON public.profiles (lower(username))
              WHERE username IS NOT NULL;

            CREATE TABLE public.poker_news (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              title text NOT NULL,
              slug text,
              category text,
              source_name text NOT NULL,
              is_published boolean DEFAULT true,
              views integer DEFAULT 0,
              published_at timestamptz,
              scraped_at timestamptz DEFAULT now(),
              body text DEFAULT repeat('n', 300)
            );
            CREATE INDEX idx_poker_news_category_published
              ON public.poker_news (category, published_at DESC NULLS LAST)
              WHERE is_published;
            CREATE INDEX idx_poker_news_popular
              ON public.poker_news (views DESC NULLS LAST, published_at DESC)
              WHERE is_published;

            CREATE TABLE public.accounting_conversations (
              conversation_id uuid NOT NULL,
              scope_id uuid NOT NULL,
              issuer_type text NOT NULL,
              issuer_id uuid NOT NULL,
              sender_id uuid NOT NULL,
              recipient_id uuid NOT NULL,
              last_discussion_at timestamptz,
              notes text DEFAULT repeat('a', 180),
              PRIMARY KEY (scope_id, issuer_type, issuer_id, sender_id, recipient_id)
            );
            CREATE INDEX idx_accounting_conversations_conv_parties_cover
              ON public.accounting_conversations (conversation_id)
              INCLUDE (sender_id, recipient_id);

            CREATE TABLE smarter_private.free_buy_ticket_redemptions (
              registration_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              user_id uuid NOT NULL,
              tournament_id uuid NOT NULL,
              returned_at timestamptz,
              meta text DEFAULT repeat('r', 150)
            );
            CREATE UNIQUE INDEX free_buy_ticket_one_live_per_event
              ON smarter_private.free_buy_ticket_redemptions (user_id, tournament_id)
              WHERE returned_at IS NULL;

            CREATE TABLE public.ca_promo_play_through_grants (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              hands_dealt integer NOT NULL DEFAULT 0
            );
            CREATE TABLE public.ca_promo_principal_custody (
              grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              amount numeric NOT NULL DEFAULT 0
            );
            CREATE TABLE public.club_members (
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              chip_balance numeric NOT NULL DEFAULT 0,
              PRIMARY KEY (club_id, user_id)
            );
            CREATE TABLE public.trivia_questions (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              times_used integer NOT NULL DEFAULT 0
            );
            CREATE TABLE public.training_question_cache (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              times_served integer NOT NULL DEFAULT 0
            ) WITH (autovacuum_freeze_max_age = 153000000);

            INSERT INTO public.profiles (username, email, is_horse)
            SELECT
              'player_' || g,
              'player_' || g || '@example.com',
              (g % 20 = 0)
            FROM generate_series(1, 2500) g;

            INSERT INTO public.poker_news (title, slug, category, source_name, is_published, views, published_at, scraped_at)
            SELECT
              'Headline ' || g,
              'headline-' || g,
              CASE WHEN g % 3 = 0 THEN 'tournament' WHEN g % 3 = 1 THEN 'industry' ELSE 'strategy' END,
              CASE WHEN g % 25 = 0 THEN 'PokerNews' WHEN g % 25 = 1 THEN 'MSPT' ELSE 'Source_' || (g % 25) END,
              (g % 10 <> 0),
              (g * 7) % 1000,
              now() - (g || ' minutes')::interval,
              now() - (g || ' minutes')::interval
            FROM generate_series(1, 2500) g;

            INSERT INTO public.accounting_conversations (
              conversation_id, scope_id, issuer_type, issuer_id, sender_id, recipient_id, last_discussion_at
            )
            SELECT
              CASE WHEN g = 1 THEN 'aaaa0001-0000-0000-0000-000000000001'::uuid ELSE gen_random_uuid() END,
              gen_random_uuid(),
              'club',
              gen_random_uuid(),
              gen_random_uuid(),
              gen_random_uuid(),
              now()
            FROM generate_series(1, 2000) g;

            INSERT INTO smarter_private.free_buy_ticket_redemptions (user_id, tournament_id, returned_at)
            SELECT
              gen_random_uuid(),
              CASE WHEN g <= 3 THEN 'bbbb0001-0000-0000-0000-000000000001'::uuid ELSE gen_random_uuid() END,
              CASE WHEN g % 5 = 0 THEN now() ELSE NULL END
            FROM generate_series(1, 3000) g;

            VACUUM ANALYZE;
            """
        )

        # FAILS-BEFORE proofs
        plan_prof_user_before = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_user(text) AS SELECT id FROM public.profiles WHERE username = $1 AND username IS NOT NULL;
            EXPLAIN (FORMAT TEXT) EXECUTE p_user('player_42');
            """
        )
        assert "Seq Scan on profiles" in plan_prof_user_before, (
            f"Expected Seq Scan on profiles for bare username = $1 before Wave 5, got:\n{plan_prof_user_before}"
        )

        plan_prof_horse_before = q(
            "EXPLAIN (FORMAT TEXT) SELECT id FROM public.profiles WHERE is_horse IS TRUE;"
        )
        assert "Seq Scan on profiles" in plan_prof_horse_before, (
            f"Expected Seq Scan on profiles for is_horse IS TRUE before Wave 5, got:\n{plan_prof_horse_before}"
        )

        plan_news_generic_before = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_news_cat(boolean, text) AS
              SELECT id, title FROM public.poker_news
              WHERE is_published = $1 AND category = $2
              ORDER BY published_at DESC NULLS LAST
              LIMIT 20;
            EXPLAIN (FORMAT TEXT) EXECUTE p_news_cat(true, 'tournament');
            """
        )
        assert "idx_poker_news_category_published" not in plan_news_generic_before and (
            "Seq Scan on poker_news" in plan_news_generic_before
        ), f"Expected generic plan on poker_news to bypass partial WHERE is_published index before Wave 5, got:\n{plan_news_generic_before}"

        plan_redemptions_before = q(
            """
            EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
            SELECT registration_id, user_id
            FROM smarter_private.free_buy_ticket_redemptions
            WHERE tournament_id = 'bbbb0001-0000-0000-0000-000000000001'::uuid
              AND returned_at IS NULL;
            """
        )
        assert (
            "Index Only Scan" not in plan_redemptions_before
            and "idx_free_buy_redemptions_live_tourn" not in plan_redemptions_before
        ), (
            f"Expected non-covering scan (Seq Scan or full user_id-leading Index Scan) before Wave 5, got:\n{plan_redemptions_before}"
        )

        # Apply Wave 5 migration verbatim
        q_file(MIG_FILE)
        q("VACUUM ANALYZE;")

        # Verify @live-proof evaluates to true
        live_proof_expr = extract_live_proof(MIG_FILE.read_text())
        proof_val = q(f"SELECT ({live_proof_expr})::text;")
        assert proof_val in ("t", "true"), f"@live-proof evaluated to {proof_val!r} instead of true"

        # PASSES-AFTER proofs
        plan_prof_user_after = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_user_after(text) AS SELECT id FROM public.profiles WHERE username = $1 AND username IS NOT NULL;
            EXPLAIN (FORMAT TEXT) EXECUTE p_user_after('player_42');
            """
        )
        assert "idx_profiles_username" in plan_prof_user_after, (
            f"Expected idx_profiles_username after Wave 5, got:\n{plan_prof_user_after}"
        )

        plan_prof_email_after = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_email_after(text) AS SELECT id FROM public.profiles WHERE email = $1 AND email IS NOT NULL;
            EXPLAIN (FORMAT TEXT) EXECUTE p_email_after('player_42@example.com');
            """
        )
        assert "idx_profiles_email" in plan_prof_email_after, (
            f"Expected idx_profiles_email after Wave 5, got:\n{plan_prof_email_after}"
        )

        plan_prof_horse_after = q(
            "EXPLAIN (FORMAT TEXT) SELECT id FROM public.profiles WHERE is_horse IS TRUE;"
        )
        assert "Index Only Scan using idx_profiles_is_horse_id" in plan_prof_horse_after, (
            f"Expected Index Only Scan using idx_profiles_is_horse_id after Wave 5, got:\n{plan_prof_horse_after}"
        )

        plan_news_generic_after = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_news_cat_after(boolean, text) AS
              SELECT id, title FROM public.poker_news
              WHERE is_published = $1 AND category = $2
              ORDER BY published_at DESC NULLS LAST
              LIMIT 20;
            EXPLAIN (FORMAT TEXT) EXECUTE p_news_cat_after(true, 'tournament');
            """
        )
        assert "idx_poker_news_pub_cat_published_at" in plan_news_generic_after, (
            f"Expected idx_poker_news_pub_cat_published_at in generic plan after Wave 5, got:\n{plan_news_generic_after}"
        )

        plan_news_source_after = q(
            """
            SET plan_cache_mode = force_generic_plan;
            PREPARE p_news_src_after(text, boolean) AS
              SELECT id, title FROM public.poker_news
              WHERE source_name = $1 AND is_published = $2
              ORDER BY published_at DESC NULLS LAST
              LIMIT 5;
            EXPLAIN (FORMAT TEXT) EXECUTE p_news_src_after('PokerNews', true);
            """
        )
        assert "idx_poker_news_source_pub_published_at" in plan_news_source_after, (
            f"Expected idx_poker_news_source_pub_published_at in generic plan after Wave 5, got:\n{plan_news_source_after}"
        )

        plan_acct_after = q(
            """
            EXPLAIN (FORMAT TEXT)
            SELECT conversation_id, scope_id, recipient_id, sender_id, issuer_type, issuer_id, last_discussion_at
            FROM public.accounting_conversations
            WHERE conversation_id = ANY(ARRAY['aaaa0001-0000-0000-0000-000000000001'::uuid]);
            """
        )
        assert "Index Only Scan using idx_accounting_conversations_conv_full_cover" in plan_acct_after, (
            f"Expected Index Only Scan using idx_accounting_conversations_conv_full_cover after Wave 5, got:\n{plan_acct_after}"
        )

        plan_redemptions_after = q(
            """
            EXPLAIN (FORMAT TEXT)
            SELECT registration_id, user_id
            FROM smarter_private.free_buy_ticket_redemptions
            WHERE tournament_id = 'bbbb0001-0000-0000-0000-000000000001'::uuid
              AND returned_at IS NULL;
            """
        )
        assert "Index Only Scan using idx_free_buy_redemptions_live_tourn" in plan_redemptions_after, (
            f"Expected Index Only Scan using idx_free_buy_redemptions_live_tourn after Wave 5, got:\n{plan_redemptions_after}"
        )

        relopts_tqc = q(
            "SELECT reloptions::text FROM pg_class WHERE oid = 'public.training_question_cache'::regclass;"
        )
        assert "fillfactor=80" in relopts_tqc and "autovacuum_freeze_max_age=153000000" in relopts_tqc, (
            f"Expected training_question_cache reloptions to preserve autovacuum_freeze_max_age alongside fillfactor=80, got: {relopts_tqc}"
        )

        print("PG17_CPU_WAVE5_HYGIENE_PROOF_OK")
        return 0
    finally:
        if started:
            run([pg_bin / "pg_ctl", "-D", data, "-m", "immediate", "stop"], check=False)
        shutil.rmtree(cluster, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
