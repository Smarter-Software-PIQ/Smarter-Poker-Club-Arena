/**
 * LAW: A HORSE PAIR IS NEVER A LIGHTNING OR COLLUSION SIGNAL (2026-12-23).
 *
 * Owner ruling (Dan, 2026-12-22): "there can never be collusion if its against a horse".
 *
 * WHY THIS BROKE:
 *   1. public.fn_lightning_integrity_scan still scanned Horses in pair CTEs
 *      (lightning_hand_player and lightning_pool_session COORDINATED_JOIN_LEAVE)
 *      and in its ca_collusion_signals mirror, letting Horse pairs consume the
 *      c_max_signals = 500 cap;
 *   2. 21 Horse pair rows in public.lightning_integrity_signal with status = 'reviewed'
 *      remained non-cleared;
 *   3. public.ca_collusion_signals had no trigger refusing Horse pairs.
 *
 * Runs the shipped migration on a real scratch PostgreSQL 17 instance, starting
 * from the exact installed body of fn_lightning_integrity_scan (md5 5454a367...),
 * proves the old body flags a Horse pair (COORDINATED_JOIN_LEAVE), applies the
 * migration, and proves Horse pairs are excluded while single-player findings
 * and real two-person pairs stay intact.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const REPO_ROOT = resolve(__dirname, '..');
const MIGRATIONS = resolve(REPO_ROOT, 'supabase/migrations');
const BOOTSTRAP = resolve(REPO_ROOT, 'supabase/bootstrap/pokeriq-20261203.sql');

const migrationFile = readdirSync(MIGRATIONS).find((f) =>
  f.endsWith('_a_horse_is_never_a_lightning_or_collusion_signal.sql')
);
if (!migrationFile) throw new Error('Horse lightning/collusion migration not found');
const MIGRATION_SQL = readFileSync(join(MIGRATIONS, migrationFile), 'utf8');

function extractBootstrapFn(): string {
  const sql = readFileSync(BOOTSTRAP, 'utf8');
  const start = sql.indexOf('CREATE FUNCTION public.fn_lightning_integrity_scan(');
  if (start < 0) throw new Error('fn_lightning_integrity_scan not found in bootstrap');
  const endMarker = '\n$$;\n';
  const end = sql.indexOf(endMarker, start);
  if (end < 0) throw new Error('fn_lightning_integrity_scan terminator not found in bootstrap');
  return sql.slice(start, end + endMarker.length);
}

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));

const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

let scratch = '';
let socketDir = '';
let started = false;

function run(sql: string) {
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
      'postgres',
      '-d',
      'postgres',
    ],
    { input: sql, encoding: 'utf8', env }
  );
}

function psql(sql: string): string {
  const r = run(sql);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const CLUSTER = '00000000-0000-0000-0000-0000000000c1';
const P1 = '00000000-0000-0000-0000-0000000000a1';
const P2 = '00000000-0000-0000-0000-0000000000a2';
const H1 = '00000000-0000-0000-0000-0000000000b1';
const H2 = '00000000-0000-0000-0000-0000000000b2';

describe('a Horse pair is never a Lightning or collusion signal', () => {
  beforeAll(() => {
    if (!PG_BIN) throw new Error('PostgreSQL binaries (initdb/pg_ctl/psql) are required');
    scratch = mkdtempSync(join(tmpdir(), 'ca-horse-lightning-'));
    socketDir = scratchPostgresSocket(scratch);
    const dataDir = join(scratch, 'pgdata');
    const logFile = join(scratch, 'pg.log');
    execFileSync(`${PG_BIN}/initdb`, ['-D', dataDir, '-U', 'postgres', '--auth=trust'], {
      env,
      stdio: 'pipe',
    });
    const up = spawnSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', dataDir, '-l', logFile, '-o', scratchPostgresListenOptions(socketDir), 'start'],
      { env, encoding: 'utf8' }
    );
    if (up.status !== 0) {
      throw new Error(
        showServerLogWhenStartFails(logFile, up.stderr || up.stdout || 'pg_ctl start failed')
      );
    }
    started = true;

    psql(`
      CREATE SCHEMA IF NOT EXISTS smarter_private;
      CREATE ROLE anon;
      CREATE ROLE authenticated;

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        is_horse boolean NOT NULL DEFAULT false,
        referred_by uuid
      );
      CREATE TABLE public.cash_games (
        id uuid PRIMARY KEY,
        bb numeric NOT NULL DEFAULT 1
      );
      CREATE TABLE public.lightning_hand (
        hand_id uuid PRIMARY KEY,
        cluster_id uuid NOT NULL,
        formed_at timestamptz NOT NULL,
        settled_at timestamptz
      );
      CREATE TABLE public.lightning_hand_player (
        hand_id uuid NOT NULL,
        player_id uuid NOT NULL,
        net_result numeric
      );
      CREATE TABLE public.lightning_pool_session (
        id uuid PRIMARY KEY,
        cluster_id uuid NOT NULL,
        player_id uuid NOT NULL,
        entered_at timestamptz NOT NULL,
        exited_at timestamptz,
        exit_reason text
      );
      CREATE TABLE public.cash_cluster_epoch (
        cluster_id uuid NOT NULL,
        started_at timestamptz NOT NULL
      );
      CREATE TABLE public.user_sessions (
        user_id uuid NOT NULL,
        ip_address text
      );
      CREATE TABLE public.lightning_integrity_signal (
        id bigserial PRIMARY KEY,
        cluster_id uuid NOT NULL,
        pattern_type text NOT NULL,
        source text NOT NULL,
        player_a uuid NOT NULL,
        player_b uuid,
        window_start timestamptz NOT NULL,
        window_end timestamptz NOT NULL,
        suspicion_score smallint NOT NULL,
        severity text NOT NULL,
        evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text NOT NULL DEFAULT 'open',
        detected_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        reviewed_by uuid,
        reviewed_at timestamptz,
        notes text,
        CONSTRAINT lightning_integrity_signal_review_shape CHECK ((reviewed_at IS NULL) = (reviewed_by IS NULL)),
        CONSTRAINT lightning_integrity_signal_status_known CHECK (status = ANY (ARRAY['open','reviewed','cleared','actioned'])),
        UNIQUE (cluster_id, pattern_type, window_start, window_end, player_a, player_b)
      );
      CREATE TABLE public.ca_collusion_signals (
        id bigserial PRIMARY KEY,
        detected_at timestamptz NOT NULL DEFAULT now(),
        window_days integer NOT NULL,
        user_a uuid NOT NULL,
        user_b uuid NOT NULL,
        hands_together integer NOT NULL,
        gross_flow numeric NOT NULL,
        net_flow numeric NOT NULL,
        direction_ratio numeric NOT NULL,
        both_cert boolean NOT NULL DEFAULT false,
        detail jsonb NOT NULL DEFAULT '{}'::jsonb
      );
      CREATE UNIQUE INDEX ca_collusion_signals_lightning_uidx
        ON public.ca_collusion_signals ((detail ->> 'lightning_signal_id'))
        WHERE ((detail ->> 'signal') = 'lightning_chip_flow');

      CREATE FUNCTION public.fn_ca_is_cert_account(uuid) RETURNS boolean
        LANGUAGE sql STABLE AS $$ SELECT false $$;

      INSERT INTO public.profiles (id, is_horse) VALUES
        ('${P1}', false),
        ('${P2}', false),
        ('${H1}', true),
        ('${H2}', true);
      INSERT INTO public.cash_games (id, bb) VALUES ('${CLUSTER}', 1);
    `);

    psql(extractBootstrapFn());
  });

  afterAll(() => {
    if (started && PG_BIN) {
      spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'pgdata'), '-m', 'fast', 'stop'], {
        env,
        stdio: 'pipe',
      });
    }
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  it('old body flags Horse pairs; migration excludes Horse pairs, preserves single-player signals, closes reviewed Horse pairs, and guards ca_collusion_signals', () => {
    const preMd5 = psql(
      `SELECT md5(pg_get_functiondef('public.fn_lightning_integrity_scan(uuid,timestamp with time zone,timestamp with time zone)'::regprocedure));`
    );
    expect(preMd5).toBe('5454a3674ac80ebd920507464d224de5');

    // Seed 3 coordinated join/leave sessions for (P1, H1) and (P1, P2), plus a 14h single-player session for H1,
    // plus a pre-existing 'reviewed' Horse pair row and an 'open' single-player Horse SESSION_LENGTH row.
    psql(`
      INSERT INTO public.lightning_pool_session (id, cluster_id, player_id, entered_at, exited_at, exit_reason) VALUES
        ('10000000-0000-0000-0000-000000000001', '${CLUSTER}', '${P1}', '2026-12-22T01:00:00Z', '2026-12-22T01:10:00Z', 'stop_playing'),
        ('10000000-0000-0000-0000-000000000002', '${CLUSTER}', '${H1}', '2026-12-22T01:00:02Z', '2026-12-22T01:10:02Z', 'stop_playing'),
        ('10000000-0000-0000-0000-000000000003', '${CLUSTER}', '${P2}', '2026-12-22T01:00:01Z', '2026-12-22T01:10:01Z', 'stop_playing'),
        ('10000000-0000-0000-0000-000000000004', '${CLUSTER}', '${P1}', '2026-12-22T02:00:00Z', '2026-12-22T02:10:00Z', 'stop_playing'),
        ('10000000-0000-0000-0000-000000000005', '${CLUSTER}', '${H1}', '2026-12-22T02:00:02Z', '2026-12-22T02:10:02Z', 'stop_playing'),
        ('10000000-0000-0000-0000-000000000006', '${CLUSTER}', '${P2}', '2026-12-22T02:00:01Z', '2026-12-22T02:10:01Z', 'stop_playing'),
        ('10000000-0000-0000-0000-000000000007', '${CLUSTER}', '${P1}', '2026-12-22T03:00:00Z', '2026-12-22T03:10:00Z', 'stop_playing'),
        ('10000000-0000-0000-0000-000000000008', '${CLUSTER}', '${H1}', '2026-12-22T03:00:02Z', '2026-12-22T03:10:02Z', 'stop_playing'),
        ('10000000-0000-0000-0000-000000000009', '${CLUSTER}', '${P2}', '2026-12-22T03:00:01Z', '2026-12-22T03:10:01Z', 'stop_playing');

      INSERT INTO public.lightning_integrity_signal
        (cluster_id, pattern_type, source, player_a, player_b, window_start, window_end, suspicion_score, severity, status, reviewed_by, reviewed_at)
      VALUES
        ('${CLUSTER}', 'TIMING_CORRELATION', 'engine', '${P1}', '${H1}', '2026-12-21T00:00:00Z', '2026-12-21T01:00:00Z', 75, 'high', 'reviewed', '${P2}', now()),
        ('${CLUSTER}', 'SESSION_LENGTH', 'scan', '${H1}', NULL, '2026-12-21T00:00:00Z', '2026-12-21T14:00:00Z', 60, 'medium', 'open', NULL, NULL);
    `);

    // FAIL-BEFORE: old scan flags Horse pair (P1, H1) in COORDINATED_JOIN_LEAVE.
    psql(
      `SELECT public.fn_lightning_integrity_scan('${CLUSTER}', '2026-12-22T00:00:00Z', '2026-12-22T04:00:00Z');`
    );
    expect(
      psql(
        `SELECT count(*) FROM public.lightning_integrity_signal WHERE pattern_type = 'COORDINATED_JOIN_LEAVE' AND '${H1}' IN (player_a, player_b);`
      )
    ).toBe('2');

    // Apply the migration.
    psql(MIGRATION_SQL);

    // 1. Existing reviewed & open Horse pair rows are cleared; single-player Horse SESSION_LENGTH stays open.
    expect(
      psql(
        `SELECT count(*) FROM public.lightning_integrity_signal WHERE player_b IS NOT NULL AND status <> 'cleared' AND ('${H1}' IN (player_a, player_b) OR '${H2}' IN (player_a, player_b));`
      )
    ).toBe('0');
    expect(
      psql(
        `SELECT count(*) FROM public.lightning_integrity_signal WHERE pattern_type = 'SESSION_LENGTH' AND player_a = '${H1}' AND player_b IS NULL AND status = 'open';`
      )
    ).toBe('1');

    // 2. Re-running scan in a new window writes 0 COORDINATED_JOIN_LEAVE rows naming a Horse, 1 for (P1, P2).
    psql(`
      DELETE FROM public.lightning_integrity_signal WHERE pattern_type = 'COORDINATED_JOIN_LEAVE';
      SELECT public.fn_lightning_integrity_scan('${CLUSTER}', '2026-12-22T00:00:00Z', '2026-12-22T04:00:00Z');
    `);
    expect(
      psql(
        `SELECT count(*) FROM public.lightning_integrity_signal WHERE pattern_type = 'COORDINATED_JOIN_LEAVE' AND '${H1}' IN (player_a, player_b);`
      )
    ).toBe('0');
    expect(
      psql(
        `SELECT count(*) FROM public.lightning_integrity_signal WHERE pattern_type = 'COORDINATED_JOIN_LEAVE' AND player_a = '${P1}' AND player_b = '${P2}';`
      )
    ).toBe('1');

    // 3. Multi-row INSERT into ca_collusion_signals skips Horse pairs and keeps Person-Person pairs.
    psql(`
      INSERT INTO public.ca_collusion_signals
        (window_days, user_a, user_b, hands_together, gross_flow, net_flow, direction_ratio, both_cert)
      VALUES
        (7, '${P1}', '${H1}', 30, 10000, 9000, 0.9, false),
        (7, '${H1}', '${H2}', 30, 10000, 9000, 0.9, false),
        (7, '${P1}', '${P2}', 30, 10000, 9000, 0.9, false);
    `);
    expect(psql(`SELECT count(*) FROM public.ca_collusion_signals;`)).toBe('1');

    // 4. UPDATE mutating a ca_collusion_signals row to name a Horse raises 23514.
    const mutateRes = run(
      `UPDATE public.ca_collusion_signals SET user_b = '${H1}' WHERE user_a = '${P1}';`
    );
    expect(mutateRes.status).not.toBe(0);
    expect(mutateRes.stderr).toContain('a pair that includes a Horse is never a collusion signal');
  });
});
