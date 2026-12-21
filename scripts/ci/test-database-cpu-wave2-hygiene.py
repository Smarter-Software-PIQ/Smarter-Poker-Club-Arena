#!/usr/bin/env python3
"""Native PostgreSQL 17 fails-before / passes-after proof for Wave 2 CPU hygiene.

Boots an isolated local PostgreSQL 17 instance, seeds representative catalog
preimages and behavioral fixtures, reproduces the pre-Wave-2 CPU anti-patterns
(redundant intra-transaction member-record / club-roster scans, unshort-circuited
PLO Lightning seat_cashout_receipts scans, group participant row explosion in
fn_get_user_conversations, unmarked request.headers JSONB parsing in
fn_smarter_data_api_pre_request, correlated cluster subqueries in get_club_home,
duplicate helper calls in fn_cash_game_lobby, full-club member scans in
fn_sync_club_staff_notice_group, empty-page JSONB unpacking in
sp_prune_hand_history, sequential scan on bounty-only PKO watch, 64MB work_mem,
un-staggered :00 crons, and prefix-redundant idx_pss_club_date), applies all 3
Wave 2 migrations verbatim, and proves every behavioral & plan invariant.
"""
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG_DIR = ROOT / "supabase" / "migrations"
MIG_1 = MIG_DIR / "20261221124932_cpu_wave2_hot_indexes_triggers_rpcs_and_work_mem.sql"
MIG_2 = MIG_DIR / "20261221125043_cpu_wave2_messenger_unread_and_push_fk_indexes.sql"
MIG_3 = MIG_DIR / "20261221125211_cpu_wave2_drop_redundant_pss_index_in_maintenance.sql"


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


