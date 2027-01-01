/**
 * LAW: a hand audit's solver lookup reads the index, never the whole question cache (2027-01-01).
 *
 * World Hub's findQuestion filters question_data on street, hero position and hero hand. Its
 * comment called that an indexed signature, but no index existed: 3,673 calls averaged 1,057 ms
 * and 154,655 pages each. This runs the statement PostgREST sends, prepared with its values as
 * parameters, on real PostgreSQL: first without the migration, then with it as shipped.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const MIGRATIONS = resolve(__dirname, '../supabase/migrations');
const FILE = '20270101011222_a_hand_audit_finds_its_solver_question_by_index.sql';
const INDEX = 'training_question_cache_solver_node_idx';
const shipped = readFileSync(join(MIGRATIONS, FILE), 'utf8');
const [build, verify] = [
  shipped.slice(0, shipped.indexOf('\nBEGIN;')),
  shipped.slice(shipped.indexOf('\nBEGIN;')),
];

const BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
if (!BIN) throw new Error('PostgreSQL binaries are required for the solver lookup regression');

const asRoot = process.getuid?.() === 0;
const socket = scratchPostgresSocket();
const scratch = mkdtempSync(resolve(tmpdir(), 'solver-lookup-'));
if (asRoot) chmodSync(scratch, 0o777);
const data = resolve(scratch, 'data');
const env: NodeJS.ProcessEnv = {
  ...process.env,
  LC_ALL: 'C',
  PGHOST: socket,
  PGPORT: SCRATCH_POSTGRES_PORT,
  PGDATABASE: 'postgres',
  PGUSER: 'postgres',
  PGSSLMODE: 'disable',
};
const server = (cmd: string, args: string[]) =>
  execFileSync(
    asRoot ? 'runuser' : `${BIN}/${cmd}`,
    asRoot ? ['-u', 'nobody', '--', `${BIN}/${cmd}`, ...args] : args,
    { cwd: scratch, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
const sql = (text: string) =>
  execFileSync(`${BIN}/psql`, ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    env,
    input: text,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();

/** PostgREST binds the JSON keys and the values; the types are what the server infers. */
const PREPARE = `PREPARE lookup(text, text[], text, text, text, text, text, text, text, text, text) AS
  SELECT question_id FROM public.training_question_cache
   WHERE game_id LIKE $1 AND quality_status = ANY ($2)
     AND question_data -> $3 ->> $4 = $5
     AND question_data -> $6 ->> $7 = $8
     AND question_data -> $9 ->> $10 = $11
   LIMIT 250;`;
const lookup = (hand: string) =>
  `EXECUTE lookup('cash-%', '{active,active_fallback}', 'scenario', 'street', 'flop',
     'scenario', 'heroPosition', 'BB', 'scenario', 'heroHand', '${hand}');`;
const rows = (hand: string) =>
  sql(`${PREPARE} ${lookup(hand)}`)
    .split('\n')
    .sort();
/** The plan after seven runs, when the server may have switched to a generic one. */
const plan = () => sql(`${PREPARE} ${lookup('H1').repeat(6)} EXPLAIN (COSTS OFF) ${lookup('H1')}`);

const before = { rows: [] as string[], plan: '' };

beforeAll(() => {
  server('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres']);
  const log = resolve(scratch, 'postgres.log');
  showServerLogWhenStartFails(log, () =>
    server('pg_ctl', [
      '-D',
      data,
      '-l',
      log,
      '-o',
      scratchPostgresListenOptions(socket),
      '-w',
      'start',
    ])
  );
  sql(`CREATE TABLE public.training_question_cache(
      question_id text PRIMARY KEY, game_id text NOT NULL, quality_status text NOT NULL, question_data jsonb NOT NULL);
    INSERT INTO public.training_question_cache
      SELECT 'q' || n, CASE WHEN n % 5 = 0 THEN 'mtt-1' ELSE 'cash-1' END,
             CASE WHEN n % 11 = 0 THEN 'quarantined' ELSE 'active' END,
             jsonb_build_object('scenario', jsonb_build_object(
               'street', (ARRAY['preflop','flop','turn','river'])[1 + n % 4],
               'heroPosition', (ARRAY['SB','BB','BTN'])[1 + n % 3],
               'heroHand', 'H' || (n % 169)), 'filler', repeat(md5(n::text), 20))
        FROM generate_series(1, 20000) n;
    ANALYZE public.training_question_cache;`);
  before.rows = rows('H1');
  before.plan = plan();
  // CONCURRENTLY refuses a transaction block, so the two halves go as the applier sends them.
  sql(build);
  sql(verify);
  sql('ANALYZE public.training_question_cache;');
}, 120_000);

afterAll(() => {
  try {
    server('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
});

describe('LAW: a hand audit finds its solver question by index', () => {
  it('read the whole table before the migration', () => {
    expect(before.plan).toContain('Seq Scan on training_question_cache');
    expect(before.plan).not.toContain(INDEX);
  });

  it('reads the index after it, also once the server could choose a generic plan', () => {
    const after = plan();
    expect(after).toContain(INDEX);
    expect(after).not.toContain('Seq Scan');
  });

  it('returns the same questions', () => {
    expect(before.rows.length).toBeGreaterThan(3);
    expect(before.rows[0]).toMatch(/^q\d+$/);
    expect(rows('H1')).toEqual(before.rows);
  });

  it('refuses to finish when the index is missing', () => {
    sql(`ALTER INDEX public.${INDEX} RENAME TO hidden_idx;`);
    try {
      expect(() => sql(verify)).toThrow(/is missing or invalid/);
    } finally {
      sql(`ALTER INDEX public.hidden_idx RENAME TO ${INDEX};`);
    }
  });

  it('is never dropped by a later migration', () => {
    const later = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f > FILE);
    for (const file of later) {
      expect(readFileSync(join(MIGRATIONS, file), 'utf8'), file).not.toMatch(
        new RegExp(`DROP\\s+INDEX\\b[^;]*\\b${INDEX}\\b`, 'i')
      );
    }
  });
});
