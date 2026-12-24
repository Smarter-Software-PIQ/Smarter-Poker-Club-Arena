/**
 * LAW: THE DAILY COLLUSION SCAN SKIPS A HORSE PAIR (2026-12-22).
 *
 * Dan, 2026-12-22: "there can never be collusion if its against a horse".
 *
 * WHY THIS BROKE: public.fn_ca_collusion_scan wrote a ca_collusion_signals row
 * for every pair with a one-directional chip flow and never asked who the
 * players were. Of the 5,011 rows it wrote in the 14 days to 2026-12-22, 5,007
 * were between two Horses, 4 named a person and a Horse, and none was between
 * two people.
 *
 * Runs the shipped migration on a real scratch PostgreSQL against a function
 * with the production pair-flow shape (directed, pairflow, qualified). The
 * production md5 pins are swapped for the stand-in's own, computed the way the
 * migration's author computed them: md5 of the installed text with the one
 * clause replaced.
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

const MIGRATIONS = resolve(__dirname, '../supabase/migrations');
const file = readdirSync(MIGRATIONS).find((f) =>
  f.endsWith('_the_daily_collusion_scan_skips_a_horse_pair.sql')
);
if (!file) throw new Error('the migration is missing');
const NEW = readFileSync(join(MIGRATIONS, file), 'utf8');
const PRE = '41c09223092dc82931bd5bf7ef17fd8e';
const POST = 'fa74caeb2eb4e6c6f35bcd6cdf14ce36';
const literal = (name: string) => new RegExp(`${name} constant text :=\\n'([^']*)';`).exec(NEW)![1];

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
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir],
      ...['-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
}
function psql(sql: string) {
  const r = run(sql);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const P1 = '00000000-0000-0000-0000-0000000000a1';
const P2 = '00000000-0000-0000-0000-0000000000a2';
const P3 = '00000000-0000-0000-0000-0000000000a3';
const H1 = '00000000-0000-0000-0000-0000000000b1';
const H2 = '00000000-0000-0000-0000-0000000000b2';
/** Thirty pots of 400 chips that all went one way: over every threshold. */
const flow = (winner: string, loser: string) =>
  `INSERT INTO public.ca_hand_transfers (winner_id, loser_id, amount, played_at)
   SELECT '${winner}', '${loser}', 400, now() - interval '1 hour' FROM generate_series(1, 30);`;
const signals = () =>
  psql(`SELECT user_a, user_b FROM public.ca_collusion_signals ORDER BY 1, 2;`)
    .split('\n')
    .filter(Boolean);
