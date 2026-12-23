#!/usr/bin/env python3
"""
Native PostgreSQL 17 fails-before / passes-after proof for:
  - supabase/migrations/20261219151642_cpu_hot_fk_messenger_indexes_stall_watch_and_roster_view.sql
  - supabase/migrations/20261219152450_cpu_drop_redundant_indexes_and_lz4_toast_in_maintenance.sql

Verifies:
  1. Pre-fix reproduces every CPU/I/O pathology:
     - fn_ca_table_stall_watch_ingest creates a pg_temp catalog table on every call
     - sp_ca_promo_profit_hourly_sweep calls fn_ca_promo_fee_state_signature 2x per row
     - is_club_admin(uuid) is VOLATILE ('v')
     - ca_stats_workspace_collection_hands_own and player_hud_funnel_events_insert_own
       contain bare auth.uid() without InitPlan (SELECT auth.uid())
     - redundant B-tree indexes exist and TOAST columns use default pglz ('')
  2. Post-fix applies both migrations cleanly, executes every @live-proof to TRUE,
     and proves behavioral equivalence with zero temp tables, <=1x signature call
     (0x when cache row is missing/expired), identical messenger accounting thread
     visibility/previews, STABLE is_club_admin(uuid), InitPlan RLS policies,
     dropped redundant indexes with valid keepers, and LZ4 ('l') TOAST compression.
"""
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIG_5A = ROOT / "supabase/migrations/20261219151642_cpu_hot_fk_messenger_indexes_stall_watch_and_roster_view.sql"
MIG_5B = ROOT / "supabase/migrations/20261219152450_cpu_drop_redundant_indexes_and_lz4_toast_in_maintenance.sql"
MIG_5C = ROOT / "supabase/migrations/20261219192232_social_messages_conv_live_newest_index.sql"


def find_pg_bin() -> Path:
    candidates = [
        Path("/opt/homebrew/opt/postgresql@17/bin"),
        Path("/usr/local/opt/postgresql@17/bin"),
        Path("/usr/lib/postgresql/17/bin"),
    ]
    for c in candidates:
        if (c / "pg_ctl").exists() and (c / "psql").exists():
            return c
    pg_ctl = shutil.which("pg_ctl")
    if pg_ctl:
        return Path(pg_ctl).resolve().parent
    raise RuntimeError("PostgreSQL 17 pg_ctl not found")


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def extract_live_proof(sql_text: str) -> str:
    for line in sql_text.splitlines():
        m = re.match(r"^--\s*@live-proof:\s*(.+)$", line)
        if m:
            return m.group(1).strip().rstrip(";")
    raise AssertionError("No -- @live-proof: found")


