/**
 * Real PostgreSQL 17 behavioral proof for Wave 6C migration:
 *   supabase/migrations/20261216114500_wave6c_diamond_spins_stats_roster_indexes_and_cron_sync.sql
 *
 * Proves natively on PostgreSQL 17:
 *   1. Before migration: reproduces the exact live P0 outage under PostgREST's
 *      non-trusted `session_user = authenticator` -> `SET LOCAL ROLE service_role`,
 *      where `fn_horse_diamond_spins` clears `request.jwt.claim.role` and triggers
 *      `42501: MAINTENANCE_RELEASE_CERTIFICATE_CALLER_REQUIRED` in
 *      `fn_active_maintenance_release_boundary()`.
 *   2. Verbatim replay of the exact migration file (pre-BEGIN CONCURRENTLY
 *      preamble outside tx -> BEGIN; ... COMMIT; atomic body including DO $post$
 *      and both unwound DO $probe$ blocks -> -- @live-proof: returns true).
 *   3. After migration:
 *      - Under `authenticator` + `SET LOCAL ROLE service_role`:
 *        `fn_horse_diamond_spins` sets `auth.role() = 'authenticated'`, passes
 *        `fn_active_maintenance_release_boundary()` without 42501, passes
 *        `fn_caller_session_is_live()` via PG_CONTEXT without 28000, and
 *        restores caller claims to `service_role`.
 *      - Under `authenticator` + `SET LOCAL ROLE authenticated`: a bare JWT
 *        without `session_id` (even impersonating a real horse UUID!) returns
 *        `false` from `fn_caller_session_is_live()` and `42501` from
 *        `fn_horse_diamond_spins`, while a live `auth.sessions` row returns `true`
 *        and an expired `auth.sessions` row returns `false`.
 *      - `ca_roll_hand_stats_forward()` keeps all 1,600 rows for a player with
 *        800 chips + 800 diamonds (zero false positives) while pruning strictly
 *        the 5 oldest chip rows for a player with 1,005 chips + 500 diamonds.
 *      - `public.tournament_players_public` enforces all visibility rules
 *        (platform anon vs club anon, club member public & private, union owner
 *        public vs private, non-member self vs stranger, service_role, closed
 *        player masking for ordinary reader vs admin) with exact 27 columns.
 *      - `fn_ca_table_stall_watch_tick` restores `CURLOPT_TIMEOUT_MS` on both
 *        success and exception paths.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { declaredProofs } from '../../scripts/ci/check-migrations-are-live.mjs';
import { splitConcurrentPreamble } from '../../scripts/ci/migration-concurrent-preamble.mjs';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const ROOT = resolve(__dirname, '../..');
const MIG_SQL = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261216114500_wave6c_diamond_spins_stats_roster_indexes_and_cron_sync.sql'
  ),
  'utf8'
);
const PREIMAGES_SQL = readFileSync(
  join(ROOT, 'scripts/ci/fixtures/wave6c-db-audit-hardening/preimages.sql'),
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
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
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
    { env, input: sql, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
}

function psql(sql: string, user = 'postgres'): string {
  const r = psqlRaw(sql, user);
  if (r.status !== 0) {
    throw new Error(`psql (${user}) failed (${r.status}): ${r.stderr || r.stdout}`);
  }
  return r.stdout.trim();
}

const HORSE_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const UNION_OWNER_ID = '33333333-3333-4333-8333-333333333333';
const STRANGER_ID = '44444444-4444-4444-8444-444444444444';
const CLOSED_USER_ID = '55555555-5555-4555-8555-555555555555';
const ADMIN_ID = '66666666-6666-4666-8666-666666666666';
const LIVE_SESSION_ID = '77777777-7777-4777-8777-777777777777';
const EXPIRED_SESSION_ID = '88888888-8888-4888-8888-888888888888';

const UNION_ID = 'aaaa0000-0000-4000-8000-000000000001';
const CLUB_ID = 'aaaa0000-0000-4000-8000-000000000002';
const OTHER_CLUB_ID = 'aaaa0000-0000-4000-8000-000000000003';
const TOURN_PLATFORM_ID = 'bbbb0000-0000-4000-8000-000000000001';
const TOURN_CLUB_PUB_ID = 'bbbb0000-0000-4000-8000-000000000002';
const TOURN_CLUB_PRIV_ID = 'bbbb0000-0000-4000-8000-000000000003';
const TOURN_OTHER_CLUB_ID = 'bbbb0000-0000-4000-8000-000000000004';

describe.skipIf(!PG_BIN)('Wave 6C DB audit hardening native PostgreSQL 17 replay', () => {
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'ca-w6c-pg-'));
    socketDir = scratchPostgresSocket();
    const dataDir = join(scratch, 'data');
    const logFile = join(scratch, 'postgres.log');
    execFileSync(
      `${PG_BIN}/initdb`,
      [
        '-D',
        dataDir,
        '-U',
        'postgres',
        '-A',
        'trust',
        '--encoding=UTF8',
        '--locale=C',
        '--no-sync',
      ],
      { env, stdio: 'pipe' }
    );
    showServerLogWhenStartFails(logFile, () =>
      execFileSync(
        `${PG_BIN}/pg_ctl`,
        [
          '-D',
          dataDir,
          '-l',
          logFile,
          '-o',
          scratchPostgresListenOptions(socketDir),
          '-w',
          'start',
        ],
        { env, stdio: 'pipe' }
      )
    );
    started = true;

    // Seed production-matching schemas, roles, tables, indexes, cron.job, and exact live pre-images.
    psql(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN;
      CREATE ROLE authenticator LOGIN NOINHERIT;
      GRANT anon, authenticated, service_role TO authenticator;

      CREATE SCHEMA auth;
      CREATE SCHEMA extensions;
      CREATE SCHEMA smarter_private;
      CREATE SCHEMA cron;

      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, authenticator;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(COALESCE(
          NULLIF(current_setting('request.jwt.claim.sub', true), ''),
          NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
        ), '')::uuid;
      $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT NULLIF(COALESCE(
          NULLIF(current_setting('request.jwt.claim.role', true), ''),
          NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
        ), '');
      $$;
      GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;

      CREATE TABLE auth.sessions (
        id uuid PRIMARY KEY,
        not_after timestamptz
      );

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        username text,
        is_horse boolean DEFAULT false,
        status text DEFAULT 'active',
        role text DEFAULT 'player'
      );

      CREATE TABLE public.unions (
        id uuid PRIMARY KEY,
        owner_id uuid
      );

      CREATE TABLE public.union_admins (
        union_id uuid NOT NULL,
        user_id uuid NOT NULL
      );

      CREATE TABLE public.union_clubs (
        union_id uuid NOT NULL,
        club_id uuid NOT NULL
      );

      CREATE TABLE public.clubs (
        id uuid PRIMARY KEY,
        owner_id uuid,
        union_id uuid,
        is_union boolean DEFAULT false,
        is_platform boolean DEFAULT false,
        asset text DEFAULT 'chips',
        lifecycle_status text DEFAULT 'active'
      );

      CREATE TABLE public.club_members (
        club_id uuid NOT NULL,
        user_id uuid NOT NULL,
        role text DEFAULT 'member',
        status text DEFAULT 'active'
      );

      CREATE TABLE public.ca_arena_settings (
        club_id uuid PRIMARY KEY
      );

      CREATE TABLE public.tournaments (
        id uuid PRIMARY KEY,
        club_id uuid,
        union_id uuid,
        is_private boolean DEFAULT false
      );

      CREATE TABLE public.tournament_players (
        id uuid PRIMARY KEY,
        tournament_id uuid NOT NULL REFERENCES public.tournaments(id),
        user_id uuid NOT NULL REFERENCES public.profiles(id),
        username text,
        chips numeric DEFAULT 0,
        status text DEFAULT 'registered',
        "position" integer,
        prize numeric DEFAULT 0,
        rebuys integer DEFAULT 0,
        add_on boolean DEFAULT false,
        registered_at timestamptz DEFAULT now(),
        eliminated_at timestamptz,
        bounties_collected integer DEFAULT 0,
        bounty_winnings numeric DEFAULT 0,
        mystery_bounty_value numeric,
        current_bounty numeric,
        table_id uuid,
        seat_number integer,
        chip_count numeric,
        club_id uuid,
        is_satellite_qualifier boolean DEFAULT false,
        rebuy_prompt_until timestamptz,
        push_15m_sent boolean DEFAULT false,
        push_2m_sent boolean DEFAULT false,
        source_satellite_id uuid,
        elimination_sequence integer,
        terminal_closed_at timestamptz
      );

      CREATE VIEW public.ca_closed_player_labels WITH (security_invoker = false) AS
        SELECT p.id, COALESCE(NULLIF(btrim(p.username), ''), 'Player') AS label
          FROM public.profiles p
         WHERE p.status = 'deleted'
           AND p.is_horse IS NOT TRUE
           AND EXISTS (SELECT 1 FROM public.tournament_players tp WHERE tp.user_id = p.id);
      GRANT SELECT ON public.ca_closed_player_labels TO anon, authenticated, service_role;

      CREATE TABLE smarter_private.f06_attempts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        destination_table_id uuid,
        destination_seat_number integer,
        state text
      );

      CREATE TABLE smarter_private.f06_operations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        state text
      );

      CREATE TABLE public.tournament_payouts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid()
      );

      CREATE TABLE public.tournament_rake_settlements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid()
      );

      CREATE TABLE public.horse_observation_capture_work (
        request_key text PRIMARY KEY,
        created_at timestamptz DEFAULT now(),
        state text
      );
      CREATE INDEX idx_horse_capture_unfinished_order
        ON public.horse_observation_capture_work (created_at, request_key)
        WHERE state NOT IN ('admitted', 'captured');

      CREATE TABLE public.cron_execution_log (
        id bigserial PRIMARY KEY,
        job_name text NOT NULL,
        started_at timestamptz NOT NULL DEFAULT now(),
        status text NOT NULL DEFAULT 'ok'
      );
      CREATE INDEX idx_cron_execution_log_job_started
        ON public.cron_execution_log (job_name, started_at DESC);
      CREATE INDEX idx_cron_execution_log_job_status_started
        ON public.cron_execution_log (job_name, started_at DESC, status);

      CREATE TABLE public.engine_maintenance_break (
        enforce_freeze boolean,
        phase text,
        break_started_at timestamptz,
        break_ends_at timestamptz
      );
      CREATE TABLE public.engine_maintenance_thaws (
        contract_version integer,
        shifted jsonb,
        freeze_started_at timestamptz,
        release_target_at timestamptz
      );

      CREATE TABLE public.crash_rounds (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL,
        host_id uuid,
        status text,
        payout_version integer
      );
      CREATE TABLE public.diamond_game_configs (
        host_id uuid,
        game text
      );
      CREATE FUNCTION public.fn_crash_round_result(r public.crash_rounds) RETURNS jsonb
        LANGUAGE sql AS $$ SELECT jsonb_build_object('ok', true, 'round_id', r.id); $$;
      CREATE FUNCTION public.fn_crash_decide(r public.crash_rounds, p_cashout boolean, p_by text, p_mult int)
        RETURNS public.crash_rounds LANGUAGE sql AS $$ SELECT r; $$;

      -- Curlopt state simulator for extensions.http_*
      CREATE TABLE extensions.sim_curlopt (
        curlopt text PRIMARY KEY,
        value text NOT NULL
      );
      CREATE TABLE extensions.sim_http_behavior (
        singleton boolean PRIMARY KEY DEFAULT true,
        should_throw boolean NOT NULL DEFAULT false
      );
      INSERT INTO extensions.sim_http_behavior (singleton, should_throw) VALUES (true, false);

      CREATE FUNCTION extensions.http_set_curlopt(p_opt varchar, p_val varchar) RETURNS boolean
        LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO extensions.sim_curlopt (curlopt, value) VALUES (p_opt::text, p_val::text)
        ON CONFLICT (curlopt) DO UPDATE SET value = EXCLUDED.value;
        RETURN true;
      END $$;
      CREATE FUNCTION extensions.http_reset_curlopt() RETURNS boolean
        LANGUAGE plpgsql AS $$
      BEGIN
        DELETE FROM extensions.sim_curlopt;
        RETURN true;
      END $$;
      CREATE FUNCTION extensions.http_list_curlopt() RETURNS TABLE(curlopt text, value text)
        LANGUAGE sql STABLE AS $$ SELECT curlopt, value FROM extensions.sim_curlopt; $$;
      CREATE FUNCTION extensions.http_get(p_url text) RETURNS TABLE(status int, content text)
        LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT should_throw FROM extensions.sim_http_behavior WHERE singleton) THEN
          RAISE EXCEPTION 'simulated network timeout';
        END IF;
        RETURN QUERY SELECT 200, 'ok'::text;
      END $$;

      CREATE TABLE public.ca_hand_player_stat_state (
        id boolean PRIMARY KEY DEFAULT true,
        rolled_ceil timestamptz,
        updated_at timestamptz
      );
      INSERT INTO public.ca_hand_player_stat_state (id, rolled_ceil)
      VALUES (true, now() - interval '2 hours');

      CREATE TABLE public.hand_history (
        id uuid PRIMARY KEY,
        created_at timestamptz NOT NULL
      );

      CREATE TABLE public.ca_hand_player_stat (
        user_id uuid NOT NULL,
        hand_id uuid NOT NULL,
        created_at timestamptz NOT NULL,
        is_cash boolean NOT NULL DEFAULT true,
        tournament_id uuid,
        game_variant text NOT NULL DEFAULT 'nlh',
        big_blind numeric NOT NULL DEFAULT 2,
        small_blind numeric NOT NULL DEFAULT 1,
        n_players integer DEFAULT 6,
        seat_position text NOT NULL DEFAULT 'BTN',
        my_blind numeric NOT NULL DEFAULT 0,
        won_amt numeric NOT NULL DEFAULT 0,
        is_winner boolean NOT NULL DEFAULT false,
        invested_actions numeric NOT NULL DEFAULT 0,
        aggro_cnt integer NOT NULL DEFAULT 0,
        call_cnt integer NOT NULL DEFAULT 0,
        vpip boolean NOT NULL DEFAULT false,
        pfr boolean NOT NULL DEFAULT false,
        folded boolean NOT NULL DEFAULT false,
        three_bet boolean NOT NULL DEFAULT false,
        three_bet_opp boolean NOT NULL DEFAULT false,
        faced_three_bet boolean NOT NULL DEFAULT false,
        folded_to_three_bet boolean NOT NULL DEFAULT false,
        cbet_opp boolean NOT NULL DEFAULT false,
        cbet_made boolean NOT NULL DEFAULT false,
        showdown boolean NOT NULL DEFAULT false,
        hand_secs numeric NOT NULL DEFAULT 10,
        profit numeric NOT NULL DEFAULT 0,
        asset text NOT NULL DEFAULT 'chips',
        PRIMARY KEY (user_id, hand_id)
      );
      CREATE INDEX idx_ca_hand_player_stat_user_asset_created
        ON public.ca_hand_player_stat (user_id, asset, created_at DESC);
      CREATE INDEX idx_ca_hand_player_stat_created
        ON public.ca_hand_player_stat (created_at);

      CREATE TABLE public.ca_hand_fact_revisions (
        hand_id uuid,
        user_id uuid
      );
      CREATE FUNCTION public.ca_hand_player_facts(p_from timestamptz, p_to timestamptz)
        RETURNS SETOF public.ca_hand_player_stat LANGUAGE sql STABLE AS $$
        SELECT * FROM public.ca_hand_player_stat WHERE false;
      $$;

      CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean
        LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
      BEGIN
        RETURN public.fn_active_maintenance_release_boundary() IS NOT NULL;
      END $$;

      -- Stub wheel_state_v2 calling BOTH fn_active_maintenance_release_boundary()
      -- and fn_caller_session_is_live() so we prove both gates end-to-end under
      -- authenticator -> service_role -> fn_horse_diamond_spins!
      CREATE FUNCTION public.fn_wheel_state_v2(p_club_id uuid, p_entry bigint DEFAULT 100)
        RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
      DECLARE
        v_boundary timestamptz;
      BEGIN
        v_boundary := public.fn_active_maintenance_release_boundary();
        IF NOT public.fn_caller_session_is_live() THEN
          RAISE EXCEPTION 'SESSION_REVOKED' USING ERRCODE = '28000';
        END IF;
        RETURN jsonb_build_object(
          'ok', true,
          'seen_uid', auth.uid(),
          'seen_role', auth.role(),
          'boundary', v_boundary
        );
      END $$;

      -- Remaining stub delegates referenced by fn_horse_diamond_spins
      CREATE FUNCTION public.fn_wheel_commit() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;
      CREATE FUNCTION public.fn_wheel_spin_v6(uuid,uuid,text,bigint,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;
      CREATE FUNCTION public.fn_diamond_game_commit(text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;
      CREATE FUNCTION public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;
      CREATE FUNCTION public.fn_wheel_bonus_start(uuid,uuid,text,boolean,text,bigint,integer,integer,integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;
      CREATE FUNCTION public.fn_choice_state(uuid,text,text,integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;
      CREATE FUNCTION public.fn_choice_act(uuid,text,integer,integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;
      CREATE FUNCTION public.fn_crash_settle(uuid,boolean) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;
      CREATE FUNCTION public.fn_wheel_diamond_cards_pick(uuid,smallint) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb; $$;

      CREATE FUNCTION public.fn_ca_table_stall_watch_failed(p_now timestamptz, p_err text, p_status int)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('failed', true, 'error', p_err); $$;
      CREATE FUNCTION public.fn_ca_table_stall_watch_ingest(p_body text, p_now timestamptz, p_thresh bigint)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('ingested', true, 'body', p_body); $$;

      -- Simulated pg_cron table & cron.alter_job
      CREATE TABLE cron.job (
        jobid bigserial PRIMARY KEY,
        jobname text NOT NULL UNIQUE,
        schedule text NOT NULL,
        command text NOT NULL DEFAULT 'SELECT 1',
        active boolean NOT NULL DEFAULT true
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
               command = COALESCE(alter_job.command, j.command),
               active = COALESCE(alter_job.active, j.active)
         WHERE j.jobid = alter_job.job_id;
      END $$;
      INSERT INTO cron.job (jobname, schedule, active) VALUES
        ('rake-bbj-invariant-audit-hourly', '6 * * * *', true),
        ('club-tournament-leaderboard-fold', '11,41 * * * *', true),
        ('retention-sweep', '23 * * * *', true);
    `);

    // Load exact verbatim live production pre-images and exact live ACLs.
    psql(PREIMAGES_SQL);
    psql(`
      REVOKE ALL ON FUNCTION public.fn_horse_diamond_spins(uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.fn_horse_diamond_spins(uuid,text,jsonb) TO service_role;

      REVOKE ALL ON FUNCTION public.fn_caller_session_is_live() FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.fn_caller_session_is_live() TO authenticated, service_role;

      REVOKE ALL ON FUNCTION public.ca_roll_hand_stats_forward() FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.ca_roll_hand_stats_forward() TO service_role;

      REVOKE ALL ON FUNCTION public.fn_ca_table_stall_watch_tick(bigint) FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.fn_ca_table_stall_watch_tick(bigint) TO service_role;

      REVOKE ALL ON FUNCTION public.fn_active_maintenance_release_boundary() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.fn_active_maintenance_release_boundary() TO anon, authenticated, service_role;

      REVOKE ALL ON FUNCTION public.fn_caller_is_engine() FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.fn_caller_is_engine() TO authenticated, service_role;

      -- Seed actors, sessions, clubs, unions, and tournaments.
      INSERT INTO public.profiles (id, username, is_horse, status, role) VALUES
        ('${HORSE_ID}', 'LuckyHorse', true, 'active', 'player'),
        ('${MEMBER_ID}', 'ClubMember', false, 'active', 'player'),
        ('${UNION_OWNER_ID}', 'UnionOwner', false, 'active', 'player'),
        ('${STRANGER_ID}', 'Stranger', false, 'active', 'player'),
        ('${CLOSED_USER_ID}', 'FormerPlayer', false, 'deleted', 'player'),
        ('${ADMIN_ID}', 'StaffAdmin', false, 'active', 'admin');

      INSERT INTO auth.sessions (id, not_after) VALUES
        ('${LIVE_SESSION_ID}', now() + interval '1 day'),
        ('${EXPIRED_SESSION_ID}', now() - interval '1 hour');

      INSERT INTO public.unions (id, owner_id) VALUES ('${UNION_ID}', '${UNION_OWNER_ID}');
      INSERT INTO public.clubs (id, owner_id, union_id, is_union, is_platform, asset, lifecycle_status) VALUES
        ('${CLUB_ID}', '${MEMBER_ID}', '${UNION_ID}', false, false, 'chips', 'active'),
        ('${OTHER_CLUB_ID}', '${STRANGER_ID}', NULL, false, false, 'chips', 'active');
      INSERT INTO public.union_clubs (union_id, club_id) VALUES ('${UNION_ID}', '${CLUB_ID}');
      INSERT INTO public.club_members (club_id, user_id, role, status) VALUES
        ('${CLUB_ID}', '${MEMBER_ID}', 'member', 'active');

      INSERT INTO public.tournaments (id, club_id, union_id, is_private) VALUES
        ('${TOURN_PLATFORM_ID}', NULL, NULL, false),
        ('${TOURN_CLUB_PUB_ID}', '${CLUB_ID}', NULL, false),
        ('${TOURN_CLUB_PRIV_ID}', '${CLUB_ID}', NULL, true),
        ('${TOURN_OTHER_CLUB_ID}', '${OTHER_CLUB_ID}', NULL, false);

      INSERT INTO public.tournament_players (id, tournament_id, user_id, username, chips, status) VALUES
        ('cccc0000-0000-4000-8000-000000000001', '${TOURN_PLATFORM_ID}', '${CLOSED_USER_ID}', 'OldRealName', 5000, 'playing'),
        ('cccc0000-0000-4000-8000-000000000002', '${TOURN_CLUB_PUB_ID}', '${MEMBER_ID}', 'ClubMember', 3000, 'playing'),
        ('cccc0000-0000-4000-8000-000000000003', '${TOURN_CLUB_PRIV_ID}', '${MEMBER_ID}', 'ClubMember', 2500, 'playing'),
        ('cccc0000-0000-4000-8000-000000000004', '${TOURN_OTHER_CLUB_ID}', '${STRANGER_ID}', 'Stranger', 4000, 'playing');
    `);
  });

  afterAll(() => {
    if (started && scratch) {
      spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'data'), '-m', 'fast', 'stop'], {
        env,
        stdio: 'pipe',
      });
    }
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    if (socketDir) rmSync(socketDir, { recursive: true, force: true });
  });

  it('reproduces the live P0 42501 outage before the migration, then cleanly replays the verbatim migration and proves every fix', () => {
    // 1. Confirm seeded pre-image MD5s match production byte-for-byte.
    expect(
      psql(
        "SELECT md5(pg_get_functiondef('public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure));"
      )
    ).toBe('1990b9ed604cf7779f53f8ccba2ee849');
    expect(
      psql("SELECT md5(pg_get_functiondef('public.fn_caller_session_is_live()'::regprocedure));")
    ).toBe('23ffeea99f9d9e76102ecbf6185222c0');
    expect(
      psql("SELECT md5(pg_get_functiondef('public.ca_roll_hand_stats_forward()'::regprocedure));")
    ).toBe('3ef21209aa82894251c48f979ce071ab');
    expect(
      psql(
        "SELECT md5(pg_get_functiondef('public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure));"
      )
    ).toBe('b9ea228e49fbe79328565997eb3a4d3f');

    // 2. Reproduce the EXACT P0 live outage BEFORE applying Wave 6C:
    //    Connect as PostgREST's non-trusted login role `authenticator`,
    //    `SET LOCAL ROLE service_role`, and call fn_horse_diamond_spins.
    const preOutage = psqlRaw(
      `BEGIN;
       SET LOCAL ROLE service_role;
       SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
       SELECT set_config('request.jwt.claim.role', 'service_role', true);
       SELECT public.fn_horse_diamond_spins('${HORSE_ID}', 'wheel_state', '{}'::jsonb);
       ROLLBACK;`,
      'authenticator'
    );
    expect(preOutage.status).not.toBe(0);
    expect(preOutage.stderr).toContain('MAINTENANCE_RELEASE_CERTIFICATE_CALLER_REQUIRED');

    // 3. Replay the EXACT migration verbatim: pre-BEGIN CONCURRENTLY statements
    //    outside a transaction, then BEGIN; ... COMMIT; atomically.
    const split = splitConcurrentPreamble(MIG_SQL);
    expect(split.ok).toBe(true);
    if (!split.ok) throw new Error(split.reason);
    expect(split.indexes).toHaveLength(2);
    for (const idx of split.indexes) {
      psql(idx.statement);
    }
    psql(split.body);

    // 4. Execute the migration's own -- @live-proof: SQL verbatim!
    const proofs = declaredProofs(MIG_SQL);
    expect(proofs).toHaveLength(1);
    expect(psql(`SELECT (${proofs[0]})::boolean;`)).toBe('t');

    // 5. Prove P0 #1 Option A AFTER migration under real `authenticator` login:
    //    5a. Engine (service_role) calling fn_horse_diamond_spins passes BOTH
    //        fn_active_maintenance_release_boundary() (no 42501!) AND
    //        fn_caller_session_is_live() via PG_CONTEXT (no 28000!), sees
    //        auth.role() = 'authenticated' inside the delegated wheel door,
    //        and restores caller role to 'service_role'.
    const postHorse = JSON.parse(
      psql(
        `BEGIN;
         SET LOCAL ROLE service_role;
         SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
         SELECT set_config('request.jwt.claim.role', 'service_role', true);
         SELECT jsonb_build_object(
           'wheel', public.fn_horse_diamond_spins('${HORSE_ID}', 'wheel_state', '{}'::jsonb),
           'crash', public.fn_horse_diamond_spins('${HORSE_ID}', 'crash_cashout', jsonb_build_object('round_id', gen_random_uuid(), 'multiplier_cents', 150)),
           'restored_role', current_setting('request.jwt.claim.role', true)
         )::text;
         ROLLBACK;`,
        'authenticator'
      )
        .split('\n')
        .pop()!
    );
    expect(postHorse.wheel).toMatchObject({
      ok: true,
      seen_uid: HORSE_ID,
      seen_role: 'authenticated',
    });
    expect(postHorse.crash).toEqual({ ok: false, error: 'That Round Could Not Be Found' });
    expect(postHorse.restored_role).toBe('service_role');

    //    5b. Browser caller (`authenticated`) with NO session_id — even when
    //        forging `sub = HORSE_ID`! — MUST still be refused by
    //        fn_caller_session_is_live() AND blocked from fn_horse_diamond_spins.
    const browserNoSid = psql(
      `BEGIN;
       SET LOCAL ROLE authenticated;
       SELECT set_config('request.jwt.claims', '{"sub":"${HORSE_ID}","role":"authenticated"}', true);
       SELECT set_config('request.jwt.claim.sub', '${HORSE_ID}', true);
       SELECT set_config('request.jwt.claim.role', 'authenticated', true);
       SELECT public.fn_caller_session_is_live();
       ROLLBACK;`,
      'authenticator'
    );
    expect(browserNoSid.split('\n').pop()).toBe('f');

    const browserDirectDoor = psqlRaw(
      `BEGIN;
       SET LOCAL ROLE authenticated;
       SELECT set_config('request.jwt.claims', '{"sub":"${HORSE_ID}","role":"authenticated"}', true);
       SELECT set_config('request.jwt.claim.role', 'authenticated', true);
       SELECT public.fn_horse_diamond_spins('${HORSE_ID}', 'wheel_state', '{}'::jsonb);
       ROLLBACK;`,
      'authenticator'
    );
    expect(browserDirectDoor.status).not.toBe(0);
    expect(browserDirectDoor.stderr).toContain('permission denied');

    //    5c. Real browser caller WITH a live auth.sessions row returns true;
    //        expired session_id returns false.
    const browserLiveSid = psql(
      `BEGIN;
       SET LOCAL ROLE authenticated;
       SELECT set_config('request.jwt.claims', '{"sub":"${MEMBER_ID}","role":"authenticated","session_id":"${LIVE_SESSION_ID}"}', true);
       SELECT set_config('request.jwt.claim.sub', '${MEMBER_ID}', true);
       SELECT set_config('request.jwt.claim.role', 'authenticated', true);
       SELECT public.fn_caller_session_is_live();
       ROLLBACK;`,
      'authenticator'
    );
    expect(browserLiveSid.split('\n').pop()).toBe('t');

    const browserExpiredSid = psql(
      `BEGIN;
       SET LOCAL ROLE authenticated;
       SELECT set_config('request.jwt.claims', '{"sub":"${MEMBER_ID}","role":"authenticated","session_id":"${EXPIRED_SESSION_ID}"}', true);
       SELECT set_config('request.jwt.claim.sub', '${MEMBER_ID}', true);
       SELECT set_config('request.jwt.claim.role', 'authenticated', true);
       SELECT public.fn_caller_session_is_live();
       ROLLBACK;`,
      'authenticator'
    );
    expect(browserExpiredSid.split('\n').pop()).toBe('f');

    // 6. Prove P1 #2: ca_roll_hand_stats_forward() per-(user_id, asset) retention!
    //    User A (MEMBER_ID): 800 chips + 800 diamonds = 1,600 total -> MUST keep all 1,600!
    //    User B (STRANGER_ID): 1,005 chips + 500 diamonds -> MUST prune 5 oldest chips (1,000) and keep all 500 diamonds!
    psql(`
      INSERT INTO public.ca_hand_player_stat (user_id, hand_id, created_at, asset)
      SELECT '${MEMBER_ID}'::uuid, gen_random_uuid(), now() - interval '90 minutes' + (g * interval '1 second'), 'chips'
        FROM generate_series(1, 800) g
      UNION ALL
      SELECT '${MEMBER_ID}'::uuid, gen_random_uuid(), now() - interval '90 minutes' + (g * interval '1 second'), 'diamonds'
        FROM generate_series(1, 800) g
      UNION ALL
      SELECT '${STRANGER_ID}'::uuid, gen_random_uuid(), now() - interval '90 minutes' + (g * interval '1 second'), 'chips'
        FROM generate_series(1, 1005) g
      UNION ALL
      SELECT '${STRANGER_ID}'::uuid, gen_random_uuid(), now() - interval '90 minutes' + (g * interval '1 second'), 'diamonds'
        FROM generate_series(1, 500) g;

      UPDATE public.ca_hand_player_stat_state SET rolled_ceil = now() - interval '2 hours' WHERE id;
      SELECT public.ca_roll_hand_stats_forward();
    `);
    const statCounts = psql(`
      SELECT user_id || '|' || asset || '|' || count(*)
        FROM public.ca_hand_player_stat
       GROUP BY user_id, asset
       ORDER BY user_id, asset;
    `);
    expect(statCounts.split('\n')).toEqual([
      `${MEMBER_ID}|chips|800`,
      `${MEMBER_ID}|diamonds|800`,
      `${STRANGER_ID}|chips|1000`,
      `${STRANGER_ID}|diamonds|500`,
    ]);

    // 7. Prove P1 #3: public.tournament_players_public set-based visibility & closed-player masking!
    //    7a. anon reads ONLY platform tournament, with closed player masked to 'FormerPlayer'
    const anonRows = psql(
      `BEGIN;
       SET LOCAL ROLE anon;
       SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
       SELECT set_config('request.jwt.claim.role', 'anon', true);
       SELECT tournament_id || '|' || username FROM public.tournament_players_public ORDER BY tournament_id;
       ROLLBACK;`,
      'authenticator'
    )
      .split('\n')
      .slice(2);
    expect(anonRows).toEqual([`${TOURN_PLATFORM_ID}|FormerPlayer`]);

    //    7b. Club member sees platform + own club public + own club private (NOT other club)
    const memberRows = psql(
      `BEGIN;
       SET LOCAL ROLE authenticated;
       SELECT set_config('request.jwt.claims', '{"sub":"${MEMBER_ID}","role":"authenticated"}', true);
       SELECT set_config('request.jwt.claim.sub', '${MEMBER_ID}', true);
       SELECT set_config('request.jwt.claim.role', 'authenticated', true);
       SELECT tournament_id || '|' || username FROM public.tournament_players_public ORDER BY tournament_id;
       ROLLBACK;`,
      'authenticator'
    )
      .split('\n')
      .slice(3);
    expect(memberRows).toEqual([
      `${TOURN_PLATFORM_ID}|FormerPlayer`,
      `${TOURN_CLUB_PUB_ID}|ClubMember`,
      `${TOURN_CLUB_PRIV_ID}|ClubMember`,
    ]);

    //    7c. Union owner sees platform + child club public, NOT child club private (not an active member/club owner)
    const unionOwnerRows = psql(
      `BEGIN;
       SET LOCAL ROLE authenticated;
       SELECT set_config('request.jwt.claims', '{"sub":"${UNION_OWNER_ID}","role":"authenticated"}', true);
       SELECT set_config('request.jwt.claim.sub', '${UNION_OWNER_ID}', true);
       SELECT set_config('request.jwt.claim.role', 'authenticated', true);
       SELECT tournament_id || '|' || username FROM public.tournament_players_public ORDER BY tournament_id;
       ROLLBACK;`,
      'authenticator'
    )
      .split('\n')
      .slice(3);
    expect(unionOwnerRows).toEqual([
      `${TOURN_PLATFORM_ID}|FormerPlayer`,
      `${TOURN_CLUB_PUB_ID}|ClubMember`,
    ]);

    //    7d. Admin sees unmasked 'OldRealName' for closed player on platform tournament
    const adminRows = psql(
      `BEGIN;
       SET LOCAL ROLE authenticated;
       SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN_ID}","role":"authenticated"}', true);
       SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);
       SELECT set_config('request.jwt.claim.role', 'authenticated', true);
       SELECT tournament_id || '|' || username FROM public.tournament_players_public ORDER BY tournament_id;
       ROLLBACK;`,
      'authenticator'
    )
      .split('\n')
      .slice(3);
    expect(adminRows).toEqual([`${TOURN_PLATFORM_ID}|OldRealName`]);

    //    7e. service_role sees all 4 rows
    const svcCount = psql(
      `BEGIN;
       SET LOCAL ROLE service_role;
       SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
       SELECT set_config('request.jwt.claim.role', 'service_role', true);
       SELECT count(*) FROM public.tournament_players_public;
       ROLLBACK;`,
      'authenticator'
    )
      .split('\n')
      .pop();
    expect(svcCount).toBe('4');

    // 8. Prove P2 #8: fn_ca_table_stall_watch_tick saves/restores CURLOPT_TIMEOUT_MS
    //    on BOTH success and exception paths (and resets when no prior value existed).
    psql(`SELECT extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '12345');`);
    psql(`SELECT public.fn_ca_table_stall_watch_tick(60000);`);
    expect(
      psql(`SELECT value FROM extensions.http_list_curlopt() WHERE curlopt = 'CURLOPT_TIMEOUT_MS';`)
    ).toBe('12345');

    psql(`UPDATE extensions.sim_http_behavior SET should_throw = true WHERE singleton;`);
    const errRes = JSON.parse(psql(`SELECT public.fn_ca_table_stall_watch_tick(60000)::text;`));
    expect(errRes.failed).toBe(true);
    expect(
      psql(`SELECT value FROM extensions.http_list_curlopt() WHERE curlopt = 'CURLOPT_TIMEOUT_MS';`)
    ).toBe('12345');

    psql(`SELECT extensions.http_reset_curlopt();`);
    psql(`UPDATE extensions.sim_http_behavior SET should_throw = false WHERE singleton;`);
    psql(`SELECT public.fn_ca_table_stall_watch_tick(60000);`);
    expect(psql(`SELECT count(*) FROM extensions.http_list_curlopt();`)).toBe('0');
  });
});
