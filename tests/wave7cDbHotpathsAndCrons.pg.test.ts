/**
 * Native PostgreSQL 17 behavioral & empty-schema rehearsal proof for Wave 7C:
 *   - supabase/migrations/20261216163000_wave7c_hotpath_indexes_crons_and_autovacuum.sql
 *   - supabase/migrations/20261216163100_wave7c_messenger_threads_and_continuity_batch.sql
 *   - supabase/migrations/20261216194158_drop_invalid_cash_cluster_events_feeder_abandoned_stub.sql
 *
 * Proves natively on PostgreSQL 17:
 *   1. Verbatim empty-schema rehearsal of ALL three migrations (14 concurrent
 *      indexes outside tx -> atomic BEGIN; ... COMMIT; with exact pre-image
 *      MD5s, post-image MD5s, ACL assertions, watched-guard declarations, and
 *      all 10 unwound DO $probe$ blocks -> all -- @live-proof: return true),
 *      plus fail-closed verification that the daily-maintenance stub drop
 *      removes an invalid stub and refuses to drop a valid index.
 *   2. All 14 concurrent indexes exist and are indisvalid/indisready/indislive.
 *   3. Scoped work_mem on the 4 analytical crons and all 13 autovacuum /
 *      fillfactor reloptions (preserving stricter existing settings).
 *   4. Cron batch-size command-only tuning (750 / 2500 / 200) leaves schedules
 *      untouched.
 *   5. Behavioral proofs for all 13 optimized functions + new FK-safe pruner:
 *      - fn_spin_unpaid_check(integer) (parity with v_spin_unpaid_settlements)
 *      - fn_ca_prize_overpay_unexplained(interval) (skips SPIN & satellites)
 *      - fn_refresh_player_stats(timestamptz) (single-pass VPIP/PFR + SKIP LOCKED)
 *      - smarter_private.fn_ca_horse_exposure_hands(timestamptz, integer)
 *      - fn_ca_cron_failure_watch() (work_mem=64MB + 200-char error truncation)
 *      - fn_ca_engine_crash_watch_selfcheck() (SKIP LOCKED clean deferral under
 *        concurrent row lock + stale alarm when unlocked)
 *      - fn_ca_incident_escalation_tick() (SKIP LOCKED aged-out auto-resolve,
 *        set-based escalation levels 1..4 + past_target, advisory lock skip)
 *      - fn_ca_operator_floor_hold_watchdog() (idle skip, advisory lock skip,
 *        step (c) fast-path skip vs late receipt insertion)
 *      - sp_prune_hand_state_snapshots(integer) (v_page=50 bounded prune)
 *      - sp_prune_hand_history(integer) (prunes horse-only + unattached rows,
 *        never scans/prunes has_human=true rows)
 *      - fn_ca_prune_tournament_manager_wakes + fn_ca_prune_operational_telemetry
 *        (FK-safe against tournament_capacity_table_receipts, keeps <7d & NULL)
 *      - fn_messenger_accounting_threads + fn_messenger_continuity_read
 *        (materialized batching, short-circuit legacy identity, 55000 fail-closed)
 *      - fn_ca_promo_integrity_accept_hand (sargable place_ids + custody handling)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { declaredProofs } from '../scripts/ci/check-migrations-are-live.mjs';
import { splitConcurrentPreamble } from '../scripts/ci/migration-concurrent-preamble.mjs';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const ROOT = resolve(__dirname, '..');
const BOOTSTRAP_PATH = join(ROOT, 'supabase/bootstrap/pokeriq-20261203.sql');
const MIG1_SQL = readFileSync(
  join(ROOT, 'supabase/migrations/20261216163000_wave7c_hotpath_indexes_crons_and_autovacuum.sql'),
  'utf8'
);
const MIG2_SQL = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261216163100_wave7c_messenger_threads_and_continuity_batch.sql'
  ),
  'utf8'
);
const MIG3_SQL = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261216194158_drop_invalid_cash_cluster_events_feeder_abandoned_stub.sql'
  ),
  'utf8'
);

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));

let scratch = '';
let socketDir = '';
let started = false;
const env: Record<string, string | undefined> = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

function psqlRaw(sql: string, user = 'postgres') {
  return spawnSync(
    `${PG_BIN}/psql`,
    [
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      socketDir,
      '-p',
      SCRATCH_POSTGRES_PORT,
      '-U',
      user,
      '-d',
      'postgres',
    ],
    { env, input: sql, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
  );
}

function psql(sql: string, user = 'postgres'): string {
  const r = psqlRaw(sql, user);
  if (r.status !== 0) {
    throw new Error(`psql (${user}) failed (${r.status}): ${r.stderr || r.stdout}`);
  }
  return r.stdout.trim();
}

/** Open a second psql session holding a transaction lock until release() terminates it. */
async function holdTransactionLock(lockSql: string): Promise<{ release: () => Promise<void> }> {
  const tag = `WAVE7C_LOCK_${Math.random().toString(36).slice(2, 10)}`;
  const script = `BEGIN;\n${lockSql}\nSELECT /* ${tag} */ pg_sleep(30);\nROLLBACK;\n`;
  const child = spawn(
    `${PG_BIN}/psql`,
    [
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      socketDir,
      '-p',
      SCRATCH_POSTGRES_PORT,
      '-U',
      'postgres',
      '-d',
      'postgres',
    ],
    { env, stdio: ['pipe', 'pipe', 'pipe'] }
  );
  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += d.toString();
  });
  child.stdin.end(script);

  const deadline = Date.now() + 5_000;
  let held = false;
  while (Date.now() < deadline) {
    const cnt = Number(
      psql(
        `SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%${tag}%' AND query NOT LIKE '%pg_stat_activity%';`
      )
    );
    if (cnt >= 1) {
      held = true;
      break;
    }
    if (child.exitCode !== null) {
      throw new Error(`lock holder exited early (${child.exitCode}): ${stderr}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  if (!held) {
    child.kill('SIGKILL');
    throw new Error(`timed out waiting for lock holder (${tag}): ${stderr}`);
  }

  return {
    release: async () => {
      psql(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%${tag}%' AND query NOT LIKE '%pg_stat_activity%';`
      );
      await new Promise<void>((done) => {
        if (child.exitCode !== null) return done();
        child.once('close', () => done());
        setTimeout(() => {
          child.kill('SIGKILL');
          done();
        }, 1500);
      });
    },
  };
}

function extractBootstrapObject(bootstrap: string, headerPrefix: string): string {
  const start = bootstrap.indexOf(headerPrefix);
  if (start < 0) throw new Error(`Bootstrap definition not found: ${headerPrefix}`);
  // Match until the matching pg_dump `ALTER FUNCTION ... OWNER TO postgres;` or next `--\n-- Name:` block
  const nextBlock = bootstrap.indexOf('\n--\n-- Name:', start + headerPrefix.length);
  if (nextBlock < 0) throw new Error(`Bootstrap block terminator not found for: ${headerPrefix}`);
  return bootstrap.slice(start, nextBlock);
}

function extractBootstrapAcl(bootstrap: string, sig: string): string {
  const lines: string[] = [];
  const re = new RegExp(
    `^(?:REVOKE|GRANT) [^\\n]*ON FUNCTION ${sig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\n]*;$`,
    'gm'
  );
  for (const m of bootstrap.matchAll(re)) lines.push(m[0]);
  return lines.join('\n');
}

function extractSlice(sql: string, startNeedle: string, endNeedle: string): string {
  const s = sql.indexOf(startNeedle);
  if (s < 0) throw new Error(`Start needle not found: ${startNeedle}`);
  const e = sql.indexOf(endNeedle, s + startNeedle.length);
  if (e < 0) throw new Error(`End needle not found: ${endNeedle}`);
  return sql.slice(s, e + endNeedle.length);
}

const describePg = PG_BIN && existsSync(BOOTSTRAP_PATH) ? describe : describe.skip;

