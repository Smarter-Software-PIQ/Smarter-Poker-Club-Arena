/**
 * LAW: a finished tournament finds unpaid satellite awards by index (2027-01-01).
 *
 * The finish asks fn_ca_promo_profit_event_charge_is_owed once per leftover promo lot, holding
 * its players' rows. Each call read every earning slice on the platform (4,190 pages, 30 ms).
 * This runs the shipped function on real PostgreSQL, before the migration and after it, and
 * counts the pages each call reads.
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
const FILE = '20270101200012_a_finished_tournament_finds_unpaid_satellite_awards_by_index.sql';
const INDEXES = ['ca_promo_profit_unpaid_award_entry', 'ca_promo_profit_slices_earning'];
const shipped = readFileSync(join(MIGRATIONS, FILE), 'utf8');
const split = shipped.indexOf('\nBEGIN;');
const builds = shipped.slice(0, split).match(/^CREATE INDEX[^;]*;/gm) ?? [];
const verify = shipped.slice(split);

const NAME = 'fn_ca_promo_profit_event_charge_is_owed';
const defining = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'))
  .filter((text) => new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${NAME}\\(`).test(text))
  .pop();
const body = defining?.match(
  new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${NAME}\\([\\s\\S]*?\\nEND \\$\\$;`)
)?.[0];
if (!body) throw new Error(`the shipped ${NAME} was not found`);

const BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
if (!BIN) throw new Error('PostgreSQL binaries are required for the unpaid award regression');

const asRoot = process.getuid?.() === 0;
const socket = scratchPostgresSocket();
const scratch = mkdtempSync(resolve(tmpdir(), 'unpaid-award-'));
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

/**
 * Earnings 1 to 40,000, one slice each. Every 20th is a satellite award (no obligation), event
 * n/100, player n, charge n. Award 20 is unpaid, award 40 is paid, prize 21 is an open
 * obligation and prize 22 a settled one.
 */
const FIXTURE = `
  CREATE FUNCTION public.u(n bigint) RETURNS uuid LANGUAGE sql IMMUTABLE AS
    $f$ SELECT lpad(to_hex(n), 32, '0')::uuid $f$;
  CREATE TABLE public.ca_promo_play_through_settings(id boolean PRIMARY KEY, enforced_from timestamptz);
  CREATE TABLE public.tournament_obligations(id uuid PRIMARY KEY, tournament_id uuid, user_id uuid,
    amount_owed numeric, amount_paid numeric, terminal_closed_at timestamptz);
  CREATE TABLE public.ca_promo_profit_obligation_earnings(id uuid PRIMARY KEY, obligation_id uuid,
    tournament_id uuid NOT NULL, user_id uuid NOT NULL, charge_ledger_ids uuid[] NOT NULL,
    amount_from numeric NOT NULL, amount_to numeric NOT NULL, source_kind text NOT NULL);
  CREATE INDEX ON public.ca_promo_profit_obligation_earnings(obligation_id, amount_from, amount_to);
  CREATE TABLE public.ca_promo_profit_earning_sources(source_id uuid PRIMARY KEY);
  CREATE TABLE public.ca_promo_profit_earning_source_slices(source_id uuid NOT NULL,
    earning_receipt_id uuid NOT NULL, charge_ledger_ids uuid[] NOT NULL,
    PRIMARY KEY (source_id, earning_receipt_id));
  CREATE TABLE public.ca_promo_profit_earning_credit_links(ledger_id uuid PRIMARY KEY, source_id uuid NOT NULL UNIQUE);
  INSERT INTO public.ca_promo_profit_obligation_earnings
    SELECT public.u(n), CASE WHEN n % 20 = 0 THEN NULL ELSE public.u(n) END, public.u(n / 100), public.u(n),
           ARRAY[public.u(n)], 0, 5, CASE WHEN n % 20 = 0 THEN 'satellite_award' ELSE 'place' END
      FROM generate_series(1, 40000) n;
  INSERT INTO public.tournament_obligations
    SELECT public.u(n), public.u(n / 100), public.u(n), 5, CASE WHEN n = 21 THEN 0 ELSE 5 END, NULL
      FROM generate_series(1, 40000) n WHERE n % 20 <> 0;
  CREATE INDEX ON public.tournament_obligations(tournament_id, user_id);
  INSERT INTO public.ca_promo_profit_earning_sources SELECT public.u(n) FROM generate_series(1, 40000) n;
  INSERT INTO public.ca_promo_profit_earning_source_slices
    SELECT public.u(n), public.u(n), ARRAY[public.u(n)] FROM generate_series(1, 40000) n;
  INSERT INTO public.ca_promo_profit_earning_credit_links
    SELECT public.u(n), public.u(n) FROM generate_series(1, 40000) n WHERE n <> 20;
  ${body}
  ANALYZE;`;

