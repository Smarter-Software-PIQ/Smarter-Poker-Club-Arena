/**
 * The double-dealing detector on a real PostgreSQL: Lightning deals many hands
 * at once under one table id, which is play, not two engines on one table.
 * Every known-bad case must still be reported.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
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
const migration = (name: string) => readFileSync(join(ROOT, 'supabase/migrations', name), 'utf8');
const FIX = migration('20261219000927_double_dealing_detector_knows_lightning.sql');
const BEFORE = migration('20260821003944_fn_detect_double_dealing.sql');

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
for (const k of Object.keys(env)) if (k.startsWith('PG') && k !== 'PG_BIN') delete env[k];

function psql(sql: string) {
  const r = spawnSync(
    `${PG_BIN}/psql`,
    ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir, '-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    { input: sql, encoding: 'utf8', env }
  );
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const T = '11111111-1111-1111-1111-111111111111';
const I1 = 'aaaaaaaa-0000-0000-0000-000000000001';
const I2 = 'aaaaaaaa-0000-0000-0000-000000000002';

/** One hand, `from` to `to` seconds after a start ten minutes ago; `instance` makes it Lightning. */
function hand(n: number, from: number, to: number, instance: string | null = null) {
  const id = `'00000000-0000-0000-0000-${String(n).padStart(12, '0')}'`;
  const at = (s: number) => `now() - interval '10 minutes' + interval '${s} seconds'`;
  return (
    `INSERT INTO public.hand_history(id, table_id, hand_number, started_at, ended_at) VALUES (${id}, '${T}', ${n}, ${at(from)}, ${at(to)});` +
    (instance
      ? `INSERT INTO public.lightning_hand(hand_history_id, lightning_instance_id, hand_number, formed_at) VALUES (${id}, '${instance}', ${n}, ${at(from)});`
      : '')
  );
}
const detect = (...hands: string[]) =>
  psql(`BEGIN; ${hands.join('\n')} SELECT hand_a || '-' || hand_b || ':' || overlap_seconds FROM public.fn_detect_double_dealing(120) ORDER BY 1; ROLLBACK;`);

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries required for doubleDealingDetectorKnowsLightning.pg.test.ts');
  scratch = mkdtempSync(join(tmpdir(), 'ca-dd-20261218-'));
  socketDir = scratchPostgresSocket();
  const log = join(scratch, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', join(scratch, 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale'], { env, stdio: 'pipe' });
  showServerLogWhenStartFails(log, () =>
    execFileSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-l', log, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'], { env, stdio: 'pipe' })
  );
  started = true;
  psql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE TABLE public.hand_history (id uuid PRIMARY KEY, table_id uuid, hand_number integer,
      started_at timestamptz, ended_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.lightning_hand (hand_history_id uuid, lightning_instance_id uuid NOT NULL,
      hand_number integer, formed_at timestamptz NOT NULL);
  `);
  psql(BEFORE);
  psql('REVOKE ALL ON FUNCTION public.fn_detect_double_dealing(integer) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.fn_detect_double_dealing(integer) TO service_role;');
}, 120_000);

afterAll(() => {
  if (started) spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('fn_detect_double_dealing', () => {
  it('before: separate Lightning hands were reported as two engines on one table', () => {
    expect(detect(hand(1, 0, 60, I1), hand(2, 10, 40, I2))).toBe('1-2:30.0');
  });

  it('installs over the production body, which it pins', () => {
    const pinned = /'([0-9a-f]{32})'/.exec(FIX)?.[1];
    expect(psql("SELECT md5(pg_get_functiondef('public.fn_detect_double_dealing(integer)'::regprocedure))")).toBe(pinned);
    psql(FIX);
  });

  it('separate Lightning hands at one table are play', () => {
    expect(detect(hand(1, 0, 60, I1), hand(2, 10, 40, I2))).toBe('');
  });

  it('two ordinary hands that overlap are reported once', () => {
    expect(detect(hand(1, 0, 60), hand(2, 10, 40))).toBe('1-2:30.0');
  });

  it('an ordinary hand over a Lightning hand is reported, whichever came first', () => {
    expect(detect(hand(1, 0, 60), hand(2, 10, 40, I1))).toBe('1-2:30.0');
    expect(detect(hand(1, 0, 60, I1), hand(2, 10, 40))).toBe('1-2:30.0');
  });

  it('two hands dealt for one Lightning instance are reported', () => {
    expect(detect(hand(1, 0, 60, I1), hand(2, 10, 40, I1))).toBe('1-2:30.0');
  });

  it('consecutive hands, and an overlap of a second or less, are not reported', () => {
    expect(detect(hand(1, 0, 30), hand(2, 30, 60), hand(3, 59, 90))).toBe('');
  });

  it('a client role still cannot execute it', () => {
    expect(
      psql("SELECT has_function_privilege('anon','public.fn_detect_double_dealing(integer)','EXECUTE')::text || has_function_privilege('service_role','public.fn_detect_double_dealing(integer)','EXECUTE')::text")
    ).toBe('falsetrue');
  });
});
