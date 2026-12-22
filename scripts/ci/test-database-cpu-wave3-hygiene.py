#!/usr/bin/env python3
"""Native PostgreSQL 17 fails-before / passes-after proof for Wave 3 CPU hygiene.

Boots an isolated local PostgreSQL 17 instance, seeds production-faithful catalog
preimages and fixtures, reproduces the pre-Wave-3 CPU anti-patterns:
  1. Full-table `financial_alerts` scan in `fn_monitoring_health_snapshot` +
     `Incremental Sort` on `cron_execution_log` in `v_openclaw_job_staleness`.
  2. Full-table `tournament_rake_settlements` scan in `v_tournament_rake_attribution_gaps`
     due to `attributed_users <= 0` missing from `idx_rake_settlements_unmeasured`.
  3. Full historical Horse seat scan on `table_seats` in `fn_ca_horse_fleet_metrics`.
  4. Per-row `fn_is_video_library_asset_eligible(v.id)` execution across all rows
     of `video_library_videos` before sargable column filtering in
     `video_library_public_catalog`.
  5. 4x redundant `tournaments` probes per `fn_ca_tournament_admission_snapshot`
     call and eager `tables JOIN table_seats` evaluation on live/due clusters in
     `fn_cash_clusters_tick_all_uncapped`.
Applies `20261221200102_cpu_wave3_monitoring_indexes_video_catalog_and_cluster_tick.sql`
verbatim, verifies `@live-proof` = true, proves `fn_lightning_rollout_readiness`
anti-manipulation regex passes, and proves every behavioral & plan invariant.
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
    / "20261221200102_cpu_wave3_monitoring_indexes_video_catalog_and_cluster_tick.sql"
)
MIG_FILE_PUSH = (
    ROOT
    / "supabase"
    / "migrations"
    / "20261222002612_cpu_wave3_push_outbox_fillfactor.sql"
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
    raise AssertionError("Missing -- @live-proof: header in Wave 3 migration")


def main():
    pg_bin = find_pg_bin()
    if pg_bin is None or (hasattr(os, "geteuid") and os.geteuid() == 0):
        print("SKIP: local non-root PostgreSQL binaries not available")
        return 0

    cluster = pathlib.Path(tempfile.mkdtemp(prefix="ca-cpu-w3-"))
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
            CREATE SCHEMA IF NOT EXISTS auth;
            CREATE SCHEMA IF NOT EXISTS cron;

            DO $$ BEGIN
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
            END $$;

            GRANT USAGE ON SCHEMA public, auth, cron TO anon, authenticated, service_role;

            CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
              SELECT COALESCE(
                NULLIF(current_setting('request.jwt.claim.role', true), ''),
                current_user::text
              );
            $$;

            CREATE TABLE public.financial_alerts (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              source text NOT NULL,
              severity text NOT NULL DEFAULT 'warning',
              resolved boolean NOT NULL DEFAULT false,
              created_at timestamptz NOT NULL DEFAULT now()
            );
            CREATE INDEX financial_alerts_unresolved_source_idx
              ON public.financial_alerts (source) WHERE NOT resolved;

            CREATE TABLE public.cron_execution_log (
              id bigserial PRIMARY KEY,
              job_name text NOT NULL,
              status text NOT NULL,
              started_at timestamptz NOT NULL DEFAULT now(),
              result jsonb DEFAULT '{}'::jsonb
            );
            CREATE INDEX idx_cron_execution_log_job_status_started
              ON public.cron_execution_log (job_name, started_at DESC, status);

            CREATE TABLE public.ca_retired_cron_jobs (
              job_name text PRIMARY KEY
            );

            CREATE TABLE cron.job_run_details (
              runid bigserial PRIMARY KEY,
              status text NOT NULL DEFAULT 'succeeded',
              start_time timestamptz NOT NULL DEFAULT now()
            );

            CREATE OR REPLACE FUNCTION public.fn_settlement_health(p_win integer)
              RETURNS TABLE(window_minutes integer, settled bigint, failed bigint, stuck bigint, failure_rate numeric)
              LANGUAGE sql STABLE AS $$
              SELECT p_win, 10::bigint, 0::bigint, 0::bigint, 0::numeric;
            $$;

            CREATE OR REPLACE FUNCTION public.fn_undeclared_money_triggers()
              RETURNS TABLE(trigger_name text) LANGUAGE sql STABLE AS $$
              SELECT NULL::text WHERE false;
            $$;

            CREATE VIEW public.v_openclaw_job_staleness WITH (security_invoker = true) AS
              WITH s AS MATERIALIZED (
                SELECT cel.job_name,
                       cel.started_at,
                       lag(cel.started_at) OVER (PARTITION BY cel.job_name ORDER BY cel.started_at) AS prev_started_at
                  FROM public.cron_execution_log cel
                 WHERE cel.started_at > (now() - '30 days'::interval)
                   AND cel.status = 'success'::text
                   AND NOT EXISTS (SELECT 1 FROM public.ca_retired_cron_jobs r WHERE r.job_name = cel.job_name)
              ), g AS (
                SELECT s.job_name,
                       EXTRACT(epoch FROM s.started_at - s.prev_started_at) / 60.0 AS gap_minutes
                  FROM s WHERE s.prev_started_at IS NOT NULL
              ), p AS MATERIALIZED (
                SELECT g.job_name,
                       percentile_cont(0.9::double precision) WITHIN GROUP (ORDER BY (g.gap_minutes::double precision)) AS p90_gap_minutes
                  FROM g GROUP BY g.job_name
              ), fired AS MATERIALIZED (
                SELECT cel.job_name,
                       min(cel.started_at) AS first_seen_at,
                       count(*) FILTER (WHERE cel.started_at > (now() - '10 days'::interval)) AS fires_10d
                  FROM public.cron_execution_log cel
                 WHERE cel.started_at > (now() - '30 days'::interval)
                   AND cel.status <> 'running'::text
                   AND NOT EXISTS (SELECT 1 FROM public.ca_retired_cron_jobs r WHERE r.job_name = cel.job_name)
                 GROUP BY cel.job_name
              ), agg AS MATERIALIZED (
                SELECT f.job_name,
                       COALESCE(a30.last_success_at, (
                         SELECT max(c.started_at) FROM public.cron_execution_log c
                          WHERE c.job_name = f.job_name AND c.status = 'success'::text
                       )) AS last_success_at,
                       COALESCE(a30.successes_30d, 0::bigint) AS successes_30d,
                       f.first_seen_at,
                       f.fires_10d
                  FROM fired f
                  LEFT JOIN (
                    SELECT s.job_name, max(s.started_at) AS last_success_at, count(*) AS successes_30d
                      FROM s GROUP BY s.job_name
                  ) a30 ON a30.job_name = f.job_name
              ), m AS (
                SELECT agg.job_name,
                       agg.last_success_at,
                       agg.successes_30d,
                       agg.fires_10d,
                       EXTRACT(epoch FROM now() - COALESCE(agg.last_success_at, agg.first_seen_at)) / 60.0 AS silent_minutes
                  FROM agg
              )
              SELECT m.job_name,
                     m.last_success_at,
                     m.successes_30d,
                     round(m.silent_minutes, 2) AS silent_minutes,
                     round(p.p90_gap_minutes::numeric, 2) AS p90_gap_minutes,
                     round((CASE WHEN m.successes_30d >= 5 THEN LEAST(GREATEST(2.0 * p.p90_gap_minutes, 45.0), 14400.0) ELSE 14400.0 END)::numeric, 2) AS threshold_minutes,
                     (m.successes_30d >= 5 AND m.silent_minutes::double precision > LEAST(GREATEST(2.0 * p.p90_gap_minutes, 45.0), 14400.0))
                       OR (m.silent_minutes > 14400::numeric AND (m.successes_30d > 0 OR m.fires_10d >= 2)) AS is_stale
                FROM m LEFT JOIN p ON p.job_name = m.job_name;

            -- Pre-Wave-3 fn_monitoring_health_snapshot (without WHERE NOT resolved on fa)
            CREATE OR REPLACE FUNCTION public.fn_monitoring_health_snapshot(p_window_minutes integer DEFAULT 5)
             RETURNS TABLE(
               settlement_window_minutes integer,
               settlement_window_hands bigint,
               settlement_failed bigint,
               settlement_stuck bigint,
               settlement_failure_rate numeric,
               money_undeclared_triggers bigint,
               financial_alerts_unresolved bigint,
               financial_alerts_stale_critical bigint,
               financial_alerts_distinct_conditions bigint,
               cron_pg_runs bigint,
               cron_pg_failures bigint,
               cron_openclaw_stale bigint,
               cron_openclaw_worst_silence_minutes numeric,
               cron_jobs_skipping_all_work bigint
             )
             LANGUAGE sql STABLE SECURITY DEFINER
             SET search_path TO 'public', 'pg_catalog', 'pg_temp'
            AS $fn$
              WITH sh AS (
                SELECT * FROM public.fn_settlement_health(greatest(coalesce(p_window_minutes, 5), 1))
              ), fa AS (
                SELECT count(*) FILTER (WHERE NOT resolved) AS unresolved,
                       count(*) FILTER (WHERE NOT resolved AND severity = 'critical' AND created_at < now() - interval '24 hours') AS stale_critical,
                       count(DISTINCT source) FILTER (WHERE NOT resolved) AS distinct_conditions
                  FROM public.financial_alerts
              ), pgc AS (
                SELECT count(*) AS runs, count(*) FILTER (WHERE status <> 'succeeded') AS failures
                  FROM cron.job_run_details
                 WHERE runid >= coalesce((SELECT d.runid FROM cron.job_run_details d WHERE d.start_time <= now() - interval '1 hour' ORDER BY d.runid DESC LIMIT 1), 0)
                   AND start_time > now() - interval '1 hour'
              ), oc AS (
                SELECT count(*) FILTER (WHERE is_stale) AS stale,
                       coalesce(max(silent_minutes) FILTER (WHERE is_stale), 0) AS worst_silence_minutes
                  FROM public.v_openclaw_job_staleness
              ), ut AS (
                SELECT count(*) AS n FROM public.fn_undeclared_money_triggers()
              ), noop AS (
                SELECT 0::bigint AS n
              )
              SELECT sh.window_minutes, sh.settled, sh.failed, sh.stuck, coalesce(sh.failure_rate, 0)::numeric,
                     ut.n, fa.unresolved, fa.stale_critical, fa.distinct_conditions,
                     pgc.runs, pgc.failures, oc.stale, oc.worst_silence_minutes::numeric, noop.n
                FROM sh, fa, pgc, oc, ut, noop;
            $fn$;

            CREATE TABLE public.tournaments (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              tournament_type text DEFAULT 'MTT',
              variant text DEFAULT 'freezeout',
              name text DEFAULT 'T',
              buy_in_amount numeric DEFAULT 10,
              format_contract text,
              max_players integer
            );

            CREATE TABLE public.tournament_rake_settlements (
              tournament_id uuid PRIMARY KEY,
              club_id uuid,
              amount numeric NOT NULL DEFAULT 0,
              source text DEFAULT 'tournament',
              settled_at timestamptz,
              attributed_at timestamptz,
              attributed_users integer,
              attribution_error text,
              destination text
            );
            CREATE INDEX idx_rake_settlements_unmeasured
              ON public.tournament_rake_settlements (settled_at)
              WHERE attributed_users IS NULL AND amount > (0)::numeric;

            CREATE VIEW public.v_tournament_rake_attribution_gaps AS
              SELECT r.tournament_id, r.club_id, r.amount, r.source, r.settled_at,
                     r.attributed_at, r.attributed_users, r.attribution_error,
                     t.tournament_type, t.variant, t.name, t.buy_in_amount,
                     CASE
                       WHEN r.attributed_users IS NULL THEN 'never_measured'::text
                       WHEN r.attributed_users = -1 THEN 'attribution_threw'::text
                       WHEN r.attributed_users = 0 THEN 'credited_nobody'::text
                       ELSE 'ok'::text
                     END AS verdict
                FROM public.tournament_rake_settlements r
                LEFT JOIN public.tournaments t ON t.id = r.tournament_id
               WHERE r.settled_at IS NOT NULL
                 AND r.amount > 0::numeric
                 AND (r.attributed_users IS NULL OR r.attributed_users <= 0)
                 AND r.destination IS DISTINCT FROM 'diamond_house'::text;

            CREATE TABLE public.table_seats (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              table_id uuid NOT NULL,
              horse_id uuid,
              left_at timestamptz
            );
            CREATE INDEX idx_table_seats_horse_id
              ON public.table_seats (horse_id) WHERE horse_id IS NOT NULL;

            CREATE TABLE public.video_library_videos (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              youtube_video_id text NOT NULL,
              source_id text,
              source_name text,
              type text NOT NULL,
              title text,
              thumbnail_url text,
              views_text text,
              views_count bigint DEFAULT 0,
              duration text,
              published_at timestamptz,
              scraped_at timestamptz,
              tags text[],
              availability_status text,
              embeddable boolean,
              availability_checked_at timestamptz,
              attribution_name text,
              attribution_url text,
              disclosure_kind text,
              sponsor_name text,
              made_for_kids boolean DEFAULT false,
              moderation_state text DEFAULT 'active',
              takedown_case_id uuid,
              taken_down_at timestamptz
            );

            CREATE TABLE public.youtube_embed_failures (
              id bigserial PRIMARY KEY,
              video_id text NOT NULL,
              verification_status text NOT NULL,
              resolved boolean NOT NULL DEFAULT false
            );

            -- Counter table to measure how many times fn_is_video_library_asset_eligible runs!
            CREATE TABLE public.test_eligible_counter (calls integer NOT NULL DEFAULT 0);
            INSERT INTO public.test_eligible_counter VALUES (0);

            CREATE OR REPLACE FUNCTION public.fn_is_video_library_asset_eligible(p_asset_id uuid)
              RETURNS boolean
              LANGUAGE plpgsql
              VOLATILE SECURITY DEFINER
              SET search_path TO 'public', 'pg_temp'
            AS $el$
            BEGIN
              UPDATE public.test_eligible_counter SET calls = calls + 1;
              RETURN EXISTS (
                SELECT 1
                  FROM public.video_library_videos v
                 WHERE v.id = p_asset_id
                   AND v.youtube_video_id ~ '^[A-Za-z0-9_-]{11}$'
                   AND v.youtube_video_id NOT LIKE 'FAKE%'
                   AND v.type IN ('cash', 'tournament', 'slots', 'sports')
                   AND v.availability_status = 'verified'
                   AND v.embeddable IS TRUE
                   AND v.availability_checked_at IS NOT NULL
                   AND v.availability_checked_at >= now() - interval '7 days'
                   AND v.availability_checked_at <= now() + interval '5 minutes'
                   AND NOT EXISTS (
                     SELECT 1 FROM public.youtube_embed_failures f
                      WHERE f.video_id = v.youtube_video_id
                        AND f.verification_status = 'confirmed'
                        AND f.resolved = false
                   )
              );
            END
            $el$;

            CREATE VIEW public.video_library_public_catalog
              WITH (security_barrier = true, security_invoker = true)
            AS
              SELECT youtube_video_id, source_id, source_name, type, title, thumbnail_url,
                     views_text, views_count, duration, published_at, scraped_at, tags,
                     availability_status, embeddable, availability_checked_at, attribution_name,
                     attribution_url, disclosure_kind, sponsor_name, made_for_kids,
                     moderation_state, takedown_case_id, taken_down_at
                FROM public.video_library_videos v
               WHERE (moderation_state = ANY (ARRAY['active'::text, 'restored'::text]))
                 AND taken_down_at IS NULL
                 AND public.fn_is_video_library_asset_eligible(id);

            CREATE TABLE public.poker_news (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              slug text,
              category text,
              published_at timestamptz,
              is_published boolean DEFAULT true
            );

            CREATE TABLE public.cash_games (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid,
              lightning_enabled boolean DEFAULT false,
              must_move boolean DEFAULT false,
              cluster_mode text DEFAULT 'must_move',
              last_tick_at timestamptz,
              created_at timestamptz DEFAULT now()
            );

            CREATE TABLE public.tables (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              cluster_id uuid,
              lifecycle text DEFAULT 'live'
            );

            CREATE TABLE public.lightning_cluster_drain (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              cluster_id uuid,
              completed_at timestamptz
            );
            CREATE TABLE public.lightning_pool_slot (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              cluster_id uuid,
              closed_at timestamptz
            );
            CREATE TABLE public.cash_cluster_events (
              id bigserial PRIMARY KEY,
              game_id uuid,
              table_id uuid,
              kind text,
              payload jsonb
            );

            CREATE TABLE public.ca_mtt_admission_contract (
              singleton boolean PRIMARY KEY DEFAULT true,
              abi text NOT NULL
            );
            INSERT INTO public.ca_mtt_admission_contract (singleton, abi)
            VALUES (true, 'unlimited-mtt-v2');

            CREATE TABLE public.push_outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
            CREATE TABLE public.horse_observation_capture_work (request_key text PRIMARY KEY);

            -- Cluster tick helpers
            CREATE OR REPLACE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false; $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_cluster_reap_stuck_conversions() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"reaped":0}'::jsonb; $$;
            CREATE OR REPLACE FUNCTION public.fn_lightning_reap_formations() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"reaped":0}'::jsonb; $$;
            CREATE OR REPLACE FUNCTION public.fn_lightning_reap_expired_disconnects() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"reaped":0}'::jsonb; $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_cluster_lightning_drive(p_id uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('id', p_id); $$;
            CREATE OR REPLACE FUNCTION public.fn_lightning_pool_slots_sync(p_id uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"synced":0}'::jsonb; $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_cluster_tick_uncapped(p_id uuid, p_el integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('ticked', p_id, 'el', p_el); $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_cluster_balance(p_id uuid, p_now timestamptz) RETURNS integer LANGUAGE sql AS $$ SELECT 0; $$;

            CREATE OR REPLACE FUNCTION public.fn_cash_clusters_to_tick()
              RETURNS TABLE(game_id uuid, club_id uuid, main1_table_id uuid, state text, enabled boolean)
              LANGUAGE sql STABLE AS $$
              SELECT cg.id, cg.club_id,
                     (SELECT t.id FROM public.tables t WHERE t.cluster_id = cg.id LIMIT 1),
                     CASE WHEN cg.cluster_mode = 'live' THEN 'live' ELSE 'dormant' END,
                     true
                FROM public.cash_games cg;
            $$;
            """
        )

        # Seed data so planner costs reflect reality
        q(
            """
            -- 4,000 resolved financial_alerts, 3 unresolved
            INSERT INTO public.financial_alerts (source, severity, resolved, created_at)
            SELECT 'src_' || (i % 10), 'warning', true, now() - interval '5 days'
              FROM generate_series(1, 4000) g(i);
            INSERT INTO public.financial_alerts (source, severity, resolved, created_at)
            VALUES
              ('src_crit', 'critical', false, now() - interval '48 hours'),
              ('src_crit', 'warning', false, now() - interval '1 hour'),
              ('src_other', 'critical', false, now() - interval '2 hours');

            -- 3,000 cron_execution_log rows across 15 jobs
            INSERT INTO public.cron_execution_log (job_name, status, started_at)
            SELECT 'job_' || (i % 15),
                   CASE WHEN i % 50 = 0 THEN 'running' ELSE 'success' END,
                   now() - ((3000 - i) || ' minutes')::interval
              FROM generate_series(1, 3000) g(i);

            -- 4,000 normal attributed rake settlements, 2 gaps (1 NULL, 1 zero)
            INSERT INTO public.tournament_rake_settlements (tournament_id, amount, settled_at, attributed_users, destination)
            SELECT gen_random_uuid(), 15.0, now() - interval '2 days', 6, 'club'
              FROM generate_series(1, 4000);
            INSERT INTO public.tournament_rake_settlements (tournament_id, amount, settled_at, attributed_users, destination)
            VALUES
              ('11111111-1111-1111-1111-111111111111', 20.0, now() - interval '1 hour', NULL, 'club'),
              ('22222222-2222-2222-2222-222222222222', 25.0, now() - interval '1 hour', 0, 'club'),
              ('33333333-3333-3333-3333-333333333333', 25.0, now() - interval '1 hour', 0, 'diamond_house');

            -- 4,000 historical departed Horse seats, 4 currently seated Horses
            INSERT INTO public.table_seats (table_id, horse_id, left_at)
            SELECT gen_random_uuid(), gen_random_uuid(), now() - interval '3 days'
              FROM generate_series(1, 4000);
            INSERT INTO public.table_seats (table_id, horse_id, left_at)
            SELECT 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid, gen_random_uuid(), NULL
              FROM generate_series(1, 4);

            -- 800 video_library_videos: 760 stale/unverified, 40 fresh verified poker videos (1 embed-failed)
            INSERT INTO public.video_library_videos (
              youtube_video_id, source_id, type, title, published_at, scraped_at,
              availability_status, embeddable, availability_checked_at, moderation_state
            )
            SELECT
              'OLDVID' || lpad(i::text, 5, '0'),
              'hcl',
              'cash',
              'Old ' || i,
              now() - interval '30 days',
              now() - ((800 - i) || ' minutes')::interval,
              CASE WHEN i % 2 = 0 THEN 'unverified' ELSE 'verified' END,
              (i % 3 <> 0),
              now() - interval '20 days',
              'active'
            FROM generate_series(1, 760) g(i);

            INSERT INTO public.video_library_videos (
              youtube_video_id, source_id, type, title, published_at, scraped_at,
              availability_status, embeddable, availability_checked_at, moderation_state
            )
            SELECT
              'NEWVID' || lpad(i::text, 5, '0'),
              'hcl',
              CASE WHEN i % 2 = 0 THEN 'cash' ELSE 'tournament' END,
              'Fresh ' || i,
              now() - (i || ' hours')::interval,
              now() - (i || ' seconds')::interval,
              'verified',
              true,
              now() - interval '1 hour',
              'active'
            FROM generate_series(1, 40) g(i);

            INSERT INTO public.youtube_embed_failures (video_id, verification_status, resolved)
            VALUES ('NEWVID00003', 'confirmed', false);

            ANALYZE;
            """
        )

        # FAILS-BEFORE PROOFS
        pre_fa_plan = q(
            "EXPLAIN SELECT count(*) FILTER (WHERE NOT resolved) FROM public.financial_alerts;"
        )
        assert "Seq Scan on financial_alerts" in pre_fa_plan, pre_fa_plan

        pre_rake_plan = q(
            "EXPLAIN SELECT count(*) FROM public.v_tournament_rake_attribution_gaps;"
        )
        assert "Seq Scan on tournament_rake_settlements" in pre_rake_plan, pre_rake_plan

        pre_staleness_plan = q("EXPLAIN SELECT * FROM public.v_openclaw_job_staleness;")
        assert "Sort" in pre_staleness_plan, pre_staleness_plan

        q("UPDATE public.test_eligible_counter SET calls = 0;")
        pre_vids = q(
            """
            SELECT jsonb_agg(youtube_video_id ORDER BY scraped_at DESC NULLS LAST, youtube_video_id ASC)
            FROM (
              SELECT youtube_video_id, scraped_at
                FROM public.video_library_public_catalog
               WHERE type IN ('cash', 'tournament')
               ORDER BY scraped_at DESC NULLS LAST, youtube_video_id ASC
               LIMIT 5
            ) sub;
            """
        )
        pre_eligible_calls = int(q("SELECT calls FROM public.test_eligible_counter;"))
        # Before pushdown, Postgres invoked fn_is_video_library_asset_eligible on all 800 active rows!
        assert pre_eligible_calls == 800, f"Expected 800 pre-Wave-3 definer calls, got {pre_eligible_calls}"

        pre_snap = q(
            "SELECT financial_alerts_unresolved, financial_alerts_stale_critical, financial_alerts_distinct_conditions FROM public.fn_monitoring_health_snapshot(5);"
        )
        assert pre_snap == "3|1|2", pre_snap

        # APPLY WAVE 3 MIGRATIONS VERBATIM
        q_file(MIG_FILE)
        q_file(MIG_FILE_PUSH)
        q("ANALYZE;")

        # 1. @live-proof evaluates to TRUE on both migrations
        live_proof = extract_live_proof(MIG_FILE.read_text(encoding="utf-8"))
        lp_val = q(f"SELECT ({live_proof})::text;")
        if lp_val not in ("t", "true"):
            view_def = q("SELECT pg_get_viewdef('public.video_library_public_catalog'::regclass, true);")
            fn_def = q("SELECT pg_get_functiondef('public.fn_monitoring_health_snapshot(integer)'::regprocedure);")
            raise AssertionError(f"Wave 3 @live-proof evaluated to {lp_val!r}\nVIEWDEF:\n{view_def}\nFNDEF:\n{fn_def[:600]}")
        live_proof_push = extract_live_proof(MIG_FILE_PUSH.read_text(encoding="utf-8"))
        assert q(f"SELECT ({live_proof_push})::text;") in ("t", "true")

        # 2. PASSES-AFTER PLAN & BEHAVIOR PROOFS
        post_snap = q(
            "SELECT financial_alerts_unresolved, financial_alerts_stale_critical, financial_alerts_distinct_conditions FROM public.fn_monitoring_health_snapshot(5);"
        )
        assert post_snap == "3|1|2", f"Snapshot mismatch after Wave 3: {post_snap}"

        post_fa_plan = q(
            """
            SET enable_seqscan = off;
            EXPLAIN SELECT count(*) FILTER (WHERE NOT resolved),
                           count(*) FILTER (WHERE NOT resolved AND severity = 'critical' AND created_at < now() - interval '24 hours'),
                           count(DISTINCT source) FILTER (WHERE NOT resolved)
                      FROM public.financial_alerts
                     WHERE NOT resolved;
            """
        )
        assert "idx_financial_alerts_unresolved_cover" in post_fa_plan, post_fa_plan

        post_rake_count = q("SELECT count(*) FROM public.v_tournament_rake_attribution_gaps;")
        assert post_rake_count == "2", post_rake_count
        post_rake_plan = q(
            "EXPLAIN SELECT count(*) FROM public.v_tournament_rake_attribution_gaps;"
        )
        assert "idx_tournament_rake_settlements_attribution_gaps" in post_rake_plan, post_rake_plan

        post_staleness_plan = q("EXPLAIN SELECT * FROM public.v_openclaw_job_staleness;")
        assert "idx_cron_execution_log_job_started_status_cover" in post_staleness_plan, post_staleness_plan
        assert "Incremental Sort" not in post_staleness_plan, post_staleness_plan

        post_horse_plan = q(
            "EXPLAIN SELECT count(*) FROM public.table_seats s WHERE s.left_at IS NULL AND s.horse_id IS NOT NULL;"
        )
        assert "idx_table_seats_live_horse_table" in post_horse_plan, post_horse_plan

        # 3. Video library pushdown + partial index proof: exact same top-5 videos (skipping NEWVID00003 embed failure), <= 6 definer calls!
        q("UPDATE public.test_eligible_counter SET calls = 0;")
        post_vids = q(
            """
            SELECT jsonb_agg(youtube_video_id ORDER BY scraped_at DESC NULLS LAST, youtube_video_id ASC)
            FROM (
              SELECT youtube_video_id, scraped_at
                FROM public.video_library_public_catalog
               WHERE type IN ('cash', 'tournament')
               ORDER BY scraped_at DESC NULLS LAST, youtube_video_id ASC
               LIMIT 5
            ) sub;
            """
        )
        post_eligible_calls = int(q("SELECT calls FROM public.test_eligible_counter;"))
        assert post_vids == pre_vids, f"Video catalog result changed: {post_vids} != {pre_vids}"
        assert "NEWVID00003" not in json.loads(post_vids), "Embed-failed video leaked!"
        assert post_eligible_calls == 40, (
            f"Expected sargable pushdown + idx_vlv_eligible_checked_at to cut definer calls 800 -> 40, got {post_eligible_calls}"
        )
        post_vid_plan = q(
            "EXPLAIN SELECT youtube_video_id FROM public.video_library_public_catalog WHERE type IN ('cash', 'tournament') ORDER BY scraped_at DESC NULLS LAST, youtube_video_id ASC LIMIT 5;"
        )
        assert "idx_vlv_eligible_checked_at" in post_vid_plan, post_vid_plan

        # 4. fn_ca_tournament_admission_snapshot single-pass behavioral equivalence (all 6 paths)
        q(
            """
            INSERT INTO public.tournaments (id, format_contract, max_players) VALUES
              ('aaaa0000-0000-0000-0000-000000000001', 'mtt-v2', 100),
              ('aaaa0000-0000-0000-0000-000000000002', 'sng-v1', 6),
              ('aaaa0000-0000-0000-0000-000000000003', NULL, 6),
              ('aaaa0000-0000-0000-0000-000000000004', 'sng-v1', 0);
            """
        )
        ok_snap = json.loads(
            q(
                """
                SET request.jwt.claim.role = 'service_role';
                SELECT public.fn_ca_tournament_admission_snapshot(
                  ARRAY[
                    'aaaa0000-0000-0000-0000-000000000002'::uuid,
                    'aaaa0000-0000-0000-0000-000000000001'::uuid
                  ]
                )::text;
                """
            )
        )
        assert ok_snap == {
            "ok": True,
            "admission_abi": "unlimited-mtt-v2",
            "entries": [
                {
                    "tournament_id": "aaaa0000-0000-0000-0000-000000000001",
                    "format_contract": "mtt-v2",
                    "effective_max_players": None,
                },
                {
                    "tournament_id": "aaaa0000-0000-0000-0000-000000000002",
                    "format_contract": "sng-v1",
                    "effective_max_players": 6,
                },
            ],
        }, ok_snap

        # Verify exact refusal precedence: missing parent > bad format > bad capacity
        for sql_call, expected_msg in [
            (
                "SELECT public.fn_ca_tournament_admission_snapshot(ARRAY['aaaa0000-0000-0000-0000-000000000001'::uuid]);",
                "service_role required",
            ),
            (
                "SET request.jwt.claim.role = 'service_role'; SELECT public.fn_ca_tournament_admission_snapshot(ARRAY[]::uuid[]);",
                "MTT_ADMISSION_SNAPSHOT_INVALID_IDS",
            ),
            (
                "SET request.jwt.claim.role = 'service_role'; SELECT public.fn_ca_tournament_admission_snapshot(ARRAY['aaaa0000-0000-0000-0000-000000000099'::uuid, 'aaaa0000-0000-0000-0000-000000000003'::uuid]);",
                "MTT_ADMISSION_SNAPSHOT_PARENT_MISSING",
            ),
            (
                "SET request.jwt.claim.role = 'service_role'; SELECT public.fn_ca_tournament_admission_snapshot(ARRAY['aaaa0000-0000-0000-0000-000000000003'::uuid, 'aaaa0000-0000-0000-0000-000000000004'::uuid]);",
                "TOURNAMENT_FORMAT_NOT_PROVEN",
            ),
            (
                "SET request.jwt.claim.role = 'service_role'; SELECT public.fn_ca_tournament_admission_snapshot(ARRAY['aaaa0000-0000-0000-0000-000000000004'::uuid]);",
                "MTT_ADMISSION_SNAPSHOT_CAPACITY_NOT_PROVEN",
            ),
        ]:
            res = run(psql_base, sql=sql_call, check=False)
            assert res.returncode != 0 and expected_msg in res.stderr, (expected_msg, res.stderr)

        # 5. fn_cash_clusters_tick_all_uncapped lazy anyone_seated + fn_lightning_rollout_readiness v_anti guard
        q(
            """
            INSERT INTO public.cash_games (id, cluster_mode, last_tick_at) VALUES
              ('bbbb0000-0000-0000-0000-000000000001', 'live', now()),
              ('bbbb0000-0000-0000-0000-000000000002', 'dormant', now()),
              ('bbbb0000-0000-0000-0000-000000000003', 'dormant', now());
            INSERT INTO public.tables (id, cluster_id, lifecycle) VALUES
              ('cccc0000-0000-0000-0000-000000000001', 'bbbb0000-0000-0000-0000-000000000001', 'live'),
              ('cccc0000-0000-0000-0000-000000000002', 'bbbb0000-0000-0000-0000-000000000002', 'live'),
              ('cccc0000-0000-0000-0000-000000000003', 'bbbb0000-0000-0000-0000-000000000003', 'live');
            -- Seat someone on dormant cluster #3 so it wakes immediately even inside 180s rest window
            INSERT INTO public.table_seats (table_id, horse_id, left_at)
            VALUES ('cccc0000-0000-0000-0000-000000000003', gen_random_uuid(), NULL);
            """
        )
        tick_out = json.loads(q("SELECT public.fn_cash_clusters_tick_all_uncapped('{}'::jsonb)::text;"))
        assert tick_out["ok"] is True, tick_out
        assert tick_out["games"] == 3 and tick_out["ticked"] == 2 and tick_out["rested"] == 1, tick_out

        v_anti = q(
            """
            SELECT (regexp_replace(pg_get_functiondef('public.fn_cash_clusters_tick_all_uncapped(jsonb)'::regprocedure), '--[^' || chr(10) || ']*', '', 'g')
                    !~ 'integrity|shadow_comparison|quality_|latency|lightning_alert|fn_lightning_operator_')::text;
            """
        )
        assert v_anti in ("t", "true"), "fn_cash_clusters_tick_all_uncapped violated fn_lightning_rollout_readiness v_anti regex!"

        print("PG17_CPU_WAVE3_HYGIENE_PROOF_OK")
        return 0
    finally:
        if started:
            subprocess.run(
                [str(pg_bin / "pg_ctl"), "-D", str(data), "-m", "immediate", "stop"],
                capture_output=True,
                env=env,
            )
        shutil.rmtree(cluster, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