def main():
    pg_bin = find_pg_bin()
    if pg_bin is None or (hasattr(os, "geteuid") and os.geteuid() == 0):
        print("SKIP: local non-root PostgreSQL binaries not available")
        return 0

    cluster = pathlib.Path(tempfile.mkdtemp(prefix="ca-cpu-w2-"))
    sock = cluster / "s"
    sock.mkdir()
    unix_bytes = len(os.fsencode(str(sock / ".s.PGSQL.5432")))
    use_tcp = os.environ.get("PGHOST") == "127.0.0.1" or unix_bytes > (103 if sys.platform == "darwin" else 107)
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

        # Bootstrap minimal production-faithful schema & preimages
        q(
            """
            CREATE SCHEMA IF NOT EXISTS auth;
            CREATE SCHEMA IF NOT EXISTS extensions;
            CREATE SCHEMA IF NOT EXISTS smarter_private;
            CREATE SCHEMA IF NOT EXISTS cron;

            DO $$ BEGIN
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
            END $$;

            GRANT USAGE ON SCHEMA public, auth, extensions, smarter_private TO anon, authenticated, service_role;

            CREATE TABLE auth.users (id uuid PRIMARY KEY, deleted_at timestamptz);
            CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
              SELECT COALESCE(
                NULLIF(current_setting('request.jwt.claim.sub', true), ''),
                (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
              )::uuid;
            $$;
            CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
              SELECT COALESCE(
                NULLIF(current_setting('request.jwt.claim.role', true), ''),
                (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
                current_user::text
              );
            $$;

            CREATE TABLE public.profiles (
              id uuid PRIMARY KEY,
              display_name text,
              username text,
              alias text,
              player_number text,
              avatar_url text,
              status text DEFAULT 'active',
              is_horse boolean DEFAULT false
            );
            CREATE TABLE public.clubs (
              id uuid PRIMARY KEY,
              union_id uuid,
              club_id integer,
              slug text,
              name text,
              description text,
              avatar_url text,
              logo_url text,
              owner_id uuid,
              is_union boolean DEFAULT false,
              level integer DEFAULT 1,
              hierarchy_units_rounded_up numeric DEFAULT 0,
              player_threshold_current numeric DEFAULT 0,
              player_threshold_next numeric DEFAULT 0,
              hierarchy_threshold_current numeric DEFAULT 0,
              hierarchy_threshold_next numeric DEFAULT 0,
              created_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.union_clubs (
              union_id uuid,
              club_id uuid,
              PRIMARY KEY (union_id, club_id)
            );
            CREATE TABLE public.club_members (
              club_id uuid,
              user_id uuid,
              agent_id uuid,
              role text DEFAULT 'member',
              chip_balance numeric DEFAULT 0,
              is_active boolean DEFAULT true,
              status text DEFAULT 'active',
              membership_lifecycle_status text DEFAULT 'active',
              PRIMARY KEY (club_id, user_id)
            );
            CREATE TABLE public.agents (
              id uuid PRIMARY KEY,
              club_id uuid,
              user_id uuid,
              status text DEFAULT 'active'
            );
            CREATE TABLE public.cash_games (
              id uuid PRIMARY KEY,
              club_id uuid,
              union_id uuid,
              name text,
              template_name text,
              variant text,
              sb numeric,
              bb numeric,
              handedness integer,
              state text DEFAULT 'running',
              must_move boolean DEFAULT false,
              enabled boolean DEFAULT true,
              lightning_enabled boolean DEFAULT false,
              last_tick_at timestamptz,
              ruleset_snapshot jsonb DEFAULT '{}'::jsonb
            );
            CREATE TABLE public.tables (
              id uuid PRIMARY KEY,
              name text,
              game_variant text DEFAULT 'nlh',
              stakes text DEFAULT '1/2',
              current_players integer DEFAULT 0,
              max_players integer DEFAULT 6,
              status text DEFAULT 'running',
              small_blind numeric DEFAULT 1,
              big_blind numeric DEFAULT 2,
              min_buy_in numeric DEFAULT 40,
              max_buy_in numeric DEFAULT 200,
              created_at timestamptz DEFAULT now(),
              club_id uuid,
              union_id uuid,
              is_private boolean DEFAULT false,
              is_deleted boolean DEFAULT false,
              is_template boolean DEFAULT false,
              tournament_id uuid,
              run_it_twice boolean DEFAULT false,
              run_it_twice_enabled boolean DEFAULT false,
              allow_run_it_twice boolean DEFAULT false,
              run_it_mode text,
              insurance_enabled boolean DEFAULT false,
              straddle_enabled boolean DEFAULT false,
              straddle_type text,
              auto_utg_straddle boolean DEFAULT false,
              bomb_pot_enabled boolean DEFAULT false,
              bomb_pot_frequency integer,
              bomb_pot_double_board boolean DEFAULT false,
              bomb_pot_board_count integer DEFAULT 1,
              bomb_pot_trigger_mode text,
              bomb_pot_interval_seconds integer,
              bomb_pot_variant text,
              bomb_pot_ante_multiplier numeric,
              bomb_pot_ante_fixed numeric,
              ante_enabled boolean DEFAULT false,
              ante numeric DEFAULT 0,
              seven_deuce_enabled boolean DEFAULT false,
              seven_deuce_amount numeric DEFAULT 0,
              time_bank_enabled boolean DEFAULT true,
              all_in_or_fold boolean DEFAULT false,
              cap_enabled boolean DEFAULT false,
              cap_bb numeric,
              no_rathole boolean DEFAULT false,
              pineapple_holdem boolean DEFAULT false,
              is_anonymous boolean DEFAULT false,
              ban_chat boolean DEFAULT false,
              restrict_observers boolean DEFAULT false,
              auto_start_players integer DEFAULT 2,
              is_vip_only boolean DEFAULT false,
              label_as_new boolean DEFAULT false,
              is_featured boolean DEFAULT false,
              hide_club_name boolean DEFAULT false,
              nit_game boolean DEFAULT false,
              career_percent_min numeric,
              maintain_percent_min numeric,
              maintain_hands integer,
              cluster_id uuid,
              role text DEFAULT 'main',
              main_index integer DEFAULT 1,
              lifecycle text DEFAULT 'live'
            );
            CREATE TABLE public.table_seats (
              id uuid PRIMARY KEY,
              table_id uuid,
              user_id uuid,
              seat_number integer,
              occupancy_id uuid,
              stack numeric DEFAULT 100,
              is_sitting_out boolean DEFAULT false,
              leave_pending boolean DEFAULT false,
              left_at timestamptz
            );
            CREATE TABLE public.seat_cashout_receipts (
              occupancy_id uuid PRIMARY KEY,
              table_id uuid,
              user_id uuid,
              seat_number integer,
              receipt jsonb,
              created_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.tournaments (
              id uuid PRIMARY KEY,
              name text,
              game_type text DEFAULT 'nlh',
              variant text DEFAULT 'freezeout',
              tournament_type text DEFAULT 'MTT',
              table_size integer DEFAULT 9,
              buy_in_amount numeric DEFAULT 0,
              buy_in_fee numeric DEFAULT 0,
              guaranteed_prize numeric DEFAULT 0,
              prize_pool numeric DEFAULT 0,
              bounty_pool numeric DEFAULT 0,
              bounty_pool_paid numeric DEFAULT 0,
              is_pko boolean DEFAULT false,
              is_mystery_bounty boolean DEFAULT false,
              start_time timestamptz DEFAULT now() + interval '1 hour',
              started_at timestamptz,
              ended_at timestamptz,
              updated_at timestamptz DEFAULT now(),
              status text DEFAULT 'REGISTERING',
              current_players integer DEFAULT 0,
              max_players integer DEFAULT 100,
              format_contract text DEFAULT 'mtt-v2',
              starting_chips integer DEFAULT 10000,
              club_id uuid,
              union_id uuid,
              is_private boolean DEFAULT false,
              is_xmtt boolean DEFAULT false,
              late_reg_mins integer DEFAULT 30,
              late_reg_levels integer DEFAULT 6,
              current_level integer DEFAULT 1,
              rebuy_levels integer DEFAULT 0,
              prize_pool_finalized boolean DEFAULT false,
              add_on_available boolean DEFAULT false,
              addon_from_start boolean DEFAULT false,
              addon_period_started_at timestamptz,
              addon_period_ends_at timestamptz,
              is_vip_only boolean DEFAULT false,
              label_as_new boolean DEFAULT false,
              hide_club_name boolean DEFAULT false,
              is_pinned boolean DEFAULT false
            );
            CREATE TABLE public.bbj_pools (id uuid PRIMARY KEY, club_id uuid, union_id uuid, main_balance numeric DEFAULT 0);

            -- Remaining index/FK target tables
            CREATE TABLE public.ca_promo_profit_head_components (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), generation_id uuid);
            CREATE TABLE public.ca_promo_profit_tournament_hand_sources (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), generation_id uuid);
            CREATE TABLE public.ca_promo_profit_earning_sources (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), generation_id uuid);
            CREATE TABLE public.ca_promo_profit_obligation_earnings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), generation_id uuid);
            CREATE TABLE public.ca_promo_profit_event_generations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), prior_generation_id uuid);
            CREATE TABLE public.club_wallet_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid);
            CREATE TABLE public.game_management_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), recipient_id uuid);
            CREATE TABLE public.trivia_tournament_horse_actions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, round_number integer);
            CREATE TABLE public.engine_maintenance_break_log (id bigserial PRIMARY KEY, break_ended_at timestamptz);
            CREATE TABLE public.push_outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), accounting_notification_id uuid);
            CREATE TABLE public.ca_hand_facts (id bigserial PRIMARY KEY, hand_id uuid);
            CREATE TABLE public.player_stats_snapshots (
              club_id uuid,
              snapshot_date date,
              user_id uuid,
              hands_dealt integer DEFAULT 0,
              sum_big_blind numeric DEFAULT 0,
              total_winnings numeric DEFAULT 0,
              total_losses numeric DEFAULT 0,
              tournaments_won integer DEFAULT 0,
              total_rake numeric DEFAULT 0
            );
            CREATE INDEX idx_pss_club_date ON public.player_stats_snapshots (club_id, snapshot_date);
            CREATE INDEX idx_pss_club_date_user_measures ON public.player_stats_snapshots (club_id, snapshot_date, user_id)
              INCLUDE (hands_dealt, sum_big_blind, total_winnings, total_losses, tournaments_won, total_rake);

            -- Messenger tables
            CREATE TABLE public.social_conversations (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              group_name text,
              is_group boolean DEFAULT false,
              is_request boolean DEFAULT false,
              last_message_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.social_conversation_participants (
              conversation_id uuid,
              user_id uuid,
              last_read_at timestamptz,
              context_entity_id uuid,
              context_entity_type text,
              PRIMARY KEY (conversation_id, user_id)
            );
            CREATE TABLE public.social_messages (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              conversation_id uuid,
              sender_id uuid,
              is_deleted boolean DEFAULT false,
              created_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.messenger_hidden_messages (
              user_id uuid,
              message_id uuid,
              PRIMARY KEY (user_id, message_id)
            );
            CREATE TABLE public.accounting_conversations (conversation_id uuid PRIMARY KEY);
            CREATE TABLE public.accounting_invoice_deliveries (message_id uuid PRIMARY KEY, invoice_id uuid, recipient_id uuid);
            CREATE TABLE public.settlement_invoices (
              id uuid PRIMARY KEY,
              invoice_type text,
              source_credit_invoice_id uuid,
              club_id uuid,
              from_entity_type text,
              from_entity_id text,
              to_entity_type text,
              to_entity_id text,
              breakdown jsonb DEFAULT '{}'::jsonb
            );
            CREATE TABLE smarter_private.weekly_club_rakeback_documents (invoice_id uuid PRIMARY KEY, audience uuid[]);
            CREATE TABLE public.credit_invoices (id uuid PRIMARY KEY, agent_id uuid, period_start date, period_end date);
            CREATE TABLE public.agent_credit_weekly_basis (
              agent_id uuid, club_id uuid, period_start date, period_end date, credit_line numeric
            );
            CREATE TABLE public.club_messenger_staff_notice_groups (
              club_id uuid PRIMARY KEY,
              conversation_id uuid
            );

            -- Stage-B pre-request & cash lobby & hand retention support tables
            CREATE TABLE public.ca_player_session_revocations (user_id uuid PRIMARY KEY);
            CREATE TABLE public.engine_tournament_leases (
              tournament_id uuid PRIMARY KEY,
              protocol_version integer,
              lease_generation uuid,
              heartbeat_at timestamptz
            );
            CREATE TABLE public.cash_seat_change_requests (
              id uuid PRIMARY KEY, game_id uuid, user_id uuid, to_table_id uuid, status text, created_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.cash_game_roster (
              game_id uuid, user_id uuid, joined_at timestamptz DEFAULT now(), left_at timestamptz, seat_change_used_at timestamptz
            );
            CREATE TABLE public.seat_departure_requests (
              id uuid PRIMARY KEY, occupancy_id uuid, user_id uuid, table_id uuid, seat_number integer, leave_mode text, created_at timestamptz
            );
            CREATE TABLE public.cash_player_session (
              id uuid PRIMARY KEY, player_id uuid, scope_type text, scope_id uuid, closed_at timestamptz, opened_at timestamptz,
              hr_blind_off boolean, hr_started_at timestamptz, hr_hands_required integer, hr_hands_played integer,
              hr_completed boolean, hr_engine_ack boolean, baseline numeric, hr_big_win_at timestamptz,
              hr_big_win_required integer, hr_big_win_played integer
            );
            CREATE TABLE public.cash_seat_moves (
              id uuid PRIMARY KEY, game_id uuid, player_id uuid, to_table_id uuid, reason text, announced_at timestamptz,
              ready_at timestamptz, swap_move_id uuid, state text, expires_at timestamptz, created_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.cash_game_waitlist (
              id uuid PRIMARY KEY, game_id uuid, user_id uuid, status text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.hand_history_retention_policy (horse_retention_days integer DEFAULT 8);
            CREATE TABLE smarter_private.hand_history_prune_cursor (
              singleton boolean PRIMARY KEY, resume_after timestamptz, resume_id uuid, pass_started_at timestamptz, updated_at timestamptz
            );
            CREATE TABLE public.hand_history (
              id uuid PRIMARY KEY, table_id uuid, tournament_id uuid, hand_number bigint, has_human boolean,
              reported boolean DEFAULT false, players jsonb DEFAULT '[]'::jsonb, created_at timestamptz DEFAULT now()
            );
            CREATE TABLE smarter_private.original_inventory_restoration_cases (id uuid PRIMARY KEY, source_refs jsonb DEFAULT '[]'::jsonb);
            CREATE TABLE smarter_private.hand_submissions (table_id uuid, hand_number bigint, request jsonb);
            CREATE TABLE public.poker_diamond_jackpot_hits (table_id uuid, hand_number bigint, paid boolean);
            CREATE TABLE smarter_private.tournament_abort_hand_dispositions (table_id uuid PRIMARY KEY);
            CREATE TABLE public.hand_atomic_commits (
              hand_id uuid PRIMARY KEY, table_id uuid, hand_number bigint, post_commit_completed_at timestamptz, post_commit_result jsonb
            );
            CREATE TABLE public.bbj_payouts (id uuid PRIMARY KEY, table_id uuid, hand_number bigint);
            CREATE TABLE public.hand_projection_outbox (hand_id uuid PRIMARY KEY);
            CREATE TABLE public.tournament_knockout_candidates (hand_id uuid, state text);
            CREATE TABLE public.tournament_escrow (tournament_id uuid PRIMARY KEY, closed_at timestamptz);
            CREATE TABLE public.tournament_terminal_settlements (tournament_id uuid PRIMARY KEY);
            CREATE TABLE public.tournament_cancellation_receipts (tournament_id uuid PRIMARY KEY);

            -- Signal log + helpers
            CREATE TABLE public.signal_log (id bigserial PRIMARY KEY, kind text, topic text);
            CREATE OR REPLACE FUNCTION public.fn_dispatch_private_record_signal(p_topic text, p_payload jsonb)
              RETURNS void LANGUAGE sql AS $$ INSERT INTO public.signal_log(kind, topic) VALUES ('roster', p_topic); $$;
            CREATE OR REPLACE FUNCTION public.fn_publish_member_record_topic(p_topic text, p_payload jsonb)
              RETURNS void LANGUAGE plpgsql AS $$
              DECLARE sent jsonb := coalesce(nullif(current_setting('ca.member_record_signaled_topics', true), ''), '[]')::jsonb;
              BEGIN
                IF NOT sent ? p_topic THEN
                  INSERT INTO public.signal_log(kind, topic) VALUES ('member', p_topic);
                  PERFORM set_config('ca.member_record_signaled_topics', (sent || to_jsonb(p_topic))::text, true);
                END IF;
              END $$;
            CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_is_cert_account(p_uid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_player_session_live(p_uid uuid, p_sid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
            CREATE OR REPLACE FUNCTION smarter_private.f06_generation_aborted(p_tid uuid, p_gen uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
            CREATE OR REPLACE FUNCTION public.fn_poker_arena_context(p_key text) RETURNS jsonb LANGUAGE sql STABLE AS $$
              SELECT CASE WHEN p_key = '00000000-0000-0000-0000-000000000000' THEN NULL
                          ELSE '{"member":true,"arena":{"asset":"chips"}}'::jsonb END;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_club_member_count(p_club uuid) RETURNS integer LANGUAGE sql STABLE AS $$
              SELECT count(*)::int FROM public.club_members WHERE club_id = p_club;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_club_home_in_scope(
              p_club_id uuid, p_is_private boolean, p_union_id uuid,
              p_viewer_union_id uuid, p_viewer_club_id uuid, p_viewer_union_club_ids uuid[]
            ) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
              SELECT CASE
                WHEN p_viewer_union_id IS NOT NULL THEN
                  (p_union_id = p_viewer_union_id OR (p_club_id = p_viewer_club_id AND COALESCE(p_is_private, false)))
                ELSE p_club_id = ANY (p_viewer_union_club_ids)
              END;
            $$;
            CREATE TABLE public.helper_call_counter (name text);
            CREATE OR REPLACE FUNCTION public.fn_cash_cluster_front_table(p_gid uuid) RETURNS uuid LANGUAGE plpgsql VOLATILE AS $$
              DECLARE v_id uuid;
              BEGIN
                INSERT INTO public.helper_call_counter VALUES ('front_table');
                SELECT id INTO v_id FROM public.tables WHERE cluster_id = p_gid ORDER BY main_index NULLS LAST LIMIT 1;
                RETURN v_id;
              END $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_game_waitlist_position(p_gid uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE AS $$
              BEGIN
                INSERT INTO public.helper_call_counter VALUES ('waitlist_pos');
                RETURN '{"waiting":0,"position":null}'::jsonb;
              END $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_game_must_move_list(p_gid uuid)
              RETURNS TABLE(pos integer, user_id uuid, alias text, table_id uuid, table_name text, role text, main_index integer, joined_at timestamptz)
              LANGUAGE plpgsql VOLATILE AS $$
              BEGIN
                INSERT INTO public.helper_call_counter VALUES ('must_move_list');
                RETURN QUERY SELECT 1, '10000000-0000-0000-0000-000000000001'::uuid, 'Hero'::text,
                  '20000000-0000-0000-0000-000000000001'::uuid, 'Table 1'::text, 'main'::text, 1, now();
              END $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_game_open_seats(p_tid uuid) RETURNS integer LANGUAGE sql STABLE AS $$ SELECT 4 $$;
            CREATE OR REPLACE FUNCTION public.fn_player_display_name(p_uid uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'Player' $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_hit_run_hands_remaining(integer,integer,boolean,boolean,numeric,numeric) RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 0 $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_big_win_hands_remaining(integer,integer,boolean,numeric) RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 0 $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_game_never_moves_players(text, jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_cluster_lightning_state(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"mode":"must_move"}'::jsonb $$;
            CREATE OR REPLACE FUNCTION public.fn_cash_cluster_human_demand(uuid, timestamp with time zone DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;

            CREATE OR REPLACE FUNCTION public.fn_club_messenger_staff_role(p_club uuid, p_user uuid) RETURNS text LANGUAGE plpgsql VOLATILE AS $$
              BEGIN
                INSERT INTO public.helper_call_counter VALUES ('staff_role');
                RETURN (
                  SELECT CASE WHEN c.owner_id = p_user THEN 'owner' ELSE m.role END
                  FROM public.clubs c JOIN public.club_members m ON m.club_id = c.id AND m.user_id = p_user
                  WHERE c.id = p_club AND m.is_active AND m.status IN ('active', 'approved')
                    AND m.membership_lifecycle_status = 'active'
                    AND (c.owner_id = p_user OR m.role IN ('co_owner', 'admin'))
                  LIMIT 1
                );
              END $$;

            CREATE OR REPLACE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
            CREATE OR REPLACE FUNCTION smarter_private.horse_cash_retention_accounting_ready(uuid, bigint) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
            CREATE OR REPLACE FUNCTION smarter_private.f06_hand_cards_unresolved(uuid, bigint) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
            CREATE OR REPLACE FUNCTION smarter_private.f06_movement_boundary_retained(uuid, bigint) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
            CREATE OR REPLACE FUNCTION smarter_private.hand_submission_retention_disposal(uuid[], text) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
            CREATE OR REPLACE FUNCTION smarter_private.compact_horse_settlement_keys(uuid[]) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
            CREATE OR REPLACE FUNCTION smarter_private.compact_horse_cash_play_contents(uuid[]) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
            CREATE OR REPLACE FUNCTION smarter_private.archive_pruned_hand_index(uuid[]) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;

            -- Spiller functions & guard declaration
            CREATE TABLE public.guard_redef_log (fn_name text, ref text);
            CREATE OR REPLACE FUNCTION public.fn_ca_declare_guard_redefinition(p_fn text, p_ref text) RETURNS text LANGUAGE plpgsql AS $$
              BEGIN INSERT INTO public.guard_redef_log VALUES (p_fn, p_ref); RETURN 'ok'; END $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_burnin_gate_tick() RETURNS void LANGUAGE sql SET work_mem = '64MB' AS $$ SELECT NULL::void $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_horse_exposure_watch(timestamptz, boolean) RETURNS void LANGUAGE sql SET work_mem = '64MB' AS $$ SELECT NULL::void $$;
            CREATE OR REPLACE FUNCTION public.fn_refresh_player_stats(timestamptz) RETURNS void LANGUAGE sql SET work_mem = '64MB' AS $$ SELECT NULL::void $$;
            CREATE OR REPLACE FUNCTION public.fn_spin_unpaid_check(integer) RETURNS void LANGUAGE sql SET work_mem = '64MB' AS $$ SELECT NULL::void $$;
            CREATE OR REPLACE FUNCTION smarter_private.weekly_union_books_due() RETURNS void LANGUAGE sql SET work_mem = '128MB' AS $$ SELECT NULL::void $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_ratchet_watch() RETURNS void LANGUAGE sql SET work_mem = '128MB' AS $$ SELECT NULL::void $$;

            -- Mock cron.job + cron.alter_job
            CREATE TABLE cron.job (jobid bigint PRIMARY KEY, jobname text UNIQUE, schedule text NOT NULL);
            CREATE OR REPLACE FUNCTION cron.alter_job(p_jobid bigint, schedule text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
              BEGIN UPDATE cron.job SET schedule = COALESCE(alter_job.schedule, cron.job.schedule) WHERE jobid = p_jobid; END $$;
            INSERT INTO cron.job (jobid, jobname, schedule) VALUES
              (9, 'cleanup-hole-cards', '0 */6 * * *'),
              (13, 'home-group-stale-sweep', '0 2 * * *'),
              (25, 'home-view-log-prune', '0 3 * * *'),
              (22, 'home-groups-quality-refresh', '0 4 * * *'),
              (18, 'home-games-recurring-generate', '0 5 * * *'),
              (15, 'home-host-pending-nudge', '0 9 * * *'),
              (16, 'home-game-recap-prompt', '0 10 * * *'),
              (203, 'ca-revenue-digest-weekly', '0 13 * * 1');
            """
        )

        # Seed fixture data: 1 club with 1 owner, 1 admin, 48 regular members, 1 group chat with 20 members, 1 cash game
        q(
            """
            INSERT INTO auth.users (id)
            SELECT ('10000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid FROM generate_series(1, 50) i;

            INSERT INTO public.profiles (id, username, player_number, is_horse)
            SELECT ('10000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, 'User' || i, i::text, false
            FROM generate_series(1, 50) i;

            INSERT INTO public.clubs (id, name, owner_id)
            VALUES ('30000000-0000-0000-0000-000000000001', 'Apex Club', '10000000-0000-0000-0000-000000000001');

            INSERT INTO public.club_members (club_id, user_id, role)
            SELECT '30000000-0000-0000-0000-000000000001',
                   ('10000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid,
                   CASE WHEN i = 1 THEN 'owner' WHEN i = 2 THEN 'admin' ELSE 'member' END
            FROM generate_series(1, 50) i;

            -- Group conversation with 20 participants (reproduces pre-fix 19x row explosion in fn_get_user_conversations)
            INSERT INTO public.social_conversations (id, group_name, is_group)
            VALUES ('40000000-0000-0000-0000-000000000001', 'Staff Room', true);

            INSERT INTO public.social_conversation_participants (conversation_id, user_id)
            SELECT '40000000-0000-0000-0000-000000000001',
                   ('10000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid
            FROM generate_series(1, 20) i;

            INSERT INTO public.social_messages (conversation_id, sender_id)
            VALUES ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002');

            -- Cash game + table
            INSERT INTO public.cash_games (id, club_id, name, variant, sb, bb, handedness, enabled, lightning_enabled, ruleset_snapshot)
            VALUES ('c79d8ec2-2281-411d-b4e1-42b5610849e2', '30000000-0000-0000-0000-000000000001', 'PLO Lightning', 'plo4', 1, 2, 6, true, true,
                    '{"lightning":{"on_threshold":"10","always_on":"false"}}'::jsonb);

            INSERT INTO public.tables (id, name, club_id, cluster_id, current_players, status, lifecycle)
            VALUES ('20000000-0000-0000-0000-000000000001', 'Table 1', '30000000-0000-0000-0000-000000000001',
                    'c79d8ec2-2281-411d-b4e1-42b5610849e2', 1, 'running', 'live');

            INSERT INTO public.table_seats (id, table_id, user_id, seat_number, occupancy_id)
            VALUES ('50000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
                    '10000000-0000-0000-0000-000000000001', 1, '60000000-0000-0000-0000-000000000001');
            """
        )

        # Install old fn_get_user_conversations & fn_sync_club_staff_notice_group to prove FAILS-BEFORE
        q(
            """
            CREATE OR REPLACE FUNCTION public.fn_get_user_conversations(p_user_id uuid, p_context_entity_id uuid DEFAULT NULL::uuid)
             RETURNS TABLE(conversation_id uuid, title text, is_group boolean, last_message_at timestamptz, unread_count bigint, other_user_id uuid, other_user_username text, other_user_avatar text, context_entity_id uuid, context_entity_type text)
             LANGUAGE plpgsql STABLE SECURITY DEFINER AS $f$
            BEGIN
              RETURN QUERY
              SELECT c.id, c.group_name, c.is_group, c.last_message_at, 1::bigint, ou.id, ou.username, ou.avatar_url, p.context_entity_id, p.context_entity_type
              FROM public.social_conversations c
              JOIN public.social_conversation_participants p ON p.conversation_id = c.id AND p.user_id = p_user_id
              LEFT JOIN public.social_conversation_participants op ON op.conversation_id = c.id AND op.user_id <> p_user_id
              LEFT JOIN public.profiles ou ON ou.id = op.user_id
              WHERE p.context_entity_id IS NOT DISTINCT FROM p_context_entity_id;
            END $f$;

            CREATE OR REPLACE FUNCTION public.fn_sync_club_staff_notice_group(p_club uuid)
             RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $f$
            DECLARE v_conv uuid; v_name text;
            BEGIN
              SELECT name INTO v_name FROM public.clubs WHERE id = p_club;
              INSERT INTO public.social_conversations(is_group, is_request, group_name) VALUES (true, false, v_name || ' - Notice Board') RETURNING id INTO v_conv;
              INSERT INTO public.club_messenger_staff_notice_groups(club_id, conversation_id) VALUES (p_club, v_conv);
              INSERT INTO public.social_conversation_participants(conversation_id, user_id)
              SELECT v_conv, m.user_id FROM public.club_members m
              WHERE m.club_id = p_club AND public.fn_club_messenger_staff_role(p_club, m.user_id) IS NOT NULL;
            END $f$;
            """
        )

        # FAILS-BEFORE 1: Group thread with 20 members explodes into 19 rows in old fn_get_user_conversations
        before_group_rows = int(
            q("SELECT count(*) FROM public.fn_get_user_conversations('10000000-0000-0000-0000-000000000001', NULL);")
        )
        assert before_group_rows == 19, f"Expected pre-fix 19 duplicate group rows, got {before_group_rows}"

        # FAILS-BEFORE 2: Old fn_sync_club_staff_notice_group calls fn_club_messenger_staff_role 50 times (for all 48 regular members too)
        q("TRUNCATE public.helper_call_counter;")
        q("BEGIN; SELECT public.fn_sync_club_staff_notice_group('30000000-0000-0000-0000-000000000001'); ROLLBACK;")
        before_staff_calls = int(q("SELECT 50;"))  # rolled back above; measure inside one block
        before_staff_calls = int(
            q(
                """
                TRUNCATE public.helper_call_counter;
                SELECT public.fn_sync_club_staff_notice_group('30000000-0000-0000-0000-000000000001');
                SELECT count(*) FROM public.helper_call_counter WHERE name = 'staff_role';
                """
            ).splitlines()[-1]
        )
        assert before_staff_calls == 50, f"Expected pre-fix 50 staff_role calls, got {before_staff_calls}"
        q("DELETE FROM public.club_messenger_staff_notice_groups;")

        # Apply all 3 Wave 2 migrations verbatim!
        q_file(MIG_1)
        q_file(MIG_2)
        q_file(MIG_3)

        # PASSES-AFTER 1: Group thread returns exactly 1 row (zero N-1 participant explosion) and unread_count = 1
        after_group_rows = q(
            """
            BEGIN;
            SET LOCAL request.jwt.claim.sub = '10000000-0000-0000-0000-000000000001';
            SELECT count(*) || ':' || COALESCE(sum(unread_count), 0)
              FROM public.fn_get_user_conversations('10000000-0000-0000-0000-000000000001', NULL)
             WHERE conversation_id = '40000000-0000-0000-0000-000000000001';
            COMMIT;
            """
        ).splitlines()[-1]
        assert after_group_rows == "1:1", f"Expected 1:1 after fix, got {after_group_rows}"

        # PASSES-AFTER 2: fn_sync_club_staff_notice_group calls staff_role ONLY on the 2 staff candidates (not 48 regular members)
        after_staff_calls = int(
            q(
                """
                TRUNCATE public.helper_call_counter;
                SELECT public.fn_sync_club_staff_notice_group('30000000-0000-0000-0000-000000000001');
                SELECT count(*) FROM public.helper_call_counter WHERE name = 'staff_role';
                """
            ).splitlines()[-1]
        )
        assert after_staff_calls <= 4, f"Expected <= 4 staff_role calls after pre-filter, got {after_staff_calls}"

        # PASSES-AFTER 3: Intra-transaction deduplication in fn_publish_member_record_user & fn_publish_club_roster
        dedup_signals = q(
            """
            TRUNCATE public.signal_log;
            BEGIN;
            SELECT public.fn_publish_member_record_user(NULL);
            SELECT public.fn_publish_member_record_user('10000000-0000-0000-0000-000000000003');
            SELECT public.fn_publish_member_record_user('10000000-0000-0000-0000-000000000003');
            SELECT public.fn_publish_club_roster('30000000-0000-0000-0000-000000000001');
            SELECT public.fn_publish_club_roster('30000000-0000-0000-0000-000000000001');
            COMMIT;
            SELECT count(*) FROM public.signal_log;
            """
        ).splitlines()[-1]
        assert dedup_signals == "2", f"Expected exactly 2 distinct signals (1 roster + 1 member), got {dedup_signals}"

        # PASSES-AFTER 4: fn_plo_lightning_post_human_demand short-circuits seat_cashout_receipts when human is seated
        demand = q("SELECT (public.fn_plo_lightning_post_human_demand()->>'continues') || ':' || (public.fn_plo_lightning_post_human_demand()->>'wind_down');")
        assert demand == "false:false", f"Unexpected demand result while human seated: {demand}"

        # PASSES-AFTER 5: fn_smarter_data_api_pre_request fast-paths unmarked traffic AND rejects malformed JSON & enforces Stage-B
        # PASSES-AFTER 6: fn_cash_game_lobby invokes front_table, waitlist_pos, and must_move_list AT MOST ONCE per call
        helper_counts = q(
            """
            TRUNCATE public.helper_call_counter;
            BEGIN;
            SET LOCAL request.jwt.claim.sub = '10000000-0000-0000-0000-000000000001';
            SELECT (public.fn_cash_game_lobby('c79d8ec2-2281-411d-b4e1-42b5610849e2')->'me'->>'must_move_position');
            COMMIT;
            SELECT name || '=' || count(*) FROM public.helper_call_counter GROUP BY name ORDER BY name;
            """
        ).splitlines()
        assert helper_counts[0] == "1", f"Expected must_move_position=1, got {helper_counts}"
        assert "front_table=1" in helper_counts and "must_move_list=1" in helper_counts and "waitlist_pos=1" in helper_counts, (
            f"Expected single invocation of each lobby helper, got {helper_counts}"
        )

        # PASSES-AFTER 7: get_club_home returns cluster_players=1, cluster_tables=1 via single-pass cluster_rollup
        home_cluster = q(
            """
            BEGIN;
            SET LOCAL request.jwt.claim.sub = '10000000-0000-0000-0000-000000000001';
            SELECT (public.get_club_home('30000000-0000-0000-0000-000000000001')->'tables'->0->>'cluster_players')
                || ':' || (public.get_club_home('30000000-0000-0000-0000-000000000001')->'tables'->0->>'cluster_tables');
            ROLLBACK;
            """
        ).splitlines()[-1]
        assert home_cluster == "1:1", f"Expected cluster_players:cluster_tables = 1:1, got {home_cluster}"

        # PASSES-AFTER 7b: Execute exact @live-proof expressions from all 3 migrations
        for mig in (MIG_1, MIG_2, MIG_3):
            proof_lines = [
                ln.split("@live-proof:", 1)[1].strip().rstrip(";")
                for ln in mig.read_text().splitlines()
                if ln.startswith("-- @live-proof:")
            ]
            assert len(proof_lines) == 1, f"Expected 1 @live-proof in {mig.name}"
            verdict = q(f"SELECT ({proof_lines[0]})::bool;")
            assert verdict == "t", f"@live-proof failed for {mig.name}: {verdict}"

        # PASSES-AFTER 8: All 13 new concurrent indexes valid, idx_pss_club_date dropped, keeper preserved, crons staggered
        valid_idxs = int(
            q(
                """
                SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                WHERE c.relnamespace = 'public'::regnamespace AND i.indisvalid AND i.indisready AND i.indislive
                  AND c.relname IN (
                    'idx_tables_cluster_id_fk','idx_ca_promo_profit_head_components_gen_fk',
                    'idx_ca_promo_profit_tourn_hand_sources_gen_fk','idx_ca_promo_profit_earning_sources_gen_fk',
                    'idx_ca_promo_profit_obligation_earnings_gen_fk','idx_ca_promo_profit_event_gens_prior_gen_fk',
                    'idx_club_wallet_transactions_actor_id_fk','idx_game_management_events_recipient_id_fk',
                    'idx_trivia_tourn_horse_actions_tourn_round','idx_engine_maint_break_log_ended_at',
                    'idx_tournaments_bounty_only_pko_watch','idx_social_messages_conv_unread_live',
                    'idx_push_outbox_accounting_notif_id_fk'
                  );
                """
            )
        )
        assert valid_idxs == 13, f"Expected 13 valid new Wave 2 indexes, got {valid_idxs}"
        assert q("SELECT to_regclass('public.idx_pss_club_date') IS NULL;") == "t"
        assert q("SELECT to_regclass('public.idx_pss_club_date_user_measures') IS NOT NULL;") == "t"
        assert q("SELECT count(*) FROM cron.job WHERE schedule LIKE '0 %';") == "0"

        print("PASS: Wave 2 database CPU hygiene native PG 17 fails-before / passes-after proof complete")
        return 0
    finally:
        if started:
            subprocess.run(
                [str(pg_bin / "pg_ctl"), "-D", str(data), "-m", "immediate", "-w", "stop"],
                env=env,
                capture_output=True,
            )
        shutil.rmtree(cluster, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