describePg('Wave 7C native PostgreSQL 17 empty-schema rehearsal & behavioral proof', () => {
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'wave7c-pg-'));
    socketDir = scratchPostgresSocket();
    const pgdata = join(scratch, 'pgdata');
    const logFile = join(scratch, 'postgres.log');
    execFileSync(
      `${PG_BIN}/initdb`,
      ['-D', pgdata, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'],
      { env, stdio: 'pipe' }
    );
    showServerLogWhenStartFails(logFile, () =>
      execFileSync(
        `${PG_BIN}/pg_ctl`,
        ['-D', pgdata, '-l', logFile, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
        { env, stdio: 'pipe' }
      )
    );
    started = true;

    // 1. Create schemas, roles, tables (including pre-existing stricter reloptions),
    //    views, and helper functions matching production contracts.
    psql(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN;
      CREATE SCHEMA smarter_private;
      CREATE SCHEMA extensions;
      CREATE SCHEMA auth;
      CREATE SCHEMA cron;

      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user::text);
      $$;

      -- pg_cron catalog & alter_job stub
      CREATE TABLE cron.job (
        jobid bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        schedule text NOT NULL,
        command text NOT NULL,
        nodename text DEFAULT 'localhost',
        nodeport integer DEFAULT 5432,
        database text DEFAULT 'postgres',
        username text DEFAULT 'postgres',
        active boolean DEFAULT true NOT NULL,
        jobname text UNIQUE
      );
      CREATE TABLE cron.job_run_details (
        jobid bigint,
        runid bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        job_pid integer,
        database text,
        username text,
        command text,
        status text,
        return_message text,
        start_time timestamptz,
        end_time timestamptz
      );
      CREATE FUNCTION cron.alter_job(
        job_id bigint,
        schedule text DEFAULT NULL,
        command text DEFAULT NULL,
        database text DEFAULT NULL,
        username text DEFAULT NULL,
        active boolean DEFAULT NULL
      ) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE cron.job j
           SET schedule = COALESCE(alter_job.schedule, j.schedule),
               command  = COALESCE(alter_job.command, j.command),
               database = COALESCE(alter_job.database, j.database),
               username = COALESCE(alter_job.username, j.username),
               active   = COALESCE(alter_job.active, j.active)
         WHERE j.jobid = alter_job.job_id;
      END $$;

      -- Core public & smarter_private tables for all 15 indexes, 13 reloptions, and 19 functions
      CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text);
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        username text,
        is_horse boolean DEFAULT false
      );
      CREATE TABLE public.club_members (
        club_id uuid NOT NULL,
        user_id uuid NOT NULL,
        is_active boolean DEFAULT true,
        membership_lifecycle_status text DEFAULT 'active',
        status text DEFAULT 'active',
        PRIMARY KEY (club_id, user_id)
      );
      CREATE TABLE public.tables (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        club_id uuid,
        union_id uuid,
        tournament_id uuid,
        cluster_id uuid,
        role text,
        main_index integer,
        lifecycle text,
        status text DEFAULT 'waiting',
        is_deleted boolean DEFAULT false,
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.cash_cluster_events (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        game_id uuid,
        kind text,
        at timestamptz DEFAULT now()
      );
      CREATE INDEX cash_cluster_events_by_game ON public.cash_cluster_events (game_id, at DESC);
      CREATE TABLE public.cash_seat_moves (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        game_id uuid,
        player_id uuid,
        to_table_id uuid,
        swap_move_id uuid,
        state text,
        expires_at timestamptz,
        executed_at timestamptz
      );
      CREATE TABLE public.table_waitlist (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        table_id uuid,
        status text,
        hold_expires_at timestamptz
      );
      CREATE TABLE public.table_pending_addons (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        table_id uuid,
        user_id uuid,
        created_at timestamptz DEFAULT now(),
        resolved_at timestamptz
      );
      CREATE TABLE public.table_seats (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        table_id uuid,
        user_id uuid,
        seat_number integer,
        stack numeric DEFAULT 0,
        leave_pending boolean DEFAULT false,
        is_sitting_out boolean DEFAULT false,
        left_at timestamptz
      );
      CREATE TABLE public.tournaments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        club_id uuid,
        name text,
        status text,
        variant text,
        tournament_type text,
        format_contract text,
        table_size integer,
        max_players integer,
        buy_in_amount numeric DEFAULT 0,
        spin_multiplier numeric,
        prize_pool numeric DEFAULT 0,
        guaranteed_prize numeric DEFAULT 0,
        bounty_pool numeric DEFAULT 0,
        bounty_pool_paid numeric DEFAULT 0,
        satellite_seats integer DEFAULT 0,
        started_at timestamptz,
        ended_at timestamptz
      );
      CREATE TABLE public.tournament_players (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tournament_id uuid,
        user_id uuid,
        table_id uuid,
        seat_number integer,
        status text,
        "position" integer,
        prize numeric DEFAULT 0
      );
      CREATE TABLE public.tournament_obligations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tournament_id uuid,
        user_id uuid,
        amount_owed numeric DEFAULT 0,
        amount_paid numeric DEFAULT 0,
        terminal_closed_at timestamptz
      );
      CREATE TABLE public.tournament_bounty_obligations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tournament_id uuid,
        state text
      );
      CREATE TABLE public.tournament_escrow (
        tournament_id uuid PRIMARY KEY,
        prize_balance numeric,
        closed_at timestamptz
      );
      CREATE TABLE public.tournament_terminal_settlements (tournament_id uuid PRIMARY KEY);
      CREATE TABLE public.tournament_cancellation_receipts (tournament_id uuid PRIMARY KEY);
      CREATE TABLE public.tournament_knockout_candidates (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        hand_id uuid,
        state text
      );
      CREATE TABLE public.tournament_manager_wakes (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        tournament_id uuid NOT NULL,
        reason text NOT NULL,
        generation bigint DEFAULT 1 NOT NULL,
        created_at timestamptz DEFAULT clock_timestamp() NOT NULL,
        consumed_at timestamptz
      );
      CREATE TABLE public.tournament_capacity_table_receipts (
        table_id uuid NOT NULL,
        tournament_id uuid NOT NULL,
        manager_wake_id bigint NOT NULL REFERENCES public.tournament_manager_wakes(id) ON DELETE RESTRICT,
        created_at timestamptz DEFAULT clock_timestamp() NOT NULL,
        manager_admitted_at timestamptz,
        updated_at timestamptz DEFAULT clock_timestamp() NOT NULL
      );
      CREATE TABLE public.spin_reserve_ledger (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        club_id uuid,
        tournament_id uuid,
        kind text NOT NULL,
        amount numeric NOT NULL,
        created_at timestamptz DEFAULT now() NOT NULL
      );
      CREATE TABLE public.wallet_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid,
        related_entity_id uuid,
        type text,
        category text,
        amount numeric NOT NULL,
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.financial_alerts (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        severity text,
        source text,
        message text,
        context jsonb DEFAULT '{}'::jsonb,
        resolved boolean DEFAULT false,
        resolved_at timestamptz,
        resolution text,
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.hand_history (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        table_id uuid,
        tournament_id uuid,
        hand_number integer DEFAULT 1,
        game_variant text DEFAULT 'nlh',
        bomb_pot text,
        players jsonb DEFAULT '[]'::jsonb,
        actions jsonb DEFAULT '[]'::jsonb,
        has_human boolean DEFAULT false,
        reported boolean DEFAULT false,
        created_at timestamptz DEFAULT now() NOT NULL
      );
      CREATE TABLE public.hand_atomic_commits (
        hand_id uuid PRIMARY KEY,
        table_id uuid,
        hand_number integer,
        post_commit_completed_at timestamptz,
        post_commit_result jsonb
      );
      CREATE TABLE public.hand_history_retention_policy (
        id integer PRIMARY KEY DEFAULT 1,
        horse_retention_days integer DEFAULT 8
      );
      CREATE TABLE smarter_private.hand_history_prune_cursor (
        singleton boolean PRIMARY KEY DEFAULT true,
        resume_after timestamptz,
        resume_id uuid,
        pass_started_at timestamptz,
        updated_at timestamptz
      );
      CREATE TABLE smarter_private.hand_submissions (
        table_id uuid,
        hand_number integer,
        request jsonb
      );
      CREATE TABLE smarter_private.original_inventory_restoration_cases (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        source_refs jsonb DEFAULT '[]'::jsonb
      );
      CREATE TABLE smarter_private.tournament_abort_hand_dispositions (
        table_id uuid PRIMARY KEY
      );
      CREATE TABLE public.poker_diamond_jackpot_hits (
        table_id uuid,
        hand_number integer,
        paid boolean
      );
      CREATE TABLE public.bbj_payouts (
        table_id uuid,
        hand_number integer
      );
      CREATE TABLE public.player_stats (
        user_id uuid NOT NULL,
        club_id uuid NOT NULL,
        hands_played integer DEFAULT 0,
        vpip numeric DEFAULT 0,
        pfr numeric DEFAULT 0,
        updated_at timestamptz DEFAULT now(),
        PRIMARY KEY (user_id, club_id)
      );
      CREATE TABLE public.ca_hand_facts (
        hand_id uuid NOT NULL,
        user_id uuid NOT NULL,
        game_variant text,
        net_bb numeric DEFAULT 0,
        ev_net_bb numeric,
        PRIMARY KEY (hand_id, user_id)
      ) WITH (
        autovacuum_freeze_max_age = 126000000,
        autovacuum_vacuum_scale_factor = 0.01,
        autovacuum_vacuum_threshold = 50000
      );

      -- Autovacuum / fillfactor target tables (with existing stricter reloptions faithfully recreated)
      CREATE TABLE smarter_private.horse_adaptive_statistics (id bigint PRIMARY KEY);
      CREATE TABLE public.horse_commitment_reviews (id bigint PRIMARY KEY);
      CREATE TABLE smarter_private.cash_hand_chair_clubs (id bigint PRIMARY KEY);
      CREATE TABLE public.horse_upgrade_evidence_daily (id bigint PRIMARY KEY) WITH (fillfactor = 85);
      CREATE TABLE public.horse_observation_discovery_members (id bigint PRIMARY KEY);
      CREATE TABLE public.cash_player_session (id bigint PRIMARY KEY);
      CREATE TABLE smarter_private.hand_continuations (id bigint PRIMARY KEY);
      CREATE TABLE smarter_private.f06_hand_permits (
        table_id uuid,
        hand_number integer,
        state text
      ) WITH (
        autovacuum_enabled = true,
        autovacuum_analyze_scale_factor = 0.0,
        autovacuum_analyze_threshold = 5000,
        autovacuum_vacuum_scale_factor = 0.0,
        autovacuum_vacuum_threshold = 5000
      );
      CREATE TABLE public.hand_state_snapshots (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        table_id uuid,
        hand_number integer,
        created_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now()
      ) WITH (
        autovacuum_vacuum_scale_factor = 0.02,
        autovacuum_analyze_scale_factor = 0.01,
        autovacuum_vacuum_cost_delay = 2,
        autovacuum_vacuum_cost_limit = 2000,
        autovacuum_vacuum_threshold = 5000,
        autovacuum_analyze_threshold = 5000,
        autovacuum_vacuum_insert_threshold = 10000,
        autovacuum_vacuum_insert_scale_factor = 0.0
      );
      CREATE TABLE public.hand_projection_outbox (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        hand_id uuid
      );
      CREATE TABLE public.player_position_stats (id bigint PRIMARY KEY) WITH (
        autovacuum_vacuum_scale_factor = 0.02,
        autovacuum_analyze_scale_factor = 0.01,
        autovacuum_vacuum_cost_delay = 2,
        autovacuum_vacuum_cost_limit = 1000
      );
      CREATE TABLE public.ca_hand_player_stat (id bigint PRIMARY KEY) WITH (
        autovacuum_enabled = true,
        autovacuum_vacuum_scale_factor = 0.0,
        autovacuum_vacuum_threshold = 20000,
        autovacuum_analyze_scale_factor = 0.0,
        autovacuum_analyze_threshold = 20000,
        autovacuum_vacuum_cost_delay = 2,
        autovacuum_vacuum_cost_limit = 2000
      );
      CREATE TABLE smarter_private.snapshot_retention_scan (
        singleton boolean PRIMARY KEY DEFAULT true,
        through_at timestamptz DEFAULT '-infinity',
        after_id uuid DEFAULT '00000000-0000-0000-0000-000000000000',
        examined bigint DEFAULT 0,
        updated_at timestamptz DEFAULT now()
      );
      CREATE TABLE smarter_private.horse_adaptive_disposal_certificates (
        table_id uuid,
        hand_number integer
      );
      CREATE TABLE public.ca_horse_fleet_heartbeat (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        beat_at timestamptz DEFAULT now()
      );

      -- Watchers, guard declarations, incidents, floor hold
      CREATE TABLE public.ca_guard_defs (
        proname text PRIMARY KEY,
        def_hash text NOT NULL,
        declared_ref text,
        declared_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.ca_guard_def_history (
        proname text NOT NULL,
        def_hash text NOT NULL,
        def_text text,
        PRIMARY KEY (proname, def_hash)
      );
      CREATE TABLE public.ca_guard_inventory (
        kind text,
        object_a text,
        active boolean DEFAULT true
      );
      CREATE TABLE public.ca_detector_runs (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        detector text,
        detail jsonb,
        ran_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.ca_detector_registry (
        source text PRIMARY KEY,
        status text DEFAULT 'active',
        sla_hours numeric DEFAULT 24,
        auto_resolve_hours integer
      );
      CREATE TABLE public.ca_drift_incidents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        source text NOT NULL,
        severity text NOT NULL,
        status text DEFAULT 'open' NOT NULL,
        dedupe_key text,
        occurrences integer DEFAULT 1,
        detected_at timestamptz DEFAULT now() NOT NULL,
        last_seen_at timestamptz,
        resolved_at timestamptz,
        closure_basis text,
        resolution text,
        root_cause text,
        correction_ref text,
        escalation_level integer DEFAULT 0 NOT NULL,
        past_target boolean DEFAULT false NOT NULL,
        summary text,
        detail jsonb
      );
      CREATE TABLE public.ca_incident_events (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        incident_id uuid NOT NULL,
        kind text NOT NULL,
        actor_label text,
        detail jsonb,
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE smarter_private.ca_engine_crash_watch_state (
        watch_key text PRIMARY KEY,
        last_run_at timestamptz,
        silent_event_key text
      );
      CREATE TABLE public.operational_alert_events (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        source text,
        dedupe_key text,
        alertname text,
        state text,
        severity text,
        payload jsonb,
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.ca_operator_floor_hold (
        id boolean PRIMARY KEY DEFAULT true,
        operation_id uuid,
        mode text,
        held_since timestamptz,
        expires_at timestamptz,
        reason text
      );
      CREATE TABLE public.ca_engine_operator_commands (
        id uuid PRIMARY KEY,
        actor_id uuid,
        domain text,
        action text,
        reason text,
        status text,
        result jsonb,
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.ca_launch_operator_scopes (
        operation_id uuid PRIMARY KEY,
        actor_id uuid,
        club_ids uuid[]
      );
      CREATE TABLE public.ca_operator_table_closes (
        table_id uuid NOT NULL,
        operation_id uuid NOT NULL,
        actor_id uuid NOT NULL,
        status text NOT NULL,
        PRIMARY KEY (table_id, operation_id)
      );
      CREATE TABLE public.ca_operator_floor_hold_releases (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        park_operation_id uuid,
        resume_operation_id uuid,
        actor_id uuid,
        mode text,
        scoped boolean,
        held_since timestamptz,
        expires_at timestamptz,
        reason text,
        receipts_written integer,
        closes_pending integer,
        released_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.ca_launch_floor_resume_receipts (
        table_id uuid NOT NULL,
        close_operation_id uuid NOT NULL,
        park_operation_id uuid,
        resume_operation_id uuid,
        actor_id uuid,
        PRIMARY KEY (table_id, close_operation_id)
      );

      -- Promo integrity tables
      CREATE TABLE public.ca_promo_play_through_settings (
        id boolean PRIMARY KEY DEFAULT true,
        enforced_from timestamptz NOT NULL
      );
      CREATE TABLE public.ca_promo_integrity_hand_receipts (
        hand_id uuid PRIMARY KEY,
        request jsonb
      );
      CREATE TABLE public.ca_promo_integrity_cases (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        hand_id uuid,
        source_club_id uuid,
        source_user_id uuid,
        club_id uuid,
        recipient_id uuid,
        amount numeric,
        evidence jsonb
      );
      CREATE TABLE public.ca_promo_integrity_custody (
        case_id uuid NOT NULL,
        club_id uuid NOT NULL,
        user_id uuid NOT NULL,
        kind text NOT NULL,
        entity_id uuid NOT NULL,
        amount numeric NOT NULL
      );
      CREATE INDEX ca_promo_integrity_place
        ON public.ca_promo_integrity_custody (kind, entity_id) WHERE amount > 0;
      CREATE TABLE public.ca_promo_integrity_releases (
        case_id uuid PRIMARY KEY
      );
      CREATE TABLE public.ca_promo_cash_hand_funding (
        hand_id uuid,
        club_id uuid,
        user_id uuid,
        principal_before numeric DEFAULT 0,
        principal_lost numeric DEFAULT 0
      );
      CREATE TABLE public.ca_promo_profit_cash_positions (
        hand_id uuid,
        profit_before numeric DEFAULT 0
      );
      CREATE TABLE public.ca_promo_profit_cash_loss_slices (
        hand_id uuid,
        club_id uuid,
        user_id uuid,
        grant_id uuid,
        profit_before numeric DEFAULT 0,
        overlap_before numeric DEFAULT 0,
        profit_lost numeric DEFAULT 0,
        overlap_lost numeric DEFAULT 0
      );
      CREATE TABLE public.ca_promo_integrity_source_grants (
        hand_id uuid,
        club_id uuid,
        user_id uuid,
        grant_id uuid
      );
      CREATE TABLE public.ca_promo_integrity_hand_funding (
        hand_id uuid,
        club_id uuid,
        user_id uuid,
        entity_id uuid,
        investment numeric,
        held_investment numeric,
        held_before numeric,
        held_lost numeric
      );
      CREATE TABLE public.cash_hand_provenance_receipts (
        hand_id uuid PRIMARY KEY,
        status text,
        all_players_included boolean,
        funding_provenance_complete boolean,
        participants jsonb
      );

      -- Messenger & accounting conversation tables (linked_entity_id is text in production!)
      CREATE TABLE public.social_pages (
        id uuid PRIMARY KEY,
        linked_entity_type text,
        linked_entity_id text
      );
      CREATE TABLE public.social_conversations (
        id uuid PRIMARY KEY,
        is_request boolean DEFAULT false,
        request_sender_id uuid
      );
      CREATE TABLE public.social_conversation_participants (
        conversation_id uuid NOT NULL,
        user_id uuid NOT NULL,
        context_entity_id uuid,
        PRIMARY KEY (conversation_id, user_id)
      );
      CREATE TABLE public.social_messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id uuid NOT NULL,
        sender_id uuid,
        message_type text DEFAULT 'text',
        content text,
        media_metadata jsonb DEFAULT '{}'::jsonb,
        is_deleted boolean DEFAULT false,
        created_at timestamptz DEFAULT now() NOT NULL
      );
      CREATE TABLE public.accounting_conversations (
        conversation_id uuid PRIMARY KEY,
        scope_id uuid,
        issuer_type text,
        issuer_id uuid,
        sender_id uuid,
        recipient_id uuid,
        last_discussion_at timestamptz
      );
      CREATE TABLE public.accounting_invoice_deliveries (
        message_id uuid PRIMARY KEY,
        invoice_id uuid,
        recipient_id uuid,
        delivery_mode text DEFAULT 'immediate'
      );
      CREATE TABLE public.messenger_hidden_messages (
        user_id uuid NOT NULL,
        message_id uuid NOT NULL,
        PRIMARY KEY (user_id, message_id)
      );
      CREATE TABLE smarter_private.weekly_agent_statements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        agent_user_id uuid NOT NULL,
        message_id uuid NOT NULL
      );
      CREATE TABLE public.messenger_conversation_state (
        user_id uuid NOT NULL,
        conversation_id uuid NOT NULL,
        revision integer DEFAULT 1,
        PRIMARY KEY (user_id, conversation_id)
      );
      CREATE TABLE public.messenger_saved_messages (
        user_id uuid NOT NULL,
        conversation_id uuid NOT NULL,
        message_id uuid NOT NULL,
        revision integer DEFAULT 1,
        is_saved boolean DEFAULT true,
        created_at timestamptz DEFAULT now(),
        PRIMARY KEY (user_id, message_id)
      );
      CREATE TABLE public.chip_ledger (
        id uuid PRIMARY KEY,
        club_id uuid,
        union_id uuid,
        category text,
        from_type text,
        from_entity_id uuid,
        to_type text,
        to_entity_id uuid
      );
      CREATE TABLE public.settlement_invoices (
        id uuid PRIMARY KEY,
        invoice_type text,
        source_ledger_id uuid,
        club_id uuid,
        from_entity_type text,
        from_entity_id text,
        to_entity_type text,
        to_entity_id text
      );
      CREATE TABLE public.accounting_correction_documents (
        invoice_id uuid,
        source_ledger_id uuid,
        audience_user_ids uuid[]
      );
      -- Call counter table for proving legacy_identity short-circuiting!
      CREATE TABLE public._test_legacy_calls (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        message_id uuid NOT NULL
      );

      -- Minimal faithful helper stubs needed by the tested functions
      CREATE FUNCTION public.fn_ca_guard_watchlist() RETURNS text[] LANGUAGE sql STABLE AS $$
        SELECT ARRAY['fn_ca_cron_failure_watch','fn_ca_incident_escalation_tick'];
      $$;
      CREATE FUNCTION public.fn_ca_launch_accounting_accepts(p_club uuid, p_at timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT true;
      $$;
      CREATE FUNCTION public.fn_ca_guarantee_place_floor(p_t uuid, p_pool numeric, p_guar numeric, p_bounty numeric) RETURNS numeric LANGUAGE sql STABLE AS $$
        SELECT GREATEST(COALESCE(p_pool, 0), COALESCE(p_guar, 0));
      $$;
      CREATE FUNCTION public.fn_cron_failing_jobs() RETURNS TABLE(jobname text, is_guard boolean, failed_in_a_row int, failing_since timestamptz, failed_of_last_20 int, last_success timestamptz, last_error text) LANGUAGE sql STABLE AS $$
        SELECT NULL::text, false, 0, NULL::timestamptz, 0, NULL::timestamptz, NULL::text WHERE false;
      $$;
      CREATE FUNCTION public.fn_ca_ledger_invariant_refusal_watch() RETURNS integer LANGUAGE sql STABLE AS $$ SELECT 0; $$;
      CREATE FUNCTION public.fn_ca_raise_drift_incident(
        p_source text, p_scope text, p_sev text, p_dedupe text, p_amt numeric,
        p_a text, p_b text, p_cat text, p_tbl text,
        p_1 text, p_2 text, p_3 text, p_4 text, p_5 text, p_6 text, p_7 text, p_8 text, p_9 text,
        p_summary text, p_ref text, p_detail jsonb
      ) RETURNS uuid LANGUAGE plpgsql AS $$
      DECLARE v_id uuid := gen_random_uuid();
      BEGIN
        INSERT INTO public.ca_drift_incidents (id, source, severity, dedupe_key, summary, detail)
        VALUES (v_id, p_source, p_sev, p_dedupe, p_summary, p_detail);
        RETURN v_id;
      END $$;
      CREATE FUNCTION smarter_private.ca_engine_crash_chicago(p_at timestamptz) RETURNS text LANGUAGE sql IMMUTABLE AS $$
        SELECT COALESCE(p_at::text, 'never');
      $$;
      CREATE FUNCTION public.fn_record_operational_alert(p_src text, p_key text, p_name text, p_state text, p_sev text, p_payload jsonb) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO public.operational_alert_events (source, dedupe_key, alertname, state, severity, payload)
        VALUES (p_src, p_key, p_name, p_state, p_sev, p_payload);
      END $$;
      CREATE FUNCTION public.fn_ca_operator_floor_hold_page_after() RETURNS interval LANGUAGE sql IMMUTABLE AS $$ SELECT interval '15 minutes'; $$;
      CREATE FUNCTION public.fn_ca_operator_floor_hold_open_alert(p_op uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
        SELECT id FROM public.financial_alerts WHERE source = 'fn_ca_operator_floor_hold_watchdog' AND NOT resolved AND context->>'operation_id' = p_op::text LIMIT 1;
      $$;
      CREATE FUNCTION public.fn_log_admin_action(uuid, text, text, text, jsonb, jsonb, text, text, text, text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;
      CREATE FUNCTION smarter_private.horse_snapshot_disposable(p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;
      CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;
      CREATE FUNCTION smarter_private.horse_cash_retention_accounting_ready(p_t uuid, p_h integer) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;
      CREATE FUNCTION smarter_private.f06_hand_cards_unresolved(p_t uuid, p_h bigint) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;
      CREATE FUNCTION smarter_private.f06_movement_boundary_retained(p_t uuid, p_h bigint) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;
      CREATE FUNCTION smarter_private.hand_submission_retention_disposal(p_ids uuid[], p_note text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;
      CREATE FUNCTION smarter_private.compact_horse_settlement_keys(p_ids uuid[]) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;
      CREATE FUNCTION smarter_private.compact_horse_cash_play_contents(p_ids uuid[]) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;
      CREATE FUNCTION smarter_private.archive_pruned_hand_index(p_ids uuid[]) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;
      CREATE FUNCTION public.fn_ca_promo_locked_at(p_club uuid, p_user uuid, p_kind text, p_place uuid) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0::numeric; $$;
      CREATE FUNCTION public.fn_ca_promo_integrity_move(p_club uuid, p_user uuid, p_from_kind text, p_from_place uuid, p_to_kind text, p_to_place uuid, p_amt numeric, p_to_club uuid DEFAULT NULL, p_to_user uuid DEFAULT NULL) RETURNS numeric LANGUAGE plpgsql AS $$
      BEGIN
        IF p_amt > 0 AND p_to_kind IS NOT NULL AND p_to_place IS NOT NULL THEN
          INSERT INTO public.ca_promo_integrity_custody (case_id, club_id, user_id, kind, entity_id, amount)
          SELECT c.case_id, COALESCE(p_to_club, p_club), COALESCE(p_to_user, p_user), p_to_kind, p_to_place, p_amt
            FROM public.ca_promo_integrity_custody c
           WHERE c.club_id = p_club AND c.user_id = p_user AND c.kind = p_from_kind AND c.entity_id = p_from_place
           LIMIT 1;
        END IF;
        RETURN 0;
      END $$;
      CREATE FUNCTION public.fn_ca_promo_profit_retire_cash(p_hand uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;
      CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT auth.role() IN ('postgres', 'service_role');
      $$;
      CREATE FUNCTION public.fn_messenger_continuity_state(s public.messenger_conversation_state) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
        SELECT jsonb_build_object('revision', COALESCE(s.revision, 0));
      $$;
      CREATE FUNCTION public.fn_messenger_continuity_visible(p_user uuid, p_conv uuid) RETURNS TABLE(id uuid) LANGUAGE sql STABLE AS $$
        SELECT m.id FROM public.social_messages m WHERE m.conversation_id = p_conv AND NOT COALESCE(m.is_deleted, false);
      $$;
      -- Instrumented test visibility/legacy-identity stubs (matches real mutual exclusivity!)
      CREATE FUNCTION public.fn_messenger_message_visible_to(p_msg uuid, p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT EXISTS (
          SELECT 1 FROM public.social_messages m
          LEFT JOIN public.accounting_invoice_deliveries d ON d.message_id = m.id
          WHERE m.id = p_msg
            AND NOT COALESCE(m.is_deleted, false)
            AND COALESCE(d.delivery_mode, 'immediate') <> 'weekly_detail'
            AND (d.recipient_id IS NULL OR d.recipient_id = p_user)
            AND COALESCE(m.media_metadata->>'unverified_legacy', 'false') <> 'true'
        );
      $$;
      CREATE FUNCTION public.fn_accounting_correction_legacy_identity(p_msg uuid, p_user uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE AS $$
      BEGIN
        INSERT INTO public._test_legacy_calls (message_id) VALUES (p_msg);
        IF EXISTS (
          SELECT 1 FROM public.social_messages m
          JOIN public.accounting_invoice_deliveries d ON d.message_id = m.id
          WHERE m.id = p_msg AND d.recipient_id = p_user AND d.delivery_mode = 'immediate'
            AND m.message_type = 'invoice'
            AND COALESCE(m.media_metadata->>'unverified_legacy', 'false') = 'true'
        ) THEN
          RETURN jsonb_build_object('correction_unverified', true);
        END IF;
        RETURN NULL;
      END $$;
    `);

    // 2. Load exact production pre-images of all 18 functions + v_spin_unpaid_settlements
    //    + fn_ca_declare_guard_redefinition + fn_ca_launch_cash_close_resumed + fn_messenger_private_accounting_threads
    const bootstrap = readFileSync(BOOTSTRAP_PATH, 'utf8');
    const bootstrapHeaders: Array<[string, string | null]> = [
      ['CREATE VIEW public.v_spin_unpaid_settlements ', null],
      ['CREATE FUNCTION public.fn_ca_declare_guard_redefinition(', null],
      ['CREATE FUNCTION public.fn_ca_launch_cash_close_resumed(', null],
      [
        'CREATE FUNCTION public.fn_messenger_private_accounting_threads(',
        'public.fn_messenger_private_accounting_threads(p_user_id uuid, p_conversation_ids uuid[])',
      ],
      [
        'CREATE FUNCTION smarter_private.weekly_union_books_due()',
        'smarter_private.weekly_union_books_due()',
      ],
      [
        'CREATE FUNCTION public.fn_union_settlement_cascade_due()',
        'public.fn_union_settlement_cascade_due()',
      ],
      [
        'CREATE FUNCTION public.fn_ca_horse_exposure_watch(',
        'public.fn_ca_horse_exposure_watch(p_at timestamp with time zone, p_write boolean)',
      ],
      [
        'CREATE FUNCTION public.fn_ca_free_buy_funding_watch()',
        'public.fn_ca_free_buy_funding_watch()',
      ],
      [
        'CREATE FUNCTION public.fn_spin_unpaid_check(',
        'public.fn_spin_unpaid_check(p_since_days integer)',
      ],
      [
        'CREATE FUNCTION public.fn_ca_prize_overpay_unexplained(',
        'public.fn_ca_prize_overpay_unexplained(p_window interval)',
      ],
      [
        'CREATE FUNCTION public.fn_refresh_player_stats(',
        'public.fn_refresh_player_stats(p_since timestamp with time zone)',
      ],
      [
        'CREATE FUNCTION smarter_private.fn_ca_horse_exposure_hands(',
        'smarter_private.fn_ca_horse_exposure_hands(p_at timestamp with time zone, p_per integer)',
      ],
      ['CREATE FUNCTION public.fn_ca_cron_failure_watch()', 'public.fn_ca_cron_failure_watch()'],
      [
        'CREATE FUNCTION public.fn_ca_engine_crash_watch_selfcheck()',
        'public.fn_ca_engine_crash_watch_selfcheck()',
      ],
      [
        'CREATE FUNCTION public.fn_ca_incident_escalation_tick()',
        'public.fn_ca_incident_escalation_tick()',
      ],
      [
        'CREATE FUNCTION public.fn_ca_operator_floor_hold_watchdog()',
        'public.fn_ca_operator_floor_hold_watchdog()',
      ],
      [
        'CREATE FUNCTION public.sp_prune_hand_state_snapshots(',
        'public.sp_prune_hand_state_snapshots(p_batch integer)',
      ],
      [
        'CREATE FUNCTION public.sp_prune_hand_history(',
        'public.sp_prune_hand_history(p_batch integer)',
      ],
      [
        'CREATE FUNCTION public.fn_messenger_accounting_threads(',
        'public.fn_messenger_accounting_threads(p_user_id uuid, p_conversation_ids uuid[])',
      ],
      [
        'CREATE FUNCTION public.fn_messenger_continuity_read(',
        'public.fn_messenger_continuity_read(p_user_id uuid, p_conversation_ids uuid[], p_before timestamp with time zone, p_before_id uuid)',
      ],
      [
        'CREATE FUNCTION public.fn_ca_promo_integrity_accept_hand(',
        'public.fn_ca_promo_integrity_accept_hand(p_hand uuid, p_table uuid, p_stacks jsonb, p_facts jsonb, p_places jsonb, p_bank_fee numeric)',
      ],
    ];

    const preimageParts = ['SET check_function_bodies = false;'];
    for (const [hdr, aclSig] of bootstrapHeaders) {
      preimageParts.push(extractBootstrapObject(bootstrap, hdr));
      if (aclSig) {
        const acl = extractBootstrapAcl(bootstrap, aclSig);
        if (acl) preimageParts.push(acl);
      }
    }

    // Apply exact post-20261203 overrides that produce the current live pre-image MD5s
    const m20261206 = readFileSync(
      join(
        ROOT,
        'supabase/migrations/20261206200500_ops_telemetry_retention_hot_reloptions_and_floor_rpc.sql'
      ),
      'utf8'
    );
    preimageParts.push(
      extractSlice(
        m20261206,
        'CREATE OR REPLACE FUNCTION public.fn_ca_prune_operational_telemetry(',
        'END $function$;'
      )
    );
    preimageParts.push(
      'REVOKE ALL ON FUNCTION public.fn_ca_prune_operational_telemetry(interval, interval, integer) FROM PUBLIC, anon, authenticated, service_role;'
    );
    preimageParts.push(
      "ALTER FUNCTION smarter_private.weekly_union_books_due() SET work_mem = '64MB';"
    );
    preimageParts.push(
      "ALTER FUNCTION public.fn_spin_unpaid_check(integer) SET work_mem = '64MB';"
    );

    const m20261215a = readFileSync(
      join(
        ROOT,
        'supabase/migrations/20261215144500_optimize_horse_exploit_events_and_exposure_watch.sql'
      ),
      'utf8'
    );
    preimageParts.push(extractSlice(m20261215a, 'DO $patch_exposure$', '$patch_exposure$;'));

    const m20261215b = readFileSync(
      join(
        ROOT,
        'supabase/migrations/20261215160638_attention_watches_inventory_population_and_cashout_timeout.sql'
      ),
      'utf8'
    );
    preimageParts.push(
      extractSlice(
        m20261215b,
        'CREATE OR REPLACE FUNCTION public.fn_ca_free_buy_funding_watch()',
        'END $function$;'
      )
    );
    preimageParts.push(
      extractSlice(
        m20261215b,
        'CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_selfcheck()',
        'END\n$function$;'
      )
    );
    preimageParts.push('SET check_function_bodies = true;');
    psql(preimageParts.join('\n\n'));
  }, 60_000);

  afterAll(() => {
    if (started && scratch) {
      spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'pgdata'), '-m', 'immediate', 'stop'], {
        env,
        stdio: 'pipe',
      });
    }
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    if (socketDir) rmSync(socketDir, { recursive: true, force: true });
  });

  it('1. applies all three Wave 7C migrations verbatim on an EMPTY schema-only DB (0 rows in every table) and passes all @live-proof checks', () => {
    const split1 = splitConcurrentPreamble(MIG1_SQL);
    expect(split1.ok, split1.reason).toBe(true);
    expect(split1.indexes).toHaveLength(14);

    // Run each CONCURRENTLY statement outside any transaction block (exact production applier behavior)
    for (const idx of split1.indexes) {
      psql(idx.statement);
    }
    // Run Migration 1 BEGIN; ... COMMIT; verbatim (including verify_indexes, preimage, post, declare_guards, and all 8 unwound probes!)
    psql(split1.body);

    // Run Migration 2 BEGIN; ... COMMIT; verbatim (including preimage, post, and both unwound probes!)
    psql(MIG2_SQL);

    // Run Migration 3 (daily-maintenance invalid-stub cleanup) verbatim on empty DB where stub is absent
    psql(MIG3_SQL);

    // Prove Migration 3 fails closed when idx_cash_cluster_events_feeder_abandoned is VALID
    psql(
      `CREATE INDEX idx_cash_cluster_events_feeder_abandoned ON public.cash_cluster_events (game_id, at DESC) WHERE kind = 'feeder_abandoned';`
    );
    const refuseValid = psqlRaw(MIG3_SQL);
    expect(refuseValid.status).not.toBe(0);
    expect(refuseValid.stderr).toContain('refusing_to_drop_valid_index');

    // Clean up test-created valid index via DROP so empty DB stays clean
    psql(`DROP INDEX public.idx_cash_cluster_events_feeder_abandoned;`);

    // Execute all three migrations' -- @live-proof: assertions on the empty DB
    for (const [label, sql] of [
      ['Migration 1', MIG1_SQL],
      ['Migration 2', MIG2_SQL],
      ['Migration 3', MIG3_SQL],
    ] as const) {
      const proofs = declaredProofs(sql);
      expect(proofs.length, `${label} must declare @live-proof`).toBeGreaterThanOrEqual(1);
      for (const expr of proofs) {
        expect(psql(`SELECT (${expr})::boolean;`), `${label} @live-proof on empty DB`).toBe('t');
      }
    }

    // Verify watched guard declarations recorded both baselines cleanly
    const guards = psql(`SELECT proname FROM public.ca_guard_defs ORDER BY proname;`).split('\n');
    expect(guards).toEqual(['fn_ca_cron_failure_watch', 'fn_ca_incident_escalation_tick']);
  });

  it('2. verifies scoped work_mem, 13 reloptions (preserving stricter existing values), and cron batch-size command-only tuning', () => {
    // 4 work_mem functions
    expect(
      psql(
        `SELECT proconfig::text FROM pg_proc WHERE oid = 'smarter_private.weekly_union_books_due()'::regprocedure;`
      )
    ).toContain('work_mem=128MB');
    expect(
      psql(
        `SELECT proconfig::text FROM pg_proc WHERE oid = 'public.fn_union_settlement_cascade_due()'::regprocedure;`
      )
    ).toContain('work_mem=128MB');
    expect(
      psql(
        `SELECT proconfig::text FROM pg_proc WHERE oid = 'public.fn_ca_horse_exposure_watch(timestamp with time zone,boolean)'::regprocedure;`
      )
    ).toContain('work_mem=64MB');
    expect(
      psql(
        `SELECT proconfig::text FROM pg_proc WHERE oid = 'public.fn_ca_free_buy_funding_watch()'::regprocedure;`
      )
    ).toContain('work_mem=64MB');

    // Stricter existing reloptions preserved!
    const factsOpts = psql(
      `SELECT reloptions::text FROM pg_class WHERE oid = 'public.ca_hand_facts'::regclass;`
    );
    expect(factsOpts).toContain('autovacuum_vacuum_scale_factor=0.01');
    expect(factsOpts).toContain('autovacuum_freeze_max_age=126000000');
    expect(factsOpts).toContain('autovacuum_vacuum_insert_threshold=5000');

    const permitsOpts = psql(
      `SELECT reloptions::text FROM pg_class WHERE oid = 'smarter_private.f06_hand_permits'::regclass;`
    );
    expect(permitsOpts).toContain('autovacuum_vacuum_scale_factor=0.0');
    expect(permitsOpts).toContain('autovacuum_analyze_scale_factor=0.0');
    expect(permitsOpts).toContain('autovacuum_vacuum_insert_threshold=5000');

    const statOpts = psql(
      `SELECT reloptions::text FROM pg_class WHERE oid = 'public.ca_hand_player_stat'::regclass;`
    );
    expect(statOpts).toContain('fillfactor=80');
    expect(statOpts).toContain('autovacuum_vacuum_scale_factor=0.0');
    expect(statOpts).toContain('autovacuum_analyze_scale_factor=0.0');

    const evidenceOpts = psql(
      `SELECT reloptions::text FROM pg_class WHERE oid = 'public.horse_upgrade_evidence_daily'::regclass;`
    );
    expect(evidenceOpts).toContain('fillfactor=85');
    expect(evidenceOpts).toContain('autovacuum_vacuum_scale_factor=0.02');

    const contOpts = psql(
      `SELECT reloptions::text FROM pg_class WHERE oid = 'smarter_private.hand_continuations'::regclass;`
    );
    expect(contOpts).toContain('fillfactor=70');
    expect(contOpts).toContain('autovacuum_vacuum_cost_delay=0');

    // Seed pre-Wave-7C cron.job rows and replay DO $tune_cron_batches$
    psql(`
      INSERT INTO cron.job (jobname, schedule, command) VALUES
        ('ca-hand-fact-projection-receipts-retention', '1-56/5 * * * *',
         $c$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT public.fn_ca_prune_hand_fact_projection_receipts(1500);$c$),
        ('horse-dealt-hole-cards-prune', '6,16,26,36,46,56 * * * *',
         $c$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT smarter_private.prune_horse_dealt_hole_cards(5000);$c$),
        ('ca-horse-claim-due-minute', '1-59/2 * * * *',
         $c$SELECT public.fn_ca_horse_claim_due(500)$c$);
    `);
    psql(extractSlice(MIG1_SQL, 'DO $tune_cron_batches$', 'END $tune_cron_batches$;'));

    const rows = psql(`
      SELECT jobname || '|' || schedule || '|' || command
        FROM cron.job
       ORDER BY jobname;
    `).split('\n');
    expect(rows).toEqual([
      `ca-hand-fact-projection-receipts-retention|1-56/5 * * * *|SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT public.fn_ca_prune_hand_fact_projection_receipts(750);`,
      `ca-horse-claim-due-minute|1-59/2 * * * *|SELECT public.fn_ca_horse_claim_due(200)`,
      `horse-dealt-hole-cards-prune|6,16,26,36,46,56 * * * *|SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT smarter_private.prune_horse_dealt_hole_cards(2500);`,
    ]);
    // Re-check @live-proof with populated cron.job!
    for (const expr of declaredProofs(MIG1_SQL)) {
      expect(psql(`SELECT (${expr})::boolean;`)).toBe('t');
    }
  });

  it('3. fn_spin_unpaid_check matches v_spin_unpaid_settlements parity and skips out-of-window / properly paid spins', () => {
    psql(`
      INSERT INTO public.tournaments (id, club_id, name, status, variant, tournament_type, buy_in_amount, spin_multiplier, started_at, ended_at) VALUES
        ('10000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'Unpaid Spin', 'COMPLETED', 'spin', 'SPIN', 10, 5, now() - interval '2 hours', now() - interval '1 hour'),
        ('10000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'Paid Spin',   'COMPLETED', 'spin', 'SPIN', 10, 2, now() - interval '2 hours', now() - interval '1 hour'),
        ('10000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'Old Spin',    'COMPLETED', 'spin', 'SPIN', 10, 5, now() - interval '60 days', now() - interval '60 days');
      INSERT INTO public.spin_reserve_ledger (tournament_id, kind, amount, created_at) VALUES
        ('10000000-0000-4000-8000-000000000001', 'jackpot_draw', -50, now() - interval '2 hours'),
        ('10000000-0000-4000-8000-000000000002', 'jackpot_draw', -20, now() - interval '2 hours'),
        ('10000000-0000-4000-8000-000000000003', 'jackpot_draw', -50, now() - interval '60 days');
      INSERT INTO public.wallet_transactions (related_entity_id, type, category, amount) VALUES
        ('10000000-0000-4000-8000-000000000002', 'credit', 'prize', 20);
      INSERT INTO public.tournament_players (tournament_id, user_id, status, "position") VALUES
        ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'playing', NULL);
    `);

    const viewRows = Number(
      psql(
        `SELECT count(*) FROM public.v_spin_unpaid_settlements WHERE COALESCE(drawn_at, started_at) >= now() - interval '30 days';`
      )
    );
    expect(viewRows).toBe(1);

    const res = JSON.parse(psql(`SELECT public.fn_spin_unpaid_check(30)::text;`));
    expect(res.ok).toBe(true);
    expect(res.unpaid_count).toBe(1);
    expect(res.nobody_paid_count).toBe(1);
    expect(res.chips_at_risk).toBe(50);
    expect(res.alerts_raised).toBe(1);
    expect(res.tournament_ids).toEqual(['10000000-0000-4000-8000-000000000001']);

    const alertCtx = JSON.parse(
      psql(
        `SELECT context::text FROM public.financial_alerts WHERE source = 'fn_spin_unpaid_check' LIMIT 1;`
      )
    );
    expect(alertCtx.seat_shape).toBe('unranked_survivor');
    expect(alertCtx.unranked_seats).toBe(1);
  });

  it('4. fn_ca_prize_overpay_unexplained skips SPIN and satellite tournaments while flagging genuine MTT overpays', () => {
    psql(`
      INSERT INTO public.tournaments (id, name, status, tournament_type, prize_pool, guaranteed_prize, satellite_seats, ended_at) VALUES
        ('11000000-0000-4000-8000-000000000001', 'Overpaid MTT', 'COMPLETED', 'MTT',  100, 100, 0, now() - interval '1 hour'),
        ('11000000-0000-4000-8000-000000000002', 'Overpaid SPIN','COMPLETED', 'SPIN', 100, 100, 0, now() - interval '1 hour'),
        ('11000000-0000-4000-8000-000000000003', 'Satellite MTT','COMPLETED', 'MTT',  100, 100, 2, now() - interval '1 hour'),
        ('11000000-0000-4000-8000-000000000004', 'Exact MTT',    'COMPLETED', 'MTT',  100, 100, 0, now() - interval '1 hour');
      INSERT INTO public.wallet_transactions (related_entity_id, type, category, amount) VALUES
        ('11000000-0000-4000-8000-000000000001', 'credit', 'prize', 135),
        ('11000000-0000-4000-8000-000000000001', 'credit', 'refund', 50),
        ('11000000-0000-4000-8000-000000000002', 'credit', 'prize', 500),
        ('11000000-0000-4000-8000-000000000003', 'credit', 'prize', 250),
        ('11000000-0000-4000-8000-000000000004', 'credit', 'prize', 100);
    `);

    const rows = JSON.parse(
      psql(
        `SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text FROM public.fn_ca_prize_overpay_unexplained(interval '10 days') r;`
      )
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].tournament_id).toBe('11000000-0000-4000-8000-000000000001');
    expect(Number(rows[0].paid)).toBe(135);
    expect(Number(rows[0].excess)).toBe(35);
  });

  it('5. fn_refresh_player_stats computes VPIP/PFR in a single pass with zero temp tables, updates unlocked existing & new rows, and skips concurrently locked rows via SKIP LOCKED', async () => {
    const club = 'c1000000-0000-4000-8000-000000000001';
    const u1 = '21000000-0000-4000-8000-000000000001';
    const u2 = '21000000-0000-4000-8000-000000000002';
    const u3 = '21000000-0000-4000-8000-000000000003';
    const tbl = '31000000-0000-4000-8000-000000000001';
    psql(`
      INSERT INTO public.tables (id, club_id) VALUES ('${tbl}', '${club}');
      INSERT INTO public.player_stats (user_id, club_id, hands_played, vpip, pfr) VALUES
        ('${u1}', '${club}', 1, 0, 0),
        ('${u3}', '${club}', 1, 0, 0);
      INSERT INTO public.hand_history (table_id, players, actions, created_at) VALUES
        ('${tbl}', '[{"seat":1,"userId":"${u1}"},{"seat":2,"userId":"${u2}"},{"seat":3,"userId":"${u3}"}]'::jsonb,
         '[{"stage":"preflop","seat":1,"action":"raise"},{"stage":"preflop","seat":2,"action":"call"},{"stage":"preflop","seat":3,"action":"bet"}]'::jsonb, now() - interval '10 minutes'),
        ('${tbl}', '[{"seat":1,"userId":"${u1}"},{"seat":2,"userId":"${u2}"},{"seat":3,"userId":"${u3}"}]'::jsonb,
         '[{"stage":"preflop","seat":1,"action":"fold"},{"stage":"preflop","seat":2,"action":"fold"},{"stage":"preflop","seat":3,"action":"call"}]'::jsonb, now() - interval '5 minutes');
    `);

    // Hold FOR UPDATE lock on u1's player_stats row in a second connection
    const holder = await holdTransactionLock(
      `SELECT 1 FROM public.player_stats WHERE user_id = '${u1}' AND club_id = '${club}' FOR UPDATE;`
    );
    try {
      const res = JSON.parse(
        psql(`SELECT public.fn_refresh_player_stats(now() - interval '1 hour')::text;`)
      );
      expect(res.users).toBe(3);
      expect(res.hands_counted).toBe(6);
      // u2 (new row, unlocked) was inserted with 2 hands, 50% VPIP, 0% PFR
      expect(
        psql(
          `SELECT hands_played || '|' || vpip || '|' || pfr FROM public.player_stats WHERE user_id = '${u2}';`
        )
      ).toBe('2|50.00|0.00');
      // u3 (existing row, unlocked) was updated via v_locked_keys to 2 hands, 100% VPIP, 50% PFR
      expect(
        psql(
          `SELECT hands_played || '|' || vpip || '|' || pfr FROM public.player_stats WHERE user_id = '${u3}';`
        )
      ).toBe('2|100.00|50.00');
      // u1 (existing row, locked by live hand) was cleanly skipped without blocking!
      expect(psql(`SELECT hands_played FROM public.player_stats WHERE user_id = '${u1}';`)).toBe(
        '1'
      );
    } finally {
      await holder.release();
    }
    // After release, refresh updates u1 to 2 hands, 50% VPIP, 50% PFR
    psql(`SELECT public.fn_refresh_player_stats(now() - interval '1 hour');`);
    const u1After = psql(
      `SELECT hands_played || '|' || vpip || '|' || pfr FROM public.player_stats WHERE user_id = '${u1}';`
    );
    expect(u1After).toBe('2|50.00|50.00');
  });

  it('6. smarter_private.fn_ca_horse_exposure_hands computes exact mixed PLO exposure using materialized horse_ids and seats', () => {
    const human = '22000000-0000-4000-8000-000000000001';
    const horse = '22000000-0000-4000-8000-000000000002';
    const hMixed = '42000000-0000-4000-8000-000000000001';
    const hHorseOnly = '42000000-0000-4000-8000-000000000002';
    psql(`
      INSERT INTO public.profiles (id, username, is_horse) VALUES
        ('${human}', 'human_plo', false),
        ('${horse}', 'horse_plo', true);
      INSERT INTO public.hand_history (id, game_variant, has_human, tournament_id, bomb_pot, created_at) VALUES
        ('${hMixed}',     'plo4', true,  NULL, NULL, now() - interval '1 day'),
        ('${hHorseOnly}', 'plo4', false, NULL, NULL, now() - interval '1 day');
      INSERT INTO public.ca_hand_facts (hand_id, user_id, game_variant, net_bb, ev_net_bb) VALUES
        ('${hMixed}',     '${human}', 'plo4',  10,  6),
        ('${hMixed}',     '${horse}', 'plo4', -10, -6),
        ('${hHorseOnly}', '${horse}', 'plo4',  10, 10);
    `);

    const rows = JSON.parse(
      psql(
        `SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text FROM smarter_private.fn_ca_horse_exposure_hands(now(), 10) r;`
      )
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(human);
    expect(Number(rows[0].x_real)).toBe(10);
    expect(Number(rows[0].x_ev)).toBe(6);
  });

  it('7. fn_ca_cron_failure_watch has work_mem=64MB and truncates wide return_message before sorting', () => {
    expect(
      psql(
        `SELECT proconfig::text FROM pg_proc WHERE oid = 'public.fn_ca_cron_failure_watch()'::regprocedure;`
      )
    ).toContain('work_mem=64MB');

    psql(`
      INSERT INTO cron.job (jobname, schedule, command, active)
      VALUES ('test-failing-cron', '*/5 * * * *', 'SELECT 1;', true);
      INSERT INTO cron.job_run_details (jobid, status, return_message, start_time)
      SELECT jobid, 'failed', repeat('X', 500), now() - make_interval(mins => g)
        FROM cron.job, generate_series(1, 3) g
       WHERE jobname = 'test-failing-cron';
    `);
    const raised = Number(psql(`SELECT public.fn_ca_cron_failure_watch();`));
    expect(raised).toBeGreaterThanOrEqual(1);
    const summary = psql(
      `SELECT summary FROM public.ca_drift_incidents WHERE source = 'fn_ca_cron_failure_watch' AND detail->>'jobname' = 'test-failing-cron' LIMIT 1;`
    );
    expect(summary).toContain('X'.repeat(200));
    expect(summary).not.toContain('X'.repeat(201));
  });

  it('8. fn_ca_engine_crash_watch_selfcheck returns clean deferral under concurrent row lock and alerts when unlocked & stale', async () => {
    psql(`
      INSERT INTO cron.job (jobname, schedule, command, active)
      VALUES ('ca-engine-crash-watch-15s', '15 seconds', 'SELECT 1;', true)
      ON CONFLICT (jobname) DO NOTHING;
      INSERT INTO smarter_private.ca_engine_crash_watch_state (watch_key, last_run_at, silent_event_key)
      VALUES ('live', now() - interval '200 seconds', NULL)
      ON CONFLICT (watch_key) DO UPDATE SET last_run_at = EXCLUDED.last_run_at, silent_event_key = NULL;
    `);

    const holder = await holdTransactionLock(
      `SELECT 1 FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'live' FOR UPDATE;`
    );
    try {
      const deferred = JSON.parse(
        psql(`SELECT public.fn_ca_engine_crash_watch_selfcheck()::text;`)
      );
      expect(deferred.ok).toBe(true);
      expect(deferred.deferred_tick_in_flight).toBe(true);
    } finally {
      await holder.release();
    }

    // Unlocked & 200s stale -> fires EngineCrashAlarmSilent
    const fired = JSON.parse(psql(`SELECT public.fn_ca_engine_crash_watch_selfcheck()::text;`));
    expect(fired.ok).toBe(false);
    expect(fired.deferred_tick_in_flight).toBe(false);
    expect(
      Number(
        psql(
          `SELECT count(*) FROM public.operational_alert_events WHERE alertname = 'EngineCrashAlarmSilent' AND state = 'firing';`
        )
      )
    ).toBe(1);
  });

  it('9. fn_ca_incident_escalation_tick auto-resolves aged incidents, escalates set-based, skips locked rows, and yields on busy advisory lock', async () => {
    const agedId = '51000000-0000-4000-8000-000000000001';
    const slaId = '51000000-0000-4000-8000-000000000002';
    const lvl3Id = '51000000-0000-4000-8000-000000000003';
    const lockedId = '51000000-0000-4000-8000-000000000004';
    psql(`
      INSERT INTO public.ca_detector_registry (source, status, sla_hours, auto_resolve_hours) VALUES
        ('det_auto', 'active', 24, 24),
        ('det_sla',  'active', 1,  NULL);
      INSERT INTO public.ca_drift_incidents (id, source, severity, status, detected_at, last_seen_at, escalation_level, past_target) VALUES
        ('${agedId}',   'det_auto', 'warning',  'open', now() - interval '48 hours', now() - interval '30 hours', 0, false),
        ('${slaId}',    'det_sla',  'critical', 'open', now() - interval '2 hours',  now(),                       0, false),
        ('${lvl3Id}',   'det_sla',  'warning',  'open', now() - interval '20 mins',  now(),                       0, false),
        ('${lockedId}', 'det_sla',  'warning',  'open', now() - interval '20 mins',  now(),                       0, false);
    `);

    // 9a: Busy advisory lock returns 0 immediately
    const advHolder = await holdTransactionLock(
      `SELECT pg_advisory_xact_lock(hashtextextended('ca_incident_escalation_tick', 0));`
    );
    try {
      expect(psql(`SELECT public.fn_ca_incident_escalation_tick();`)).toBe('0');
    } finally {
      await advHolder.release();
    }

    // 9b: Locked row skipped via SKIP LOCKED while unlocked rows auto-resolve & escalate
    const rowHolder = await holdTransactionLock(
      `SELECT 1 FROM public.ca_drift_incidents WHERE id = '${lockedId}' FOR UPDATE;`
    );
    try {
      expect(psql(`SELECT public.fn_ca_incident_escalation_tick();`)).toBe('1');
      expect(
        psql(
          `SELECT status || '|' || closure_basis FROM public.ca_drift_incidents WHERE id = '${agedId}';`
        )
      ).toBe('resolved|aged_out_unverified');
      expect(
        psql(
          `SELECT escalation_level || '|' || past_target FROM public.ca_drift_incidents WHERE id = '${slaId}';`
        )
      ).toBe('4|true');
      expect(
        psql(`SELECT escalation_level FROM public.ca_drift_incidents WHERE id = '${lvl3Id}';`)
      ).toBe('3');
      expect(
        psql(`SELECT escalation_level FROM public.ca_drift_incidents WHERE id = '${lockedId}';`)
      ).toBe('0');
    } finally {
      await rowHolder.release();
    }
  });

  it('10. fn_ca_operator_floor_hold_watchdog skips cleanly when idle or when advisory lock 530093 is busy, and writes late receipts only for unresumed closes', async () => {
    // Idle tick
    const idle = JSON.parse(psql(`SELECT public.fn_ca_operator_floor_hold_watchdog()::text;`));
    expect(idle.ok).toBe(true);
    expect(idle.late_receipts_written).toBe(0);

    // Seed an unresumed closed cash table after a scoped release
    const actor = '61000000-0000-4000-8000-000000000001';
    const club = '62000000-0000-4000-8000-000000000001';
    const tbl = '63000000-0000-4000-8000-000000000001';
    const closeOp = '64000000-0000-4000-8000-000000000001';
    const parkOp = '65000000-0000-4000-8000-000000000001';
    const resumeOp = '66000000-0000-4000-8000-000000000001';
    psql(`
      INSERT INTO public.tables (id, club_id, tournament_id) VALUES ('${tbl}', '${club}', NULL);
      INSERT INTO public.ca_launch_operator_scopes (operation_id, actor_id, club_ids) VALUES
        ('${closeOp}', '${actor}', ARRAY['${club}']::uuid[]),
        ('${parkOp}', '${actor}', ARRAY['${club}']::uuid[]),
        ('${resumeOp}', '${actor}', ARRAY['${club}']::uuid[]);
      INSERT INTO public.ca_engine_operator_commands (id, actor_id, domain, action, status, created_at) VALUES
        ('${closeOp}',  '${actor}', 'floor', 'close_cash', 'completed', now() - interval '10 minutes'),
        ('${resumeOp}', '${actor}', 'floor', 'resume',     'accepted',  now() - interval '5 minutes');
      INSERT INTO public.ca_operator_floor_hold_releases (park_operation_id, resume_operation_id, actor_id, scoped, released_at)
      VALUES ('${parkOp}', '${resumeOp}', '${actor}', true, now() - interval '5 minutes');
      INSERT INTO public.ca_operator_table_closes (table_id, operation_id, actor_id, status)
      VALUES ('${tbl}', '${closeOp}', '${actor}', 'closed');
    `);

    // Busy advisory lock 530093 -> returns immediately without blocking!
    const holder = await holdTransactionLock(`SELECT pg_advisory_xact_lock(530093);`);
    try {
      const skipped = JSON.parse(psql(`SELECT public.fn_ca_operator_floor_hold_watchdog()::text;`));
      expect(skipped.ok).toBe(true);
      expect(skipped.late_receipts_written).toBe(0);
    } finally {
      await holder.release();
    }

    // Unlocked -> writes late receipt
    const written = JSON.parse(psql(`SELECT public.fn_ca_operator_floor_hold_watchdog()::text;`));
    expect(written.ok).toBe(true);
    expect(written.late_receipts_written).toBe(1);

    // Second tick -> fast-path skips step (c) since receipt exists
    const fast = JSON.parse(psql(`SELECT public.fn_ca_operator_floor_hold_watchdog()::text;`));
    expect(fast.ok).toBe(true);
    expect(fast.late_receipts_written).toBe(0);
  });

  it('11. sp_prune_hand_state_snapshots (v_page=50) and sp_prune_hand_history (has_human IS FALSE) prune only eligible rows', () => {
    expect(
      psql(
        `SELECT pg_get_functiondef('public.sp_prune_hand_state_snapshots(integer)'::regprocedure);`
      )
    ).toContain('v_page := LEAST(50, v_limit - v_seen);');

    const tbl = '71000000-0000-4000-8000-000000000001';
    const horse = '72000000-0000-4000-8000-000000000001';
    const human = '72000000-0000-4000-8000-000000000002';
    const hHorse = '73000000-0000-4000-8000-000000000001';
    const hHuman = '73000000-0000-4000-8000-000000000002';
    const hUnattached = '73000000-0000-4000-8000-000000000003';
    psql(`
      INSERT INTO public.profiles (id, username, is_horse) VALUES
        ('${horse}', 'h1', true),
        ('${human}', 'p1', false);
      INSERT INTO public.tables (id, club_id, tournament_id) VALUES ('${tbl}', NULL, NULL);
      INSERT INTO public.hand_history_retention_policy (id, horse_retention_days) VALUES (1, 8)
        ON CONFLICT (id) DO UPDATE SET horse_retention_days = 8;
      INSERT INTO public.hand_history (id, table_id, tournament_id, hand_number, players, has_human, created_at) VALUES
        ('${hHorse}',      '${tbl}', NULL, 1, '[{"userId":"${horse}"}]'::jsonb, false, now() - interval '10 days'),
        ('${hHuman}',      '${tbl}', NULL, 2, '[{"userId":"${human}"}]'::jsonb, true,  now() - interval '10 days'),
        ('${hUnattached}', NULL,     NULL, 3, '[]'::jsonb,                      false, now() - interval '10 days');
      INSERT INTO public.hand_atomic_commits (hand_id, table_id, hand_number, post_commit_completed_at, post_commit_result) VALUES
        ('${hHorse}', '${tbl}', 1, now() - interval '10 days', '{"ok":"true"}'::jsonb),
        ('${hHuman}', '${tbl}', 2, now() - interval '10 days', '{"ok":"true"}'::jsonb);
      INSERT INTO smarter_private.snapshot_retention_scan (singleton) VALUES (true) ON CONFLICT DO NOTHING;
      INSERT INTO public.hand_state_snapshots (table_id, hand_number, created_at, updated_at)
      VALUES ('${tbl}', 1, now() - interval '10 days', now() - interval '10 days');
      INSERT INTO smarter_private.horse_adaptive_disposal_certificates (table_id, hand_number)
      VALUES ('${tbl}', 1);
    `);

    expect(Number(psql(`SELECT public.sp_prune_hand_state_snapshots(100);`))).toBe(1);
    expect(Number(psql(`SELECT public.sp_prune_hand_history(50);`))).toBe(2);
    // Horse-only & unattached deleted; human hand preserved!
    expect(
      psql(
        `SELECT id::text FROM public.hand_history WHERE id IN ('${hHorse}','${hHuman}','${hUnattached}');`
      )
    ).toBe(hHuman);
  });

  it('12. fn_ca_prune_tournament_manager_wakes is FK-safe against tournament_capacity_table_receipts and wired into fn_ca_prune_operational_telemetry', () => {
    const tId = '81000000-0000-4000-8000-000000000001';
    const tblId = '82000000-0000-4000-8000-000000000001';
    psql(`
      INSERT INTO public.tournament_manager_wakes (id, tournament_id, reason, consumed_at) VALUES
        (9001, '${tId}', 'rebuy', now() - interval '10 days'),
        (9002, '${tId}', 'rebuy', now() - interval '10 days'),
        (9003, '${tId}', 'rebuy', now() - interval '2 days'),
        (9004, '${tId}', 'rebuy', NULL);
      INSERT INTO public.tournament_capacity_table_receipts (table_id, tournament_id, manager_wake_id)
      VALUES ('${tblId}', '${tId}', 9002);
    `);

    // < 7 days rejected with 22023
    const bad = psqlRaw(
      `SELECT public.fn_ca_prune_tournament_manager_wakes(interval '3 days', 100);`
    );
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain('keeps at least 7 days');

    // Operational telemetry pruner deletes ONLY 9001; keeps 9002 (FK receipt), 9003 (<7d), 9004 (unconsumed)
    const out = JSON.parse(
      psql(
        `SELECT public.fn_ca_prune_operational_telemetry(interval '7 days', interval '30 days', 100)::text;`
      )
    );
    expect(out.skipped).toBe(false);
    expect(out.wakes_deleted).toBe(1);
    const remaining = psql(`SELECT id FROM public.tournament_manager_wakes ORDER BY id;`).split(
      '\n'
    );
    expect(remaining).toEqual(['9002', '9003', '9004']);
  });

  it('13. fn_messenger_accounting_threads short-circuits legacy identity, preserves privacy/weekly_detail/hidden-statement rules, and fn_messenger_continuity_read batches accounting checks + fails closed (55000)', () => {
    const club = '90000000-0000-4000-8000-000000000001';
    const sender = '91000000-0000-4000-8000-000000000001';
    const recip = '91000000-0000-4000-8000-000000000002';
    const convVisible = '92000000-0000-4000-8000-000000000001';
    const convLegacy = '92000000-0000-4000-8000-000000000002';
    const convBadAuth = '92000000-0000-4000-8000-000000000003';
    const convHiddenStmt = '92000000-0000-4000-8000-000000000004';
    const convClubPage = '92000000-0000-4000-8000-000000000005';
    const pageId = '94000000-0000-4000-8000-000000000001';
    const msgText = '93000000-0000-4000-8000-000000000001';
    const msgLegacyInv = '93000000-0000-4000-8000-000000000002';
    const msgWeeklyDetail = '93000000-0000-4000-8000-000000000003';
    const msgStmt = '93000000-0000-4000-8000-000000000004';
    psql(`
      DELETE FROM public._test_legacy_calls;
      INSERT INTO public.club_members (club_id, user_id, is_active, membership_lifecycle_status, status)
      VALUES ('${club}', '${recip}', true, 'active', 'active');
      INSERT INTO public.social_pages (id, linked_entity_type, linked_entity_id)
      VALUES ('${pageId}', 'club', '${club}');
      INSERT INTO public.social_conversations (id, is_request) VALUES
        ('${convVisible}', false),
        ('${convLegacy}', false),
        ('${convBadAuth}', false),
        ('${convHiddenStmt}', false),
        ('${convClubPage}', false);
      INSERT INTO public.social_conversation_participants (conversation_id, user_id, context_entity_id) VALUES
        ('${convVisible}', '${sender}', NULL),
        ('${convVisible}', '${recip}', NULL),
        ('${convLegacy}', '${recip}', NULL),
        ('${convBadAuth}', '${recip}', NULL),
        ('${convHiddenStmt}', '${recip}', NULL),
        ('${convClubPage}', '${recip}', '${pageId}');
      INSERT INTO public.accounting_conversations (conversation_id, scope_id, sender_id, recipient_id) VALUES
        ('${convVisible}',    '${club}', '${sender}', '${recip}'),
        ('${convLegacy}',     '${club}', '${sender}', '${recip}'),
        ('${convBadAuth}',    '${club}', '${sender}', '${sender}'),
        ('${convHiddenStmt}', '${club}', '${sender}', '${recip}');
      INSERT INTO public.social_messages (id, conversation_id, sender_id, message_type, content, media_metadata, created_at) VALUES
        ('${msgText}',         '${convVisible}',    '${sender}', 'text',    'Normal visible invoice chat',  '{}'::jsonb, now() - interval '2 mins'),
        ('${msgWeeklyDetail}', '${convVisible}',    '${sender}', 'invoice', 'ARCHIVED WEEKLY DETAIL',       '{}'::jsonb, now() - interval '1 min'),
        ('${msgLegacyInv}',    '${convLegacy}',     '${sender}', 'invoice', 'RAW SECRET SHOULD NOT SHOW',   '{"unverified_legacy":"true"}'::jsonb, now()),
        ('${msgStmt}',         '${convHiddenStmt}', '${sender}', 'text',    'Weekly agent statement',       '{}'::jsonb, now());
      INSERT INTO public.accounting_invoice_deliveries (message_id, invoice_id, recipient_id, delivery_mode) VALUES
        ('${msgText}',         gen_random_uuid(), '${recip}', 'immediate'),
        ('${msgWeeklyDetail}', gen_random_uuid(), '${recip}', 'weekly_detail'),
        ('${msgLegacyInv}',    gen_random_uuid(), '${recip}', 'immediate');
      INSERT INTO smarter_private.weekly_agent_statements (agent_user_id, message_id)
      VALUES ('${recip}', '${msgStmt}');
      INSERT INTO public.messenger_hidden_messages (user_id, message_id)
      VALUES ('${recip}', '${msgStmt}');
    `);

    const threads = JSON.parse(
      psql(
        `SELECT jsonb_agg(to_jsonb(t) ORDER BY t.conversation_id)::text FROM public.fn_messenger_accounting_threads('${recip}', ARRAY['${convVisible}','${convLegacy}','${convHiddenStmt}']::uuid[]) t;`
      )
    );
    expect(threads).toHaveLength(3);
    // weekly_detail message is newer but MUST be ignored in preview
    expect(threads[0].conversation_id).toBe(convVisible);
    expect(threads[0].recipient_visible).toBe(true);
    expect(threads[0].last_message_preview).toBe('Normal visible invoice chat');
    // Unverified legacy correction returns safe placeholder
    expect(threads[1].conversation_id).toBe(convLegacy);
    expect(threads[1].recipient_visible).toBe(true);
    expect(threads[1].last_message_preview).toBe('Correction receipt unavailable.');
    // Hidden weekly statement yields recipient_visible = false
    expect(threads[2].conversation_id).toBe(convHiddenStmt);
    expect(threads[2].recipient_visible).toBe(false);

    // Owner/issuer sees recipient_visible = false and NULL preview for payee's private invoice
    const issuerView = JSON.parse(
      psql(
        `SELECT jsonb_agg(to_jsonb(t))::text FROM public.fn_messenger_accounting_threads('${sender}', ARRAY['${convVisible}']::uuid[]) t;`
      )
    );
    expect(issuerView).toHaveLength(1);
    expect(issuerView[0].recipient_visible).toBe(false);
    expect(issuerView[0].last_message_preview).toBeNull();

    // Short-circuit proof: fn_accounting_correction_legacy_identity was NEVER called for msgText!
    const calledForVisible = Number(
      psql(`SELECT count(*) FROM public._test_legacy_calls WHERE message_id = '${msgText}';`)
    );
    expect(calledForVisible).toBe(0);

    // Spoofed authenticated browser call fails closed with 42501 accounting_threads_not_authorised
    const spoofed = psqlRaw(`
      BEGIN;
      SET LOCAL request.jwt.claim.role = 'authenticated';
      SET LOCAL request.jwt.claim.sub = '${sender}';
      SET LOCAL ROLE authenticated;
      SELECT * FROM public.fn_messenger_accounting_threads('${recip}', ARRAY['${convVisible}']::uuid[]);
      ROLLBACK;
    `);
    expect(spoofed.status).not.toBe(0);
    expect(spoofed.stderr).toContain('accounting_threads_not_authorised');

    // Batched continuity read returns both accounting threads + club-linked social_pages thread (text linked_entity_id::uuid)
    const cont = JSON.parse(
      psql(
        `SELECT public.fn_messenger_continuity_read('${recip}', ARRAY['${convVisible}','${convLegacy}','${convClubPage}']::uuid[], NULL, NULL)::text;`
      )
    );
    expect(cont.success).toBe(true);
    expect(Object.keys(cont.states).sort()).toEqual([convVisible, convLegacy, convClubPage]);

    // Missing authority row in accounting_conversations fails closed with 55000
    const badAuth = psqlRaw(
      `SELECT public.fn_messenger_continuity_read('${recip}', ARRAY['${convVisible}','${convBadAuth}']::uuid[], NULL, NULL);`
    );
    expect(badAuth.status).not.toBe(0);
    expect(badAuth.stderr).toContain('Private Conversation Authority Unavailable');
  });

  it('14. fn_ca_promo_integrity_accept_hand uses sargable place_ids and enforces held_original_hand_participant_missing', () => {
    const club = 'a0000000-0000-4000-8000-000000000001';
    const uHeld = 'a1000000-0000-4000-8000-000000000001';
    const uOther = 'a1000000-0000-4000-8000-000000000002';
    const tblMain = 'a2000000-0000-4000-8000-000000000001';
    const tblAlt = 'a2000000-0000-4000-8000-000000000002';
    const caseId = 'a3000000-0000-4000-8000-000000000001';
    const handOk = 'a4000000-0000-4000-8000-000000000001';
    const handMissing = 'a4000000-0000-4000-8000-000000000002';
    psql(`
      INSERT INTO public.ca_promo_play_through_settings (id, enforced_from)
      VALUES (true, now() - interval '1 day') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tables (id, club_id, tournament_id) VALUES
        ('${tblMain}', '${club}', NULL),
        ('${tblAlt}',  '${club}', NULL);
      INSERT INTO public.ca_promo_integrity_cases (id, club_id, recipient_id, amount)
      VALUES ('${caseId}', '${club}', '${uHeld}', 100);
      INSERT INTO public.ca_promo_integrity_custody (case_id, club_id, user_id, kind, entity_id, amount)
      VALUES ('${caseId}', '${club}', '${uHeld}', 'table_stack', '${tblAlt}', 100);
    `);

    // Held player at alt place in p_places, missing from p_stacks -> raises held_original_hand_participant_missing!
    const missingRes = psqlRaw(`
      SELECT public.fn_ca_promo_integrity_accept_hand(
        '${handMissing}', '${tblMain}',
        '[{"user_id":"${uOther}","stack_before":200,"stack":250}]'::jsonb,
        '{"contributions":{"${uHeld}":50}}'::jsonb,
        '{"${uHeld}":"${tblAlt}"}'::jsonb,
        0
      );
    `);
    expect(missingRes.status).not.toBe(0);
    expect(missingRes.stderr).toContain('held_original_hand_participant_missing');

    // Held player present in p_stacks -> accepts hand and writes receipt + hand_funding!
    psql(`
      SELECT public.fn_ca_promo_integrity_accept_hand(
        '${handOk}', '${tblMain}',
        '[{"user_id":"${uHeld}","stack_before":200,"stack":150},{"user_id":"${uOther}","stack_before":200,"stack":250}]'::jsonb,
        '{"contributions":{"${uHeld}":50,"${uOther}":50}}'::jsonb,
        '{"${uHeld}":"${tblAlt}"}'::jsonb,
        0
      );
    `);
    expect(
      Number(
        psql(
          `SELECT count(*) FROM public.ca_promo_integrity_hand_receipts WHERE hand_id = '${handOk}';`
        )
      )
    ).toBe(1);
    expect(
      Number(
        psql(
          `SELECT count(*) FROM public.ca_promo_integrity_hand_funding WHERE hand_id = '${handOk}' AND entity_id = '${tblAlt}';`
        )
      )
    ).toBe(1);
  });
});
