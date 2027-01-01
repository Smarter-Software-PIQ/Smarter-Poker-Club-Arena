#!/usr/bin/env python3
"""Isolated PostgreSQL 17 fail-before / pass-after rehearsal for migration 20261229191500."""
import os
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIG_PATH = ROOT / "supabase/migrations/20261229191500_todo12_non_engine_perf_cron_storage_and_provenance.sql"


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
    workdir = tempfile.mkdtemp(prefix="pg17-todo12-", dir=base_tmp)
    datadir = os.path.join(workdir, "data")
    sockdir = os.path.join(workdir, "sock")
    os.makedirs(sockdir, exist_ok=True)
    port = free_port()

    def run(cmd, **kw):
        return subprocess.run(cmd, check=True, text=True, capture_output=True, **kw)

    def psql(sql: str) -> str:
        res = run(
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
            ]
        )
        return res.stdout.strip()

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

        # Bootstrap minimal schemas, roles, pre-fix baseline functions, and tables
        setup_sql = """
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
        END $$;
        CREATE SCHEMA IF NOT EXISTS smarter_private;
        CREATE SCHEMA IF NOT EXISTS operational_source_intake;
        CREATE SCHEMA IF NOT EXISTS cron;

        CREATE TABLE cron.job (
          jobid bigserial PRIMARY KEY,
          jobname text UNIQUE,
          schedule text NOT NULL,
          command text NOT NULL,
          active boolean NOT NULL DEFAULT true
        );
        CREATE TABLE cron.job_run_details (
          runid bigserial PRIMARY KEY,
          start_time timestamptz NOT NULL DEFAULT now()
        );
        CREATE OR REPLACE FUNCTION cron.schedule(p_name text, p_sched text, p_cmd text) RETURNS bigint LANGUAGE plpgsql AS $$
        DECLARE v_id bigint;
        BEGIN
          INSERT INTO cron.job(jobname, schedule, command, active)
          VALUES (p_name, p_sched, p_cmd, true)
          ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command, active = true
          RETURNING jobid INTO v_id;
          RETURN v_id;
        END $$;
        CREATE OR REPLACE FUNCTION cron.unschedule(p_name text) RETURNS boolean LANGUAGE plpgsql AS $$
        BEGIN
          DELETE FROM cron.job WHERE jobname = p_name;
          RETURN FOUND;
        END $$;
        CREATE OR REPLACE FUNCTION cron.alter_job(job_id bigint, schedule text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
        BEGIN
          UPDATE cron.job SET schedule = COALESCE(alter_job.schedule, cron.job.schedule) WHERE jobid = job_id;
        END $$;

        INSERT INTO cron.job(jobname, schedule, command) VALUES
          ('ca-hetzner-network-watch-1m', '* * * * *', 'SELECT 1'),
          ('ca-bust-backlog-page-2m', '1-59/2 * * * *', 'SELECT 1'),
          ('reliability-controller-runbooks', '0-58/2 * * * *', 'SELECT 1'),
          ('ca-incident-escalation-tick', '* * * * *', 'SELECT 1'),
          ('ca-crash-settle-abandoned-minute', '* * * * *', 'SELECT 1'),
          ('weekly-prep-shard-0', '0-58/2 6-23 * * 1', 'SELECT 1');

        -- Tables for fn_low_chips_candidates, autovacuum, retention, triggers, lightning, alerts
        CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text, phone text, phone_verified boolean, is_horse boolean DEFAULT false);
        CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text);
        CREATE TABLE public.club_members (club_id uuid, user_id uuid, chip_balance numeric DEFAULT 0, PRIMARY KEY (club_id, user_id));
        CREATE TABLE public.table_seats (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, stack numeric DEFAULT 0, left_at timestamptz);
        CREATE TABLE public.chip_ledger (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, from_entity_id uuid, from_type text, to_type text, status text, created_at timestamptz DEFAULT now());
        CREATE TABLE public.ca_promo_play_through_grants (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, user_id uuid, cycle_started_at timestamptz DEFAULT now(), granted_at timestamptz DEFAULT now(), closed_at timestamptz);
        CREATE TABLE public.tournament_players (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, eliminated_at timestamptz);
        CREATE TABLE public.chip_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), from_user_id uuid, to_user_id uuid, amount numeric, transaction_type text, metadata jsonb DEFAULT '{}'::jsonb, is_reversed boolean DEFAULT false, clawed_back boolean DEFAULT false, created_at timestamptz DEFAULT now());
        CREATE TABLE public.notification_preferences (user_id uuid PRIMARY KEY, quiet_hours_tz text, marketing_enabled boolean DEFAULT true);
        CREATE TABLE public.email_preferences (user_id uuid PRIMARY KEY, unsubscribed_at timestamptz);
        CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, type text, created_at timestamptz DEFAULT now());
        CREATE TABLE smarter_private.promo_campaigns (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text, status text, match_percent numeric);
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_state(p_club_id uuid, p_user_id uuid)
          RETURNS TABLE(grant_id uuid, amount numeric, remaining numeric, fee_target numeric, cum_target numeric, cycle_started_at timestamptz, cycle_fees numeric, granted_at timestamptz, expires_at timestamptz, state text)
          LANGUAGE sql STABLE AS $$
          SELECT gen_random_uuid(), 100::numeric, 60::numeric, 200::numeric, 200::numeric, now() - interval '10 days', 50::numeric, now() - interval '10 days', now() + interval '5 days', 'locked'::text WHERE false;
        $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_block(p_club_id uuid, p_user_id uuid)
          RETURNS TABLE(promo_received numeric, fees_left numeric) LANGUAGE sql STABLE AS $$
          SELECT 0::numeric, 0::numeric WHERE false;
        $$;
        CREATE OR REPLACE FUNCTION public.fn_chip_notice_block(u uuid, c uuid, st text, sp uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULL::text; $$;
        CREATE OR REPLACE FUNCTION smarter_private.weekly_rakeback_email_destination(u uuid, c uuid, k text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'p@example.com'::text; $$;
        CREATE OR REPLACE FUNCTION public.fn_player_text_choice(u uuid, k text) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"opted_in": true}'::jsonb; $$;
        CREATE OR REPLACE FUNCTION public.fn_low_chips_host(u uuid, c uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"kind": "club"}'::jsonb; $$;
        CREATE OR REPLACE FUNCTION smarter_private.promo_campaign_verdict(c smarter_private.promo_campaigns, u uuid, cl uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"state": "deposit", "max_bonus": 50}'::jsonb; $$;

        CREATE TABLE public.cash_hand_provenance_receipts (id bigserial PRIMARY KEY);
        CREATE TABLE public.bus_event_log (id bigserial PRIMARY KEY, created_at timestamptz DEFAULT now());
        CREATE TABLE public.cash_cluster_matcher_pass (id bigserial PRIMARY KEY);
        CREATE TABLE public.ledger_reconcile_log (id bigserial PRIMARY KEY);
        CREATE TABLE public.ca_horse_fleet_heartbeat (id bigserial PRIMARY KEY, beat_at timestamptz DEFAULT now());

        CREATE TABLE smarter_private.snapshot_retention_scan (
          singleton boolean PRIMARY KEY DEFAULT true,
          through_at timestamptz NOT NULL DEFAULT '-infinity',
          after_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
          examined bigint NOT NULL DEFAULT 0,
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        INSERT INTO smarter_private.snapshot_retention_scan(singleton) VALUES (true);
        CREATE TABLE public.hand_state_snapshots (
          id uuid PRIMARY KEY,
          created_at timestamptz NOT NULL,
          table_id uuid NOT NULL,
          hand_number bigint NOT NULL
        );
        CREATE TABLE smarter_private.horse_adaptive_disposal_certificates (table_id uuid, hand_number bigint);
        CREATE TABLE smarter_private.f06_hand_permits (table_id uuid, hand_number bigint, state text);
        CREATE OR REPLACE FUNCTION smarter_private.horse_snapshot_disposable(p_id uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true; $$;

        CREATE TABLE public.operational_alert_events (
          id bigint PRIMARY KEY,
          source text NOT NULL,
          event_key text NOT NULL,
          alertname text NOT NULL,
          severity text NOT NULL DEFAULT 'critical',
          status text NOT NULL DEFAULT 'firing',
          investigation_status text NOT NULL DEFAULT 'new',
          investigation jsonb NOT NULL DEFAULT '{}'::jsonb,
          investigation_touched_at timestamptz,
          payload jsonb NOT NULL DEFAULT '{}'::jsonb,
          delivery_count integer NOT NULL DEFAULT 1,
          received_at timestamptz NOT NULL DEFAULT now(),
          last_received_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.operational_alert_conditions (first_event_id bigint, last_event_id bigint);
        CREATE TABLE operational_source_intake.deliveries (
          id bigserial PRIMARY KEY,
          inbox_event_id bigint REFERENCES public.operational_alert_events(id) ON DELETE NO ACTION,
          kind text,
          obs text
        );
        CREATE TABLE public.operational_notification_destinations (
          notification_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          inbox_event_id bigint REFERENCES public.operational_alert_events(id) ON DELETE NO ACTION
        );

        CREATE OR REPLACE FUNCTION operational_source_intake.preserve(p_kind text, p_row jsonb, p_obs text) RETURNS void LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO operational_source_intake.deliveries(kind, obs) VALUES (p_kind, p_obs);
        END $$;
        CREATE OR REPLACE FUNCTION operational_source_intake.record_strict(p_kind text, p_row jsonb, p_obs text) RETURNS void LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO operational_source_intake.deliveries(kind, obs) VALUES (p_kind, p_obs);
        END $$;

        CREATE TABLE public.ca_drift_incidents (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          status text NOT NULL DEFAULT 'open',
          discrepancy_amount numeric NOT NULL DEFAULT 10,
          occurrences integer NOT NULL DEFAULT 1,
          last_seen_at timestamptz NOT NULL DEFAULT now(),
          escalation_level integer NOT NULL DEFAULT 1,
          past_target boolean NOT NULL DEFAULT false,
          resolution text
        );
        CREATE TABLE public.financial_alerts (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          source text NOT NULL DEFAULT 'test',
          resolved boolean NOT NULL DEFAULT false,
          context jsonb NOT NULL DEFAULT '{}'::jsonb
        );

        -- Pre-fix baseline functions (fail-before witnesses)
        CREATE OR REPLACE FUNCTION public.fn_capture_operational_source_event()
          RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog' SET "TimeZone" TO 'UTC' AS $$
        DECLARE k text;
        BEGIN
          k := CASE TG_TABLE_NAME WHEN 'engine_alerts' THEN 'engine' WHEN 'financial_alerts' THEN 'financial' ELSE 'drift' END;
          IF TG_OP='UPDATE' AND to_jsonb(NEW)=to_jsonb(OLD) THEN RETURN NEW; END IF;
          PERFORM operational_source_intake.preserve(k, to_jsonb(NEW), CASE WHEN TG_OP='INSERT' THEN 'insert' ELSE 'update_new' END);
          RETURN NEW;
        END $$;
        CREATE TRIGGER trg_drift_capture AFTER INSERT OR UPDATE ON public.ca_drift_incidents FOR EACH ROW EXECUTE FUNCTION public.fn_capture_operational_source_event();
        CREATE TRIGGER trg_fin_capture AFTER INSERT OR UPDATE ON public.financial_alerts FOR EACH ROW EXECUTE FUNCTION public.fn_capture_operational_source_event();

        CREATE OR REPLACE FUNCTION public.fn_lightning_latency_wait_min_pool(p_cfg jsonb) RETURNS integer LANGUAGE sql IMMUTABLE AS $$
          SELECT GREATEST(coalesce((p_cfg ->> 'alert_latency_wait_min_pool')::integer,
                                   3 * GREATEST(coalesce((p_cfg ->> 'handedness')::integer, 6), 2)), 0);
        $$;
        CREATE TABLE public.lightning_pool_session (
          id uuid PRIMARY KEY,
          exited_at timestamptz
        );
        CREATE TABLE public.lightning_pool_slot (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          pool_session_id uuid,
          cluster_id uuid,
          player_id uuid,
          opened_at timestamptz,
          closed_at timestamptz
        );
        CREATE OR REPLACE FUNCTION public.fn_lightning_pool_held(p_cluster_id uuid, p_from timestamptz, p_to timestamptz) RETURNS integer LANGUAGE sql STABLE AS $$
          SELECT count(DISTINCT s.player_id)::integer
            FROM public.lightning_pool_slot s
           WHERE s.cluster_id = p_cluster_id
             AND s.opened_at <= p_from
             AND (s.closed_at IS NULL OR s.closed_at >= p_to);
        $$;

        CREATE OR REPLACE FUNCTION public.fn_sp_original_alert_proof(p_event_id bigint) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
        DECLARE o public.operational_alert_events%ROWTYPE;
        BEGIN
          SELECT * INTO o FROM public.operational_alert_events WHERE id = p_event_id;
          IF o.investigation_status = 'verified_fixed'
             AND COALESCE(o.last_received_at <= o.investigation_touched_at, false) THEN
            RETURN jsonb_build_object('verified', true, 'reference', o.investigation->>'fixing_pr');
          END IF;
          RETURN jsonb_build_object('verified', false);
        END $$;

        -- Seed 10 Dec 28 alert rows (3 already verified, 7 unverified before migration) + archival prune fixtures
        INSERT INTO public.operational_alert_events(id, source, event_key, alertname, status, investigation_status, investigation, investigation_touched_at, received_at, last_received_at) VALUES
          (464952, 'financial-alerts-backfill', 'k1', 'FeeReconciler.exhausted', 'resolved', 'new', '{}'::jsonb, NULL, '2026-12-28T06:06:21Z', '2026-12-28T06:06:21Z'),
          (464991, 'drift-incidents-backfill', 'k2', 'fn_ca_cron_failure_watch', 'resolved', 'verified_fixed', '{"fixing_pr":"PR #15067"}'::jsonb, '2026-12-29T15:00:00Z', '2026-12-28T08:00:00Z', '2026-12-28T08:00:00Z'),
          (464993, 'alertmanager', 'k3', 'PgCronGuardJobFailingRepeatedly', 'resolved', 'new', '{}'::jsonb, NULL, '2026-12-28T08:39:41Z', '2026-12-28T08:39:41Z'),
          (465009, 'financial-alerts-backfill', 'k4', 'fn_union_treasury_selftest', 'resolved', 'new', '{}'::jsonb, NULL, '2026-12-28T10:06:09Z', '2026-12-28T10:06:09Z'),
          (465029, 'weekly-payout', 'k5', 'MondayCloseCheckMismatch', 'resolved', 'new', '{}'::jsonb, NULL, '2026-12-28T10:37:00Z', '2026-12-28T10:37:00Z'),
          (465034, 'financial-alerts-backfill', 'k6', 'weekly_club_accounting', 'resolved', 'new', '{}'::jsonb, NULL, '2026-12-28T10:54:01Z', '2026-12-28T10:54:01Z'),
          (465035, 'financial-alerts-backfill', 'k7', 'weekly_club_accounting', 'resolved', 'new', '{}'::jsonb, NULL, '2026-12-28T10:55:01Z', '2026-12-28T10:55:01Z'),
          (465058, 'financial-alerts-backfill', 'k8', 'union_accounting_scheduler', 'resolved', 'new', '{}'::jsonb, NULL, '2026-12-28T11:07:23Z', '2026-12-28T11:07:23Z'),
          (465231, 'drift-incidents-backfill', 'k9', 'ledger_reconcile_log:bbj_over_spec', 'resolved', 'verified_fixed', '{"fixing_pr":"PR #15067"}'::jsonb, '2026-12-29T15:00:00Z', '2026-12-29T00:40:05Z', '2026-12-29T00:40:05Z'),
          (465233, 'owner-operational-notifications', 'k10', 'financial_incident:0.06 chip drift', 'resolved', 'verified_fixed', '{"fixing_pr":"PR #15060"}'::jsonb, '2026-12-29T04:00:00Z', '2026-12-29T00:45:00Z', '2026-12-29T00:45:00Z'),
          -- Archival prune test rows:
          (1001, 'financial-alerts-updates', 'old-prunable', 'OldInfo', 'resolved', 'informational', '{}'::jsonb, NULL, now() - interval '45 days', now() - interval '45 days'),
          (1002, 'financial-alerts-updates', 'old-fk-held', 'OldFkHeld', 'resolved', 'informational', '{}'::jsonb, NULL, now() - interval '45 days', now() - interval '45 days'),
          (1003, 'financial-alerts-updates', 'old-unreviewed', 'OldNew', 'resolved', 'new', '{}'::jsonb, NULL, now() - interval '45 days', now() - interval '45 days'),
          (1004, 'sp-critical-pager', 'drill-row', 'DrillRow', 'resolved', 'test', '{}'::jsonb, NULL, now() - interval '2 days', now() - interval '2 days');
        INSERT INTO public.operational_notification_destinations(inbox_event_id) VALUES (1002);
        """
        psql(setup_sql)

        # FAIL-BEFORE assertions
        assert psql("SELECT public.fn_lightning_latency_wait_min_pool('{\"handedness\": 6}'::jsonb);") == "18"
        psql("""
          INSERT INTO public.lightning_pool_session(id, exited_at) VALUES
            ('11111111-1111-1111-1111-111111111111', now() - interval '5 minutes'),
            ('22222222-2222-2222-2222-222222222222', NULL);
          INSERT INTO public.lightning_pool_slot(pool_session_id, cluster_id, player_id, opened_at, closed_at) VALUES
            ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', now() - interval '10 minutes', NULL),
            ('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'cccccccc-cccc-cccc-cccc-cccccccccccc', now() - interval '10 minutes', NULL);
        """)
        assert psql("SELECT public.fn_lightning_pool_held('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', now() - interval '2 minutes', now());") == "2"

        psql("INSERT INTO public.ca_drift_incidents(id) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd');")
        before_cnt = int(psql("SELECT count(*) FROM operational_source_intake.deliveries;"))
        psql("UPDATE public.ca_drift_incidents SET occurrences = occurrences + 1, last_seen_at = now(), escalation_level = 2, past_target = true WHERE id = 'dddddddd-dddd-dddd-dddd-dddddddddddd';")
        after_before_fix = int(psql("SELECT count(*) FROM operational_source_intake.deliveries;"))
        assert after_before_fix == before_cnt + 1, "Fail-before: heartbeat tick must emit update_new before fix"

        verified_before = int(
            psql(
                "SELECT count(*) FROM public.operational_alert_events WHERE id IN (464952,464991,464993,465009,465029,465034,465035,465058,465231,465233) AND COALESCE((public.fn_sp_original_alert_proof(id)->>'verified')::boolean, false);"
            )
        )
        assert verified_before == 3, f"Expected 3 verified before migration, got {verified_before}"

        # Apply the migration (concurrent preamble statement first, then BEGIN...COMMIT body)
        mig_sql = MIG_PATH.read_text(encoding="utf-8")
        begin_idx = mig_sql.index("\nBEGIN;\n")
        preamble = mig_sql[:begin_idx].strip()
        tx_body = mig_sql[begin_idx + 1 :]
        psql(preamble)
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
            input=tx_body,
        )

        # PASS-AFTER assertions
        assert psql("SELECT public.fn_lightning_latency_wait_min_pool('{\"handedness\": 6}'::jsonb);") == "24"
        assert psql("SELECT public.fn_lightning_latency_wait_min_pool('{\"handedness\": 6, \"alert_latency_wait_min_pool\": 18}'::jsonb);") == "18"
        assert psql("SELECT public.fn_lightning_pool_held('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', now() - interval '2 minutes', now());") == "1"
        print("ok - PG17 fail-before/pass-after: fn_lightning_latency_wait_min_pool & fn_lightning_pool_held")

        # Heartbeat coalescing pass-after: pure heartbeat produces 0 new deliveries, substantive update produces 2 (update_old + update_new)
        c0 = int(psql("SELECT count(*) FROM operational_source_intake.deliveries;"))
        psql("UPDATE public.ca_drift_incidents SET occurrences = occurrences + 1, last_seen_at = now() + interval '5 minutes', escalation_level = 3 WHERE id = 'dddddddd-dddd-dddd-dddd-dddddddddddd';")
        c1 = int(psql("SELECT count(*) FROM operational_source_intake.deliveries;"))
        assert c1 == c0, f"Expected 0 heartbeat deliveries after fix, got {c1 - c0}"
        psql("UPDATE public.ca_drift_incidents SET status = 'resolved', resolution = 'verified' WHERE id = 'dddddddd-dddd-dddd-dddd-dddddddddddd';")
        c2 = int(psql("SELECT count(*) FROM operational_source_intake.deliveries;"))
        assert c2 == c1 + 2, f"Expected substantive status transition to emit update_old+update_new (2), got {c2 - c1}"
        print("ok - PG17 fail-before/pass-after: fn_capture_operational_source_event heartbeat coalescing")

        # Dispatcher fault isolation + cron multiplexing
        psql("""
          CREATE OR REPLACE FUNCTION public.fn_ca_hetzner_network_watch() RETURNS void LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'simulated single watch transient error'; END $$;
          CREATE OR REPLACE FUNCTION public.check_upcoming_tournament_pushes() RETURNS void LANGUAGE plpgsql AS $$
          BEGIN PERFORM set_config('app.pushes_ran', 'yes', true); END $$;
        """)
        disp = psql("SELECT (public.sp_ca_minute_watch_dispatcher(false)->>'errors')::int, current_setting('app.pushes_ran', true);")
        assert disp == "1|yes", f"Expected subtransaction isolation 1|yes, got {disp}"
        assert psql("SELECT count(*) FROM cron.job WHERE jobname = 'ca-minute-watch-dispatcher' AND active;") == "1"
        assert psql("SELECT count(*) FROM cron.job WHERE jobname IN ('ca-hetzner-network-watch-1m','ca-bust-backlog-page-2m','reliability-controller-runbooks');") == "0"
        assert psql("SELECT schedule FROM cron.job WHERE jobname = 'ca-incident-escalation-tick';") == "0-58/2 * * * *"
        assert psql("SELECT schedule FROM cron.job WHERE jobname = 'weekly-prep-shard-0';") == "0-56/4 6-23 * * 1"
        print("ok - PG17 behavioural proof: sp_ca_minute_watch_dispatcher subtransaction isolation & cron stagger")

        # FK-safe archival mirror prune
        deleted = int(psql("SELECT public.fn_ca_prune_archived_alert_mirrors(interval '30 days', 150);"))
        assert deleted == 1, f"Expected exactly row 1001 pruned, got {deleted}"
        remaining = psql("SELECT string_agg(id::text, ',' ORDER BY id) FROM public.operational_alert_events WHERE id IN (1001, 1002, 1003, 1004);")
        assert remaining == "1002,1003,1004", f"Expected 1002,1003,1004 preserved, got {remaining}"
        print("ok - PG17 behavioural proof: fn_ca_prune_archived_alert_mirrors FK-safe retention")

        # 10 of 10 Dec 28 verified fixes + synthetic drill rejection
        verified_after = int(
            psql(
                "SELECT count(*) FROM public.operational_alert_events WHERE id IN (464952,464991,464993,465009,465029,465034,465035,465058,465231,465233) AND COALESCE((public.fn_sp_original_alert_proof(id)->>'verified')::boolean, false);"
            )
        )
        assert verified_after == 10, f"Expected 10 of 10 verified after migration, got {verified_after}"
        drill_res = psql("SELECT public.fn_mark_operational_alert_verified_fixed(1004, 'PR #1', '{}'::jsonb)->>'reason';")
        assert drill_res == "synthetic_drill", f"Expected synthetic_drill rejection, got {drill_res}"
        print("ok - PG17 fail-before/pass-after: 10/10 Dec 28 alert provenance & fn_mark_operational_alert_verified_fixed")

        # Execute every @live-proof expression from the migration directly on PG17
        for line in mig_sql.splitlines():
            if line.startswith("-- @live-proof: "):
                expr = line[len("-- @live-proof: ") :].strip()
                ans = psql(f"SELECT ({expr})::text;")
                assert ans == "true", f"@live-proof failed ({ans}): {expr}"
        print("ok - PG17 all 5 @live-proof expressions evaluated to true")
    finally:
        subprocess.run([os.path.join(pg_bin, "pg_ctl"), "-D", datadir, "-m", "immediate", "stop"], capture_output=True)
        shutil.rmtree(workdir, ignore_errors=True)


if __name__ == "__main__":
    main()
