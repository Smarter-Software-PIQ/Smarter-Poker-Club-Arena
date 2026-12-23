/**
 * LAW: NO DETECTOR RECORDS A HORSE PAIR AS COLLUSION (2026-12-22).
 *
 * Dan, 2026-12-22: "there can never be collusion if its against a horse".
 *
 * WHY THIS BROKE: lightning_integrity_signal held 371 pair findings, every one
 * between two Horses, 246 of them open, and the daily duel scan
 * (fn_ca_duel_pairing_scan) never asked whether one of its two accounts is a Horse.
 *
 * Runs the shipped migration on a real scratch PostgreSQL, on the duel scan as
 * 20260901180000 ships it. Production's copy has the same statements with other
 * comments, so the two md5 pins are swapped for this copy's own, computed the way
 * the migration's author computed them: md5 of the text with the one clause added.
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
const read = (suffix: string) => {
  const file = readdirSync(MIGRATIONS).find((f) => f.endsWith(suffix));
  if (!file) throw new Error(`migration ${suffix} not found`);
  return readFileSync(join(MIGRATIONS, file), 'utf8');
};
const NEW = read('_no_detector_records_a_horse_pair_as_collusion.sql');
const PRE = 'a8ae3ead6251f53cfabafa8f871fe657';
const POST = 'd6b024f065908d30c5dc9726d57a6a8a';
const literal = (name: string) => new RegExp(`${name} constant text :=\\n'([^']*)';`).exec(NEW)![1];
const DUEL_FILE = read('_ca_duel_repeat_pairing_signal.sql');
const duelAt = DUEL_FILE.search(/CREATE OR REPLACE FUNCTION public\.fn_ca_duel_pairing_scan\s*\(/i);
const tag = /AS (\$[a-z_]*\$)/i.exec(DUEL_FILE.slice(duelAt))![1];
const bodyAt = DUEL_FILE.indexOf(tag, duelAt) + tag.length;
const DUEL = DUEL_FILE.slice(duelAt, DUEL_FILE.indexOf(tag, bodyAt) + tag.length) + ';';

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
/** Ten heads-up duels the same player always wins: over both thresholds. */
const duels = (winner: string, loser: string) => `
  WITH t AS (
    INSERT INTO public.tournaments (max_players, status, started_at, buy_in_amount)
    SELECT 2, 'COMPLETED', now() - interval '1 hour', 100 FROM generate_series(1, 10) RETURNING id)
  INSERT INTO public.tournament_players (tournament_id, user_id, position)
  SELECT t.id, p.u::uuid, p.pos FROM t, (VALUES ('${winner}', 1), ('${loser}', 2)) p(u, pos);`;
const finding = (pattern: string, a: string, b: string | null) =>
  `('${pattern}', '${a}', ${b ? `'${b}'` : 'NULL'})`;
const FINDINGS = `INSERT INTO public.lightning_integrity_signal (pattern_type, player_a, player_b) VALUES
  ${finding('TIMING_CORRELATION', H1, H2)}, ${finding('CHIP_FLOW', P1, H1)},
  ${finding('PAIRING_CONCENTRATION', P1, P2)}, ${finding('SESSION_LENGTH', H1, null)},
  ${finding('CHIP_FLOW', P2, P3)};`;
const lightning = (status: string) =>
  psql(`SELECT pattern_type || ':' || count(*) FROM public.lightning_integrity_signal
         WHERE status = '${status}' GROUP BY pattern_type ORDER BY pattern_type;`)
    .split('\n')
    .filter(Boolean);
const signals = () =>
  psql(`SELECT user_a, user_b FROM public.ca_collusion_signals ORDER BY 1, 2;`)
    .split('\n')
    .filter(Boolean);