/** charge, event, player: unpaid award, paid award, open prize, settled prize, wrong player,
 * wrong charge, and an event that was never a satellite. */
const ASKED = [
  [20, 0, 20],
  [40, 0, 40],
  [21, 0, 21],
  [22, 0, 22],
  [20, 0, 23],
  [23, 0, 20],
  [99999, 7777, 99999],
];
const answers = () =>
  sql(
    ASKED.map(
      ([c, t, p]) => `SELECT public.${NAME}(public.u(${c}), public.u(${t}), public.u(${p}));`
    ).join('\n')
  ).split('\n');

/** Pages read for each of twelve lots in one session, once the server could choose a generic plan. */
const pagesPerLot = () => {
  const ask = (from: number) =>
    `SELECT public.${NAME}(public.u(90000 + n), public.u(7777), public.u(90000 + n))
       FROM generate_series(${from}, ${from + 11}) n`;
  const plan = sql(`${ask(1)};\nEXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF) ${ask(13)};`);
  const read = plan.match(/Buffers: shared hit=(\d+)(?: read=(\d+))?/);
  if (!read) throw new Error(`no page count in:\n${plan}`);
  return (Number(read[1]) + Number(read[2] ?? 0)) / 12;
};

const before = { answers: [] as string[], pages: 0 };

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
  sql(FIXTURE);
  before.answers = answers();
  before.pages = pagesPerLot();
  // CONCURRENTLY refuses a transaction block, so each build goes alone, as the applier sends it.
  for (const build of builds) sql(build);
  sql(verify);
  sql('ANALYZE;');
}, 120_000);

afterAll(() => {
  try {
    server('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
});

describe('LAW: a finished tournament finds unpaid satellite awards by index', () => {
  it('read more with every earning on the platform before the migration', () => {
    expect(before.pages).toBeGreaterThan(50);
  });

  it('reads a few pages after it', () => {
    expect(builds).toHaveLength(2);
    expect(pagesPerLot()).toBeLessThan(15);
  });

  it('gives the same answers, and the right ones', () => {
    expect(before.answers).toEqual(['t', 'f', 't', 'f', 'f', 'f', 'f']);
    expect(answers()).toEqual(before.answers);
  });

  it('refuses to finish when either index is missing', () => {
    for (const index of INDEXES) {
      sql(`ALTER INDEX public.${index} RENAME TO hidden_idx;`);
      try {
        expect(() => sql(verify)).toThrow(/is missing or invalid/);
      } finally {
        sql(`ALTER INDEX public.hidden_idx RENAME TO ${index};`);
      }
    }
  });

  it('is never dropped by a later migration', () => {
    const later = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f > FILE);
    for (const file of later) {
      expect(readFileSync(join(MIGRATIONS, file), 'utf8'), file).not.toMatch(
        new RegExp(`DROP\\s+INDEX\\b[^;]*\\b(${INDEXES.join('|')})\\b`, 'i')
      );
    }
  });
});