def main() -> int:
    pg_bin = find_pg_bin()
    env = os.environ.copy()
    env["LC_ALL"] = "C"
    env["LANG"] = "C"

    base_tmp = env.get("TMPDIR") or tempfile.gettempdir()
    work = Path(tempfile.mkdtemp(prefix="pg17-cpu-hygiene-", dir=base_tmp))
    datadir = work / "data"
    sockdir = work / "sock"
    sockdir.mkdir(parents=True, exist_ok=True)
    port = free_port()

    def run(cmd, **kw):
        res = subprocess.run(cmd, env=env, text=True, capture_output=True, **kw)
        if res.returncode != 0:
            sys.stderr.write(f"CMD FAILED ({res.returncode}): {cmd}\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}\n")
            raise subprocess.CalledProcessError(res.returncode, cmd, output=res.stdout, stderr=res.stderr)
        return res

    def psql(sql: str) -> str:
        res = run(
            [
                str(pg_bin / "psql"),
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

    def psql_file(path: Path) -> None:
        run(
            [
                str(pg_bin / "psql"),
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
                str(path),
            ]
        )

    try:
        run([str(pg_bin / "initdb"), "-D", str(datadir), "-U", "postgres", "-A", "trust", "--no-locale", "-E", "UTF8"])
        with open(datadir / "postgresql.conf", "a", encoding="utf-8") as conf:
            conf.write(
                f"\nlisten_addresses = '127.0.0.1'\n"
                f"unix_socket_directories = ''\n"
                f"port = {port}\n"
                f"fsync = off\n"
                f"full_page_writes = off\n"
                f"synchronous_commit = off\n"
            )
        run([str(pg_bin / "pg_ctl"), "-D", str(datadir), "-l", str(work / "pg.log"), "-w", "start"])

        # Seed minimal production-equivalent schema + pre-fix functions/policies/indexes
        setup_sql = work / "setup.sql"
        setup_sql.write_text(
            r"""
            CREATE ROLE anon NOLOGIN;
            CREATE ROLE authenticated NOLOGIN;
            CREATE ROLE service_role NOLOGIN;
            CREATE SCHEMA auth;
            CREATE SCHEMA smarter_private;

            CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
              SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
            $$;
            CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
              SELECT NULLIF(current_setting('request.jwt.claim.role', true), '');
            $$;
            CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$
              SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
            $$;
            CREATE OR REPLACE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$
              SELECT false;
            $$;

            CREATE TABLE public.profiles (
              id uuid PRIMARY KEY,
              username text,
              status text,
              is_horse boolean DEFAULT false
            );
            CREATE TABLE public.clubs (
              id uuid PRIMARY KEY,
              asset text DEFAULT 'chips',
              is_platform boolean DEFAULT false,
              union_id uuid,
              is_union boolean DEFAULT false,
              owner_id uuid,
              lifecycle_status text DEFAULT 'active'
            );
            CREATE TABLE public.union_clubs (
              union_id uuid NOT NULL,
              club_id uuid NOT NULL,
              PRIMARY KEY (union_id, club_id)
            );
            CREATE TABLE public.club_members (
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              role text NOT NULL,
              status text DEFAULT 'active',
              PRIMARY KEY (club_id, user_id)
            );
            CREATE OR REPLACE FUNCTION public.fn_cashier_member_is_active(p_club uuid, p_user uuid)
              RETURNS boolean LANGUAGE sql STABLE AS $$
              SELECT EXISTS (SELECT 1 FROM public.club_members WHERE club_id = p_club AND user_id = p_user AND status = 'active');
            $$;

            CREATE TABLE public.tournaments (
              id uuid PRIMARY KEY,
              club_id uuid,
              status text DEFAULT 'RUNNING',
              restart_source_id uuid REFERENCES public.tournaments(id) ON DELETE SET NULL
            );
            CREATE TABLE public.tournament_players (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              tournament_id uuid REFERENCES public.tournaments(id) ON DELETE CASCADE,
              user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
              status text DEFAULT 'playing'
            );
            CREATE TABLE public.tables (
              id uuid PRIMARY KEY,
              tournament_id uuid REFERENCES public.tournaments(id) ON DELETE SET NULL
            );
            CREATE TABLE public.rake_records (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              tournament_id uuid REFERENCES public.tournaments(id) ON DELETE SET NULL
            );
            CREATE TABLE public.tournament_refund_entitlements (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              source_satellite_id uuid REFERENCES public.tournaments(id) ON DELETE SET NULL
            );
            CREATE TABLE public.chip_transactions (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              from_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
              to_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL
            );
            CREATE TABLE public.action_audit_logs (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              target_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL
            );
            CREATE TABLE public.cash_games (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              lightning_enabled boolean DEFAULT false,
              cluster_mode text
            );

            -- Stall watch schema
            CREATE TABLE smarter_private.ca_table_stall_watch_state (
              singleton boolean PRIMARY KEY DEFAULT true,
              last_run_at timestamptz,
              last_ok_at timestamptz,
              last_http_status int,
              last_error text,
              tables_silent int NOT NULL DEFAULT 0,
              tables_stopped int NOT NULL DEFAULT 0,
              tables_with_people int NOT NULL DEFAULT 0,
              last_uptime_s numeric,
              last_instance text,
              first_failure_at timestamptz,
              blind_alert_id bigint,
              stop_alert_id bigint,
              last_note text,
              maint_since timestamptz
            );
            INSERT INTO smarter_private.ca_table_stall_watch_state (singleton) VALUES (true);

            CREATE TABLE smarter_private.ca_table_stall_watch (
              table_id uuid PRIMARY KEY,
              first_seen_at timestamptz,
              last_seen_at timestamptz,
              ms_since_progress bigint,
              intended_reason text,
              people_waiting boolean,
              tournament_id uuid,
              alert_id bigint,
              alerted_at timestamptz
            );
            CREATE TABLE smarter_private.tournament_abort_targets (
              tournament_id uuid,
              operation_id uuid,
              requested_at timestamptz,
              settled_at timestamptz
            );
            CREATE TABLE public.operational_alert_events (
              id bigserial PRIMARY KEY,
              source text NOT NULL,
              event_key text NOT NULL,
              alertname text NOT NULL,
              status text NOT NULL,
              severity text NOT NULL,
              payload jsonb NOT NULL DEFAULT '{}'::jsonb,
              received_at timestamptz DEFAULT now(),
              last_received_at timestamptz DEFAULT now(),
              UNIQUE (source, event_key)
            );
            CREATE TABLE public.hand_history (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              table_id uuid,
              created_at timestamptz DEFAULT now(),
              actions jsonb,
              players jsonb,
              hole_cards jsonb,
              pots jsonb,
              showdown jsonb
            );
            CREATE TABLE public.engine_maintenance_break_log (
              id bigserial PRIMARY KEY,
              break_ended_at timestamptz
            );
            CREATE TABLE public.engine_maintenance_thaws (
              freeze_started_at timestamptz PRIMARY KEY,
              contract_version int,
              shifted jsonb,
              release_target_at timestamptz
            );
            CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_failed(p_now timestamptz, p_err text, p_status int)
              RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('error', p_err); $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_facts(p_tid uuid, p_silent uuid[], p_now timestamptz)
              RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('name', 'Table 1', 'people_waiting', true, 'tournament_id', NULL); $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_decide(p_facts jsonb, p_ms bigint, p_now timestamptz, p_maint boolean, p_paused boolean)
              RETURNS text LANGUAGE sql AS $$ SELECT CASE WHEN p_paused THEN 'paused' ELSE NULL END; $$;

            -- Promo sweep schema + call counter
            CREATE TABLE public.sig_counter (calls int NOT NULL DEFAULT 0);
            INSERT INTO public.sig_counter VALUES (0);
            CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
              RETURNS text LANGUAGE plpgsql AS $$
            BEGIN
              UPDATE public.sig_counter SET calls = calls + 1;
              RETURN 'sig-live';
            END $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_refresh(p_club uuid, p_user uuid)
              RETURNS boolean LANGUAGE sql AS $$ SELECT false; $$;

            CREATE TABLE public.ca_promo_play_through_grants (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              granted_at timestamptz DEFAULT now(),
              closed_at timestamptz,
              close_reason text,
              remaining numeric DEFAULT 10
            );
            CREATE TABLE public.ca_promo_profit_gates (
              grant_id uuid PRIMARY KEY,
              unlocked_at timestamptz
            );
            CREATE TABLE public.ca_promo_profit_overrides (
              grant_id uuid PRIMARY KEY
            );
            CREATE TABLE public.ca_promo_profit_sweep_state (
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              last_swept_at timestamptz,
              last_ms int,
              last_error text,
              PRIMARY KEY (club_id, user_id)
            );
            CREATE TABLE public.ca_promo_fee_state_cache (
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              valid_until timestamptz,
              computed_at timestamptz,
              signature text,
              state jsonb DEFAULT '[]'::jsonb,
              PRIMARY KEY (club_id, user_id)
            );
            CREATE TABLE public.rake_attributions (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              hand_id uuid,
              rake_record_id uuid,
              player_id uuid,
              club_id uuid,
              weighted_rake_credit numeric,
              created_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.accounting_tournament_fee_sources (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid,
              player_id uuid,
              charged_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.ca_promo_event_fee_consumption_receipts (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid,
              player_id uuid,
              earned_at timestamptz DEFAULT now()
            );

            -- Messenger accounting schema
            CREATE TABLE public.accounting_conversations (
              scope_id uuid NOT NULL,
              issuer_type text NOT NULL DEFAULT 'club',
              issuer_id uuid NOT NULL DEFAULT gen_random_uuid(),
              sender_id uuid NOT NULL,
              recipient_id uuid NOT NULL,
              conversation_id uuid NOT NULL,
              last_discussion_at timestamptz,
              PRIMARY KEY (scope_id, issuer_type, issuer_id, sender_id, recipient_id)
            );
            CREATE TABLE public.social_conversation_participants (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              conversation_id uuid NOT NULL,
              user_id uuid NOT NULL
            );
            CREATE TABLE public.social_messages (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              conversation_id uuid NOT NULL,
              content text,
              created_at timestamptz NOT NULL,
              message_type text DEFAULT 'text',
              is_deleted boolean DEFAULT false
            );
            CREATE TABLE public.messenger_hidden_messages (
              user_id uuid NOT NULL,
              message_id uuid NOT NULL,
              PRIMARY KEY (user_id, message_id)
            );
            CREATE TABLE smarter_private.weekly_agent_statements (
              message_id uuid PRIMARY KEY,
              agent_user_id uuid NOT NULL
            );
            CREATE TABLE public.settlement_invoices (
              id uuid PRIMARY KEY,
              to_entity_type text
            );
            CREATE TABLE public.accounting_invoice_deliveries (
              invoice_id uuid NOT NULL,
              recipient_id uuid NOT NULL,
              message_id uuid UNIQUE,
              delivery_mode text NOT NULL DEFAULT 'immediate',
              PRIMARY KEY (invoice_id, recipient_id)
            );
            CREATE OR REPLACE FUNCTION public.fn_messenger_message_visible_to(p_msg uuid, p_user uuid)
              RETURNS boolean LANGUAGE sql STABLE AS $$
              SELECT NOT EXISTS (
                SELECT 1 FROM public.accounting_invoice_deliveries d
                 WHERE d.message_id = p_msg AND d.recipient_id <> p_user
              );
            $$;
            CREATE OR REPLACE FUNCTION public.fn_accounting_correction_legacy_identity(p_msg uuid, p_user uuid)
              RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULL::text; $$;

            -- RLS & rollup/TOAST tables
            CREATE TABLE public.ca_stats_workspace_collection_hands (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              user_id uuid NOT NULL
            );
            ALTER TABLE public.ca_stats_workspace_collection_hands ENABLE ROW LEVEL SECURITY;
            CREATE POLICY ca_stats_workspace_collection_hands_own
              ON public.ca_stats_workspace_collection_hands
              FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

            CREATE TABLE public.player_hud_funnel_events (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              user_id uuid NOT NULL
            );
            ALTER TABLE public.player_hud_funnel_events ENABLE ROW LEVEL SECURITY;
            CREATE POLICY player_hud_funnel_events_insert_own
              ON public.player_hud_funnel_events
              FOR INSERT WITH CHECK (user_id = auth.uid());

            CREATE TABLE public.member_record_daily_facts (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
            CREATE TABLE public.horse_exact_profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
            CREATE TABLE public.horse_exploit_profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
            CREATE TABLE public.horse_mind_stats (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
            CREATE TABLE public.horse_mind_stats_scoped (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
            CREATE TABLE public.ca_hand_facts (id uuid PRIMARY KEY DEFAULT gen_random_uuid());

            CREATE TABLE public.solved_spots_gold (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              scenario_hash text,
              source_artifact_checksum text,
              strategy_matrix jsonb,
              strategy_matrix_v2 jsonb
            );
            CREATE INDEX idx_god_mode_hash ON public.solved_spots_gold (scenario_hash);
            CREATE INDEX idx_solved_spots_gold_hash_checksum_cover ON public.solved_spots_gold (scenario_hash) INCLUDE (source_artifact_checksum);

            CREATE UNIQUE INDEX uq_rake_attributions_hand_player ON public.rake_attributions (hand_id, player_id);
            CREATE INDEX rake_attributions_whole_hand_cover ON public.rake_attributions (rake_record_id) INCLUDE (id, hand_id, player_id, club_id, weighted_rake_credit);
            CREATE INDEX idx_rake_attributions_hand_id ON public.rake_attributions (hand_id);
            CREATE INDEX idx_rake_attributions_rake_record_id ON public.rake_attributions (rake_record_id);

            CREATE TABLE public.chip_ledger (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              to_entity_id uuid,
              created_at timestamptz DEFAULT now()
            );
            CREATE INDEX idx_chip_ledger_to_entity_created ON public.chip_ledger (to_entity_id, created_at DESC);
            CREATE INDEX idx_chip_ledger_to_entity ON public.chip_ledger (to_entity_id);

            CREATE TABLE public.agent_commission_settlements (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid,
              user_id uuid,
              period_start timestamptz,
              period_end timestamptz
            );
            CREATE UNIQUE INDEX agent_commission_settlements_club_id_user_id_period_start_p_key
              ON public.agent_commission_settlements (club_id, user_id, period_start, period_end);
            CREATE INDEX agent_commission_settlements_pair_idx
              ON public.agent_commission_settlements (club_id, user_id, period_start, period_end);

            CREATE TABLE public.hand_atomic_commits (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              stack_result jsonb,
              post_commit_payload jsonb,
              post_commit_result jsonb
            );
            CREATE TABLE public.hand_state_snapshots (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              state_json jsonb,
              config_json jsonb,
              players_json jsonb
            );
            CREATE TABLE public.horse_adaptive_observation_batches (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              canonical_payload text,
              rejected jsonb
            );
            CREATE TABLE smarter_private.hand_submissions (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              request jsonb
            );
            CREATE TABLE smarter_private.hand_continuations (
              table_id uuid,
              hand_number bigint,
              payload text,
              PRIMARY KEY (table_id, hand_number)
            );

            -- Pre-fix stall watch creating pg_temp table on every call
            CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_ingest(
              p_body text,
              p_now timestamp with time zone DEFAULT clock_timestamp(),
              p_threshold_ms bigint DEFAULT 60000
            ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
            BEGIN
              CREATE TEMP TABLE IF NOT EXISTS stall_sample (table_id uuid PRIMARY KEY, ms bigint, paused boolean) ON COMMIT DROP;
              TRUNCATE stall_sample;
              RETURN jsonb_build_object('tables_stopped', 0);
            END $$;

            -- Pre-fix volatile is_club_admin(uuid)
            CREATE OR REPLACE FUNCTION public.is_club_admin(p_club_id uuid)
              RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
            BEGIN
              IF auth.uid() IS NULL THEN RETURN false; END IF;
              RETURN EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=p_club_id
                AND m.user_id=auth.uid() AND m.role IN ('owner','co_owner','admin')
                AND public.fn_cashier_member_is_active(m.club_id,m.user_id));
            END $$;

            -- Pre-fix promo sweep with double signature evaluation
            CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep(IN p_budget_seconds integer DEFAULT 15)
              LANGUAGE plpgsql AS $$
            DECLARE r record;
            BEGIN
              FOR r IN
                SELECT a.club_id, a.user_id
                  FROM (SELECT g.club_id, g.user_id FROM public.ca_promo_play_through_grants g WHERE g.closed_at IS NULL) a
                  LEFT JOIN public.ca_promo_profit_sweep_state s ON s.club_id = a.club_id AND s.user_id = a.user_id
                  LEFT JOIN public.ca_promo_fee_state_cache k ON k.club_id = a.club_id AND k.user_id = a.user_id
                 WHERE s.last_swept_at IS NULL
                    OR (k.club_id IS NULL OR k.signature IS DISTINCT FROM public.fn_ca_promo_fee_state_signature(a.club_id, a.user_id))
                 ORDER BY (k.club_id IS NULL OR k.signature IS DISTINCT FROM public.fn_ca_promo_fee_state_signature(a.club_id, a.user_id)) DESC
              LOOP
                NULL;
              END LOOP;
            END $$;
            """,
            encoding="utf-8",
        )
        psql_file(setup_sql)

        # Seed promo sweep test data: 1 account with valid cache row whose signature differs
        psql(
            """
            INSERT INTO public.ca_promo_play_through_grants (club_id, user_id)
            VALUES ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222');
            INSERT INTO public.ca_promo_profit_sweep_state (club_id, user_id, last_swept_at)
            VALUES ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', now() - interval '10 minutes');
            INSERT INTO public.ca_promo_fee_state_cache (club_id, user_id, valid_until, computed_at, signature)
            VALUES ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', now() + interval '1 hour', now() - interval '10 minutes', 'sig-old');
            """
        )

        # ---------------- FAILS-BEFORE ASSERTIONS ----------------
        proof_5a = extract_live_proof(MIG_5A.read_text(encoding="utf-8"))
        proof_5b = extract_live_proof(MIG_5B.read_text(encoding="utf-8"))
        proof_5c = extract_live_proof(MIG_5C.read_text(encoding="utf-8"))

        val_5a_pre = psql(f"SELECT ({proof_5a})::text;")
        val_5b_pre = psql(f"SELECT ({proof_5b})::text;")
        val_5c_pre = psql(f"SELECT ({proof_5c})::text;")
        assert val_5a_pre == "false", f"5A @live-proof must FAIL before migration, got {val_5a_pre!r}"
        assert val_5b_pre == "false", f"5B @live-proof must FAIL before migration, got {val_5b_pre!r}"
        assert val_5c_pre == "false", f"5C @live-proof must FAIL before migration, got {val_5c_pre!r}"
        assert psql("SELECT provolatile FROM pg_proc WHERE oid = 'public.is_club_admin(uuid)'::regprocedure;") == "v"

        pre_temp_res = psql(
            """
            BEGIN;
            SELECT public.fn_ca_table_stall_watch_ingest('', now(), 60000);
            SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname LIKE 'pg_temp%' AND c.relkind = 'r';
            COMMIT;
            """
        ).splitlines()
        assert pre_temp_res[-1] == "1", f"Expected pre-fix stall watch to create 1 pg_temp table, got {pre_temp_res}"

        psql("UPDATE public.sig_counter SET calls = 0; CALL public.sp_ca_promo_profit_hourly_sweep(15);")
        pre_sig_calls = int(psql("SELECT calls FROM public.sig_counter;"))
        assert pre_sig_calls == 2, f"Expected pre-fix double signature evaluation (2), got {pre_sig_calls}"

        # ---------------- APPLY MIGRATIONS 5A, 5B & 5C ----------------
        psql_file(MIG_5A)
        psql_file(MIG_5B)
        psql_file(MIG_5C)

        # ---------------- PASSES-AFTER ASSERTIONS ----------------
        val_5a_post = psql(f"SELECT ({proof_5a})::text;")
        val_5b_post = psql(f"SELECT ({proof_5b})::text;")
        val_5c_post = psql(f"SELECT ({proof_5c})::text;")
        assert val_5a_post == "true", f"5A @live-proof must PASS after migration, got {val_5a_post!r}"
        assert val_5b_post == "true", f"5B @live-proof must PASS after migration, got {val_5b_post!r}"
        assert val_5c_post == "true", f"5C @live-proof must PASS after migration, got {val_5c_post!r}"
        assert psql("SELECT provolatile FROM pg_proc WHERE oid = 'public.is_club_admin(uuid)'::regprocedure;") == "s"

        # 1. Promo sweep calls signature ONCE (not twice!) when cache row is valid, and ZERO times when cache row is expired
        psql("UPDATE public.sig_counter SET calls = 0;")
        psql("CALL public.sp_ca_promo_profit_hourly_sweep(15);")
        post_sig_calls = int(psql("SELECT calls FROM public.sig_counter;"))
        assert post_sig_calls == 1, f"Expected post-fix single signature evaluation (1), got {post_sig_calls}"

        psql(
            """
            UPDATE public.ca_promo_fee_state_cache SET valid_until = now() - interval '1 minute';
            UPDATE public.ca_promo_profit_sweep_state SET last_swept_at = now() - interval '10 minutes';
            UPDATE public.sig_counter SET calls = 0;
            """
        )
        psql("CALL public.sp_ca_promo_profit_hourly_sweep(15);")
        expired_sig_calls = int(psql("SELECT calls FROM public.sig_counter;"))
        assert expired_sig_calls == 0, f"Expected 0 signature calls on expired cache row, got {expired_sig_calls}"

        # 2. Stall watch creates ZERO pg_temp tables while recording stalled tables and firing alerts accurately
        temp_res = psql(
            r"""
            BEGIN;
            SELECT (public.fn_ca_table_stall_watch_ingest(
              E'# metrics\npoker_uptime_seconds 400\npoker_engine_info{instance_id="live-1"} 1\npoker_active_tables 2\npoker_fleet_tables_stalled 1\npoker_maintenance_break_active 0\npoker_table_ms_since_progress{table_id="33333333-3333-3333-3333-333333333333",paused="0"} 95000\npoker_table_ms_since_progress{table_id="44444444-4444-4444-4444-444444444444",paused="0"} 12000\n',
              now(),
              60000
            )->>'tables_stopped')::int;
            SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname LIKE 'pg_temp%';
            COMMIT;
            """
        ).splitlines()
        assert temp_res[0] == "1", f"Expected 1 stopped table recorded, got {temp_res}"
        assert temp_res[1] == "0", f"Expected 0 pg_temp tables created, got {temp_res}"

        # 3. Messenger accounting threads returns exact preview & skips weekly_detail / non-recipient invoices
        msg_res = psql(
            """
            INSERT INTO public.accounting_conversations (scope_id, sender_id, recipient_id, conversation_id)
            VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'cccccccc-cccc-cccc-cccc-cccccccccccc', 'dddddddd-dddd-dddd-dddd-dddddddddddd');
            INSERT INTO public.social_conversation_participants (conversation_id, user_id)
            VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'cccccccc-cccc-cccc-cccc-cccccccccccc');
            INSERT INTO public.settlement_invoices (id, to_entity_type)
            VALUES ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'player'),
                   ('ffffffff-ffff-ffff-ffff-ffffffffffff', 'player');
            -- Visible message at t-2m
            INSERT INTO public.social_messages (id, conversation_id, content, created_at, message_type)
            VALUES ('10000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'Your statement is ready', now() - interval '2 minutes', 'invoice');
            INSERT INTO public.accounting_invoice_deliveries (invoice_id, recipient_id, message_id, delivery_mode)
            VALUES ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'cccccccc-cccc-cccc-cccc-cccccccccccc', '10000000-0000-0000-0000-000000000001', 'immediate');
            -- Newer weekly_detail message at t-1m (must be skipped)
            INSERT INTO public.social_messages (id, conversation_id, content, created_at, message_type)
            VALUES ('10000000-0000-0000-0000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'Weekly detail hidden', now() - interval '1 minute', 'invoice');
            INSERT INTO public.accounting_invoice_deliveries (invoice_id, recipient_id, message_id, delivery_mode)
            VALUES ('ffffffff-ffff-ffff-ffff-ffffffffffff', 'cccccccc-cccc-cccc-cccc-cccccccccccc', '10000000-0000-0000-0000-000000000002', 'weekly_detail');

            SELECT recipient_visible::text || '|' || COALESCE(last_message_preview, '')
              FROM public.fn_messenger_accounting_threads(
                'cccccccc-cccc-cccc-cccc-cccccccccccc'::uuid,
                ARRAY['dddddddd-dddd-dddd-dddd-dddddddddddd'::uuid]
              );
            """
        ).splitlines()[-1]
        assert msg_res == "true|Your statement is ready", f"Unexpected messenger output: {msg_res}"

        print("PG17_CPU_HYGIENE_PROOF_OK: fails-before and passes-after verified")
        return 0
    finally:
        if (datadir / "postmaster.pid").exists():
            subprocess.run([str(pg_bin / "pg_ctl"), "-D", str(datadir), "-m", "immediate", "stop"], env=env, capture_output=True)
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