const DEF = "pg_get_functiondef('public.fn_ca_duel_pairing_scan(integer)'::regprocedure)";
const md5Of = (expr: string) => psql(`SELECT md5(${expr});`);
const incidents = () => Number(psql(`SELECT count(*) FROM public.raised;`));
const scan = () => psql(`SELECT public.fn_ca_duel_pairing_scan(7) ->> 'pairs_flagged';`);

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-no-horse-pair-'));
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
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE SCHEMA smarter_private;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
    INSERT INTO public.profiles VALUES
      ('${P1}', false), ('${P2}', false), ('${P3}', NULL), ('${H1}', true), ('${H2}', true);
    CREATE TABLE public.tournaments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), max_players int, status text,
      started_at timestamptz, buy_in_amount numeric);
    CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, position int);
    CREATE TABLE public.ca_collusion_signals (
      window_days int, user_a uuid, user_b uuid, hands_together bigint, gross_flow numeric,
      net_flow numeric, direction_ratio numeric, both_cert boolean, detail jsonb);
    CREATE TABLE public.raised (dedupe text);
    CREATE FUNCTION public.fn_ca_is_cert_account(p uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION public.fn_ca_raise_drift_incident(
      p_source text, p_classification text, p_severity text, p_dedupe_key text,
      p_discrepancy numeric, p_expected numeric, p_actual numeric, p_layer text,
      p_entity_type text, p_entity_id uuid, p_club_id uuid, p_union_id uuid, p_table_id uuid,
      p_tournament_id uuid, p_hand_id uuid, p_settlement_id uuid, p_wallet_ids uuid[],
      p_transaction_ids uuid[], p_suspected_cause text, p_ledger_balanced boolean, p_metadata jsonb)
      RETURNS void LANGUAGE sql AS 'INSERT INTO public.raised VALUES (p_dedupe_key)';
    CREATE TABLE public.lightning_integrity_signal (
      id bigserial PRIMARY KEY, pattern_type text NOT NULL, player_a uuid NOT NULL, player_b uuid,
      status text NOT NULL DEFAULT 'open', notes text, updated_at timestamptz NOT NULL DEFAULT now());
    ${DUEL}
    ${duels(P1, P2)} ${duels(P3, H1)} ${duels(H2, P2)} ${duels(H1, H2)}
    ${FINDINGS}
  `);
}, 120_000);

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('no detector records a Horse pair as collusion', () => {
  it('before the change the duel scan flagged every pair, Horses included', () => {
    expect(scan()).toBe('4');
    expect(incidents()).toBe(4);
    psql(`TRUNCATE public.ca_collusion_signals, public.raised;`);
  });

  it('the shipped migration installs on its own pins, probe included', () => {
    const lit = (text: string) => `$anchor$${text}$anchor$`;
    const pre = md5Of(DEF);
    const post = md5Of(
      `replace(${DEF}, ${lit(literal('c_duel_old'))}, ${lit(literal('c_duel_new'))})`
    );
    const r = run(NEW.replaceAll(PRE, pre).replaceAll(POST, post));
    expect(r.status, r.stderr).toBe(0);
    expect(md5Of(DEF)).toBe(post);
    expect(signals()).toEqual([]);
    expect(incidents()).toBe(0);
  });

  it('it closes the open Horse pair findings and leaves every other one open', () => {
    expect(lightning('cleared')).toEqual(['CHIP_FLOW:1', 'TIMING_CORRELATION:1']);
    expect(lightning('open')).toEqual([
      'CHIP_FLOW:1',
      'PAIRING_CONCENTRATION:1',
      'SESSION_LENGTH:1',
    ]);
  });

  it('a new batch stores the two-person and single-player findings only', () => {
    psql(FINDINGS);
    expect(lightning('open')).toEqual([
      'CHIP_FLOW:2',
      'PAIRING_CONCENTRATION:2',
      'SESSION_LENGTH:2',
    ]);
  });

  it('the duel scan flags the two people and nobody else', () => {
    expect(scan()).toBe('1');
    expect(signals()).toEqual([`${P1}|${P2}`]);
    expect(incidents()).toBe(1);
  });

  it('a second run of the migration refuses instead of patching twice', () => {
    const r = run(NEW);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('pre-flight failed');
    expect(signals()).toEqual([`${P1}|${P2}`]);
  });
});
