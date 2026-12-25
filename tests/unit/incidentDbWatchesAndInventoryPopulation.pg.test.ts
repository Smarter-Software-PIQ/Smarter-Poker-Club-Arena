/**
 * Real PostgreSQL 17 behavioral proofs for migration
 * 20261215160638_attention_watches_inventory_population_and_cashout_timeout.sql:
 *   1. fn_union_pnl_inventory_population sealed-boundary cache miss -> verified
 *      write-through -> cache hit -> tampered-row rejection fallback ->
 *      read-only transaction safety -> delta equivalence.
 *   2. fn_ca_engine_crash_watch_selfcheck concurrent advisory lock probe:
 *      fires at >90s when idle, defers between 90s and 150s while tick holds
 *      the exclusive lock, fires at >150s even if tick holds the lock, and
 *      never resolves an already-firing alert during deferral.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
    'supabase/migrations/20261215160638_attention_watches_inventory_population_and_cashout_timeout.sql'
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
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

function psql(sql: string) {
  const r = spawnSync(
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
  if (r.status !== 0) {
    throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  }
  return r.stdout.trim();
}

function extractFunction(sigPrefix: string): string {
  const idx = MIG_SQL.indexOf(`CREATE OR REPLACE FUNCTION ${sigPrefix}`);
  expect(idx, `missing CREATE OR REPLACE FUNCTION ${sigPrefix}`).toBeGreaterThan(-1);
  const end = MIG_SQL.indexOf('$function$;', idx);
  expect(end).toBeGreaterThan(idx);
  return MIG_SQL.slice(idx, end + '$function$;'.length);
}

beforeAll(() => {
  if (!PG_BIN)
    throw new Error(
      'PostgreSQL binaries required for incidentDbWatchesAndInventoryPopulation.pg.test.ts'
    );
  scratch = mkdtempSync(join(tmpdir(), 'ca-db-inc-'));
  socketDir = scratchPostgresSocket();
  const serverLog = join(scratch, 'pg.log');
  execFileSync(
    `${PG_BIN}/initdb`,
    ['-D', join(scratch, 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale'],
    {
      env,
      stdio: 'pipe',
    }
  );
  showServerLogWhenStartFails(serverLog, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      [
        '-D',
        join(scratch, 'd'),
        '-l',
        serverLog,
        '-o',
        scratchPostgresListenOptions(socketDir),
        '-w',
        'start',
      ],
      { env, stdio: 'pipe' }
    )
  );
  started = true;

  psql(`
    CREATE SCHEMA smarter_private;
    CREATE SCHEMA cron;
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN;

    CREATE TABLE cron.job (jobid bigint PRIMARY KEY, jobname text, schedule text, command text, active boolean DEFAULT true);
    INSERT INTO cron.job VALUES (603, 'ca-engine-crash-watch-15s', '15 seconds', 'SELECT 1', true);

    CREATE TABLE smarter_private.ca_engine_crash_watch_state (
      watch_key text PRIMARY KEY, last_run_at timestamptz, silent_event_key text
    );
    INSERT INTO smarter_private.ca_engine_crash_watch_state VALUES ('live', clock_timestamp() - interval '100 seconds', NULL);

    CREATE TABLE public._alert_log (id serial, src text, k text, name text, status text, sev text, payload jsonb);
    CREATE FUNCTION public.fn_record_operational_alert(p_src text, p_key text, p_name text, p_status text, p_sev text, p_payload jsonb)
      RETURNS void LANGUAGE plpgsql AS $f$
    BEGIN
      INSERT INTO public._alert_log(src, k, name, status, sev, payload) VALUES (p_src, p_key, p_name, p_status, p_sev, p_payload);
    END $f$;
    CREATE FUNCTION smarter_private.ca_engine_crash_chicago(p_ts timestamptz) RETURNS text LANGUAGE sql AS $f$
      SELECT COALESCE(to_char(p_ts AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD HH24:MI:SS'), 'never')
    $f$;

    CREATE TABLE public.union_pnl_inventory_capture (singleton boolean PRIMARY KEY, captured_at timestamptz NOT NULL);
    INSERT INTO public.union_pnl_inventory_capture VALUES (true, '2026-09-20 00:00:00+00');
    CREATE TABLE public.union_pnl_inventory_checkpoints (
      boundary timestamptz PRIMARY KEY, result_md5 text
    );
    CREATE TABLE public.union_pnl_inventory_published_rows (
      boundary timestamptz, source_name text, row_id uuid, latest_event_id bigint, first_operation text, after_row jsonb
    );
    CREATE TABLE public.union_pnl_inventory_published_issues (
      boundary timestamptz, source_name text, row_id uuid, event_id bigint
    );
    CREATE TABLE public.union_pnl_inventory_events (
      event_id bigint PRIMARY KEY, source_name text, row_id uuid, observed_at timestamptz,
      operation text, before_row jsonb, after_row jsonb
    );
    CREATE FUNCTION public.fn_union_pnl_inventory_state(p_base timestamptz, p_at timestamptz)
      RETURNS TABLE(o_kind text, o_source_name text, o_row_id uuid, o_event_id bigint, o_first_operation text, o_after_row jsonb)
      LANGUAGE plpgsql AS $f$
    BEGIN
      IF p_at IS NULL OR NOT isfinite(p_at) OR (p_base IS NOT NULL AND (NOT isfinite(p_base) OR p_base>p_at)) THEN
        RAISE EXCEPTION 'invalid_inventory_state_window' USING ERRCODE='22023';
      END IF;
      RETURN QUERY
      SELECT 'row'::text, r.source_name, r.row_id, r.latest_event_id, r.first_operation, r.after_row
        FROM public.union_pnl_inventory_published_rows r WHERE r.boundary = p_base
      UNION ALL
      SELECT 'issue'::text, i.source_name, i.row_id, i.event_id, NULL::text, NULL::jsonb
        FROM public.union_pnl_inventory_published_issues i WHERE i.boundary = p_base;
    END $f$;

    CREATE TABLE smarter_private.union_pnl_inventory_sealed_populations (
      boundary timestamptz PRIMARY KEY,
      projection jsonb NOT NULL,
      projection_md5 text NOT NULL CHECK (projection_md5 = md5(projection::text)),
      saved_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );

    INSERT INTO public.union_pnl_inventory_published_rows VALUES
      ('2026-12-14 08:00:00+00', 'union_clubs', '00000000-0000-0000-0000-000000000001', 10, 'baseline', '{"union_id":"u1","club_id":"c1"}'::jsonb),
      ('2026-12-14 08:00:00+00', 'tables', '00000000-0000-0000-0000-000000000002', 11, 'INSERT', '{"id":"t1","tournament_id":null}'::jsonb),
      ('2026-12-14 08:00:00+00', 'table_seats', '00000000-0000-0000-0000-000000000004', 13, 'INSERT', '{"id":"s1","left_at":null,"stack":100}'::jsonb),
      ('2026-12-14 08:00:00+00', 'table_seats', '00000000-0000-0000-0000-000000000005', 14, 'INSERT', '{"id":"s2","left_at":"2026-12-14T01:00:00Z","stack":0}'::jsonb),
      ('2026-12-14 08:00:00+00', 'tournaments', '00000000-0000-0000-0000-000000000010', 17, 'INSERT', '{"id":"open","status":"REGISTERING"}'::jsonb),
      ('2026-12-14 08:00:00+00', 'tournaments', '00000000-0000-0000-0000-000000000011', 18, 'INSERT', '{"id":"done","status":"COMPLETED"}'::jsonb),
      ('2026-12-14 08:00:00+00', 'tournament_players', '00000000-0000-0000-0000-000000000020', 19, 'INSERT', '{"tournament_id":"00000000-0000-0000-0000-000000000010","chips":1000}'::jsonb),
      ('2026-12-14 08:00:00+00', 'tournament_players', '00000000-0000-0000-0000-000000000021', 20, 'INSERT', '{"tournament_id":"00000000-0000-0000-0000-000000000011","chips":0}'::jsonb);
  `);

  psql(extractFunction('public.fn_union_pnl_inventory_population(p_base'));
  psql(extractFunction('public.fn_ca_engine_crash_watch_selfcheck()'));
});

afterAll(() => {
  if (started && PG_BIN) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', '-w', 'stop'], {
      env,
    });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('incident 20261215160638 behavioral PostgreSQL 17 proofs', () => {
  it('fn_union_pnl_inventory_population matches delta, populates verified sealed store, rejects tampered cache, and runs read-only', () => {
    const delta = psql(
      "SELECT public.fn_union_pnl_inventory_population('2026-12-14 08:00:00+00', '2026-12-14 09:00:00+00')::text;"
    );
    const md5Hex = createHash('md5').update(delta).digest('hex');
    psql(
      `INSERT INTO public.union_pnl_inventory_checkpoints(boundary, result_md5) VALUES ('2026-12-14 08:00:00+00', '${md5Hex}');`
    );

    const miss = psql(
      "SELECT public.fn_union_pnl_inventory_population('2026-12-14 08:00:00+00', '2026-12-14 08:00:00+00')::text;"
    );
    expect(miss).toBe(delta);
    expect(
      psql('SELECT count(*) FROM smarter_private.union_pnl_inventory_sealed_populations;')
    ).toBe('1');
    expect(psql("SELECT current_setting('enable_indexscan');")).toBe('on');

    const hit = psql(
      "SELECT public.fn_union_pnl_inventory_population('2026-12-14 08:00:00+00', '2026-12-14 08:00:00+00')::text;"
    );
    expect(hit).toBe(delta);

    // Tampering with stored projection must be rejected (md5 mismatch vs checkpoints.result_md5)
    psql(
      "UPDATE smarter_private.union_pnl_inventory_sealed_populations SET projection = '{}'::jsonb, projection_md5 = md5('{}'::jsonb::text);"
    );
    const afterTamper = psql(
      "SELECT public.fn_union_pnl_inventory_population('2026-12-14 08:00:00+00', '2026-12-14 08:00:00+00')::text;"
    );
    expect(afterTamper).toBe(delta);

    // Read-only transaction must succeed cleanly
    const ro = psql(
      "BEGIN TRANSACTION READ ONLY; SELECT public.fn_union_pnl_inventory_population('2026-12-14 08:00:00+00', '2026-12-14 08:00:00+00')::text; COMMIT;"
    );
    expect(ro).toBe(delta);
  });

  it('fn_ca_engine_crash_watch_selfcheck defers 90s-150s when tick holds lock, fires when idle or >150s, and never resolves during deferral', async () => {
    // 100s stale & idle -> MUST fire
    const r1 = JSON.parse(psql('SELECT public.fn_ca_engine_crash_watch_selfcheck()::text;'));
    expect(r1.ok).toBe(false);
    expect(r1.deferred_tick_in_flight).toBe(false);
    expect(psql("SELECT count(*) FROM public._alert_log WHERE status = 'firing';")).toBe('1');

    // Hold the exact exclusive tick advisory lock from a second session
    const bg = spawn(
      `${PG_BIN}/psql`,
      [
        '-X',
        '-qAt',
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
    try {
      await new Promise<void>((res, rej) => {
        bg.stdout.on('data', (d) => {
          if (String(d).includes('LOCKED')) res();
        });
        bg.on('error', rej);
        bg.stdin.write(
          "BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('ca-engine-crash-watch-tick', 0)); SELECT 'LOCKED';\n"
        );
      });

      // Already-firing alert must NOT resolve while deferred at 100s
      const rAlreadyFiring = JSON.parse(
        psql('SELECT public.fn_ca_engine_crash_watch_selfcheck()::text;')
      );
      expect(rAlreadyFiring.deferred_tick_in_flight).toBe(true);
      expect(psql("SELECT count(*) FROM public._alert_log WHERE status = 'resolved';")).toBe('0');

      // Reset to clean state, 100s stale + tick in flight -> MUST defer and NOT fire
      psql(
        "UPDATE smarter_private.ca_engine_crash_watch_state SET silent_event_key = NULL, last_run_at = clock_timestamp() - interval '100 seconds'; DELETE FROM public._alert_log;"
      );
      const rDeferred = JSON.parse(
        psql('SELECT public.fn_ca_engine_crash_watch_selfcheck()::text;')
      );
      expect(rDeferred.ok).toBe(true);
      expect(rDeferred.deferred_tick_in_flight).toBe(true);
      expect(psql('SELECT count(*) FROM public._alert_log;')).toBe('0');

      // 160s stale + tick still holding lock -> MUST fire (stuck tick!)
      psql(
        "UPDATE smarter_private.ca_engine_crash_watch_state SET last_run_at = clock_timestamp() - interval '160 seconds';"
      );
      const rStuck = JSON.parse(psql('SELECT public.fn_ca_engine_crash_watch_selfcheck()::text;'));
      expect(rStuck.ok).toBe(false);
      expect(rStuck.deferred_tick_in_flight).toBe(false);
      expect(psql("SELECT count(*) FROM public._alert_log WHERE status = 'firing';")).toBe('1');
    } finally {
      bg.stdin.write('ROLLBACK;\n\\q\n');
      bg.stdin.end();
    }
  });
});