const md5Of = (expr: string) => psql(`SELECT md5(${expr});`);
const DEF = "pg_get_functiondef('public.fn_ca_collusion_scan(integer)'::regprocedure)";

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-scan-horse-'));
  socketDir = scratchPostgresSocket();
  const data = join(scratch, 'd');
  const log = join(scratch, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  psql(`
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
    INSERT INTO public.profiles VALUES
      ('${P1}', false), ('${P2}', false), ('${P3}', NULL), ('${H1}', true), ('${H2}', true);
    CREATE TABLE public.ca_hand_transfers (
      winner_id uuid, loser_id uuid, amount numeric, played_at timestamptz);
    CREATE TABLE public.ca_collusion_signals (
      window_days integer, user_a uuid, user_b uuid, hands_together bigint,
      gross_flow numeric, net_flow numeric, direction_ratio numeric);
    -- The production pair-flow shape, without the certification and incident tail.
    CREATE FUNCTION public.fn_ca_collusion_scan(p_days integer DEFAULT 7)
     RETURNS jsonb
     LANGUAGE plpgsql
     SECURITY DEFINER
     SET search_path TO 'public'
    AS $function$
DECLARE
  v_since timestamptz := now() - make_interval(days => GREATEST(p_days, 0));
  v_flagged int := 0;
BEGIN
  WITH directed AS MATERIALIZED (
    SELECT t.winner_id,
           t.loser_id,
           count(*)      AS cnt,
           sum(t.amount) AS gross
      FROM public.ca_hand_transfers t
     WHERE t.played_at > v_since
       AND t.loser_id IS NOT NULL
       AND t.amount > 0
       AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = t.winner_id)
     GROUP BY t.winner_id, t.loser_id
  ),
  pairflow AS MATERIALIZED (
    SELECT LEAST(d.winner_id, d.loser_id)    AS ua,
           GREATEST(d.winner_id, d.loser_id) AS ub,
           sum(d.cnt)::bigint                AS hands_together,
           sum(d.gross)                      AS gross_flow,
           sum(CASE WHEN d.winner_id < d.loser_id THEN d.gross ELSE -d.gross END) AS net_to_ua
      FROM directed d
     GROUP BY 1, 2
  ),
  qualified AS MATERIALIZED (
    SELECT CASE WHEN net_to_ua >= 0 THEN ua ELSE ub END AS receiver,
           CASE WHEN net_to_ua >= 0 THEN ub ELSE ua END AS sender,
           hands_together,
           gross_flow,
           abs(net_to_ua) AS net_flow,
           round(abs(net_to_ua) / NULLIF(gross_flow, 0), 3) AS direction_ratio
      FROM pairflow
     WHERE hands_together >= 20
       AND abs(net_to_ua) >= 5000
       AND abs(net_to_ua) / NULLIF(gross_flow, 0) > 0.8
  ),
  inserted AS (
    INSERT INTO public.ca_collusion_signals
      (window_days, user_a, user_b, hands_together, gross_flow, net_flow, direction_ratio)
    SELECT p_days, q.receiver, q.sender, q.hands_together, q.gross_flow, q.net_flow, q.direction_ratio
      FROM qualified q
    RETURNING 1
  )
  SELECT count(*)::int INTO v_flagged FROM inserted;
  RETURN jsonb_build_object('ok', true, 'window_days', p_days, 'pairs_flagged', v_flagged);
END $function$;
    ${flow(P1, P2)} ${flow(P3, H1)} ${flow(H2, P2)} ${flow(H1, H2)}
  `);
}, 120_000);

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('the daily collusion scan skips a Horse pair', () => {
  it('the shape it replaces wrote a signal for every pair, Horses included', () => {
    expect(psql(`SELECT public.fn_ca_collusion_scan(7) ->> 'pairs_flagged';`)).toBe('4');
    psql(`TRUNCATE public.ca_collusion_signals;`);
  });

  it('the shipped migration installs on its own pins, probe included', () => {
    const lit = (text: string) => `$anchor$${text}$anchor$`;
    const pre = md5Of(DEF);
    const post = md5Of(`replace(${DEF}, ${lit(literal('c_old'))}, ${lit(literal('c_new'))})`);
    expect(NEW.split(PRE)).toHaveLength(3);
    expect(NEW.split(POST)).toHaveLength(3);
    const r = run(NEW.replaceAll(PRE, pre).replaceAll(POST, post));
    expect(r.status, r.stderr).toBe(0);
    expect(md5Of(DEF)).toBe(post);
  });

  it('only the pair of two people is written', () => {
    expect(psql(`SELECT public.fn_ca_collusion_scan(7) ->> 'pairs_flagged';`)).toBe('1');
    expect(signals()).toEqual([`${P1}|${P2}`]);
  });

  it('a second run of the migration refuses instead of patching twice', () => {
    const r = run(NEW.replaceAll(PRE, md5Of(DEF)));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('anchor failed');
  });

  it('the file declares the md5 it leaves installed and proves the function before commit', () => {
    expect(NEW).toMatch(/^-- @live-proof: md5\(pg_get_functiondef\('public\.fn_ca_collusion_scan\(integer\)'::regprocedure\)\) = 'fa74caeb2eb4e6c6f35bcd6cdf14ce36'$/m);
    expect(NEW).toContain('-- @probe-for: public.fn_ca_collusion_scan');
    expect(NEW).toContain('PERFORM public.fn_ca_collusion_scan(0);');
  });
});
