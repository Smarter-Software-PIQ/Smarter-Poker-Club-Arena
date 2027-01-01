/**
 * A DEAD CASH HAND IS CLOSED ON THE FIRST ASK (2026-12-25).
 *
 * Runs the shipped function, and the one it replaces, on a real PostgreSQL.
 * The old one matched a refusal by table and time and needed a two-minute wait
 * to stay safe; the new one reads the hand's own refusal and needs none.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations');
const only = (slug: string) => {
  const hits = readdirSync(MIGRATIONS).filter((f) => f.endsWith(`_${slug}.sql`));
  expect(hits).toHaveLength(1);
  return readFileSync(join(MIGRATIONS, hits[0]), 'utf8');
};
const NEW = only('a_dead_cash_hand_is_closed_on_the_first_ask');
const OLD = only('self_healing_cashout_race_disposal_and_snapshot_close');
const NAME = 'smarter_private.hand_submission_dispose_refused_vacated';
const functionIn = (sql: string) => {
  const at = sql.indexOf(`CREATE OR REPLACE FUNCTION ${NAME}(`);
  expect(at).toBeGreaterThan(-1);
  const end = sql.indexOf('$function$;', at);
  return sql.slice(at, end + '$function$;'.length);
};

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

function psql(sql: string): string {
  const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir];
  const r = spawnSync(
    `${PG_BIN}/psql`,
    [...args, '-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    { input: sql, encoding: 'utf8', env }
  );
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const T = '35172780-0000-4000-8000-000000000001';
const DEALER = '35172780-0000-4000-8000-0000000000d1';
const NEXT = '35172780-0000-4000-8000-0000000000d2';
const GONE = 'exact seat generation missing or replaced for b - hand write rejected whole';
const id = (n: number) => `35172780-0000-4000-8000-${String(n).padStart(12, '0')}`;

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this test');
  scratch = mkdtempSync(join(tmpdir(), 'ca-deadhand-'));
  socketDir = scratchPostgresSocket();
  const log = join(scratch, 'pg.log');
  const data = join(scratch, 'd');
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
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA smarter_private;
    CREATE TABLE public.tables(id uuid PRIMARY KEY, tournament_id uuid);
    CREATE TABLE public.table_seats(id uuid, table_id uuid, user_id uuid, joined_at timestamptz,
      left_at timestamptz, stack numeric(15,2));
    CREATE TABLE public.ca_settlements(id uuid DEFAULT gen_random_uuid(), settlement_type text,
      external_ref text, state text, table_id uuid, error_detail text,
      created_at timestamptz DEFAULT now(), UNIQUE(settlement_type, external_ref));
    CREATE TABLE public.hand_atomic_commits(table_id uuid, hand_number bigint);
    CREATE TABLE public.hand_history(table_id uuid, hand_number bigint);
    CREATE TABLE public.engine_table_leases(table_id uuid, lease_generation uuid);
    CREATE TABLE public.hand_state_snapshots(table_id uuid, hand_number bigint,
      is_complete boolean, updated_at timestamptz);
    CREATE TABLE smarter_private.hand_submissions(submission_id uuid, table_id uuid,
      hand_number bigint, lease_generation uuid, retained_at timestamptz, request_hash text,
      request jsonb);
    CREATE TABLE smarter_private.hand_submission_failures(submission_id uuid, request_hash text, result jsonb);
    CREATE TABLE smarter_private.hand_submission_disposals(table_id uuid, hand_number bigint,
      submission_id uuid, receipt_id uuid, witness_hand_number bigint, reason text, expected jsonb,
      PRIMARY KEY(table_id, hand_number));
    CREATE TABLE smarter_private.hand_submission_handoffs(submission_id uuid);
    CREATE TABLE smarter_private.hand_submission_dispatch(submission_id uuid);
    CREATE TABLE smarter_private.f06_hand_permits(table_id uuid, hand_number bigint, state text);
    CREATE TABLE public.freeze(on_ boolean);
    CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS
      'SELECT COALESCE((SELECT on_ FROM public.freeze LIMIT 1), false)';
    CREATE FUNCTION public.fn_ca_share_settlement_lane_for_table(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
  `);
}, 120_000);
afterAll(() => {
  if (started)
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}, 120_000);

/** Two chairs dealt at 100 each; chair b has left. `age` is how long ago it was retained. */
function hand(n: number, o: { age?: string; ref?: string } = {}) {
  psql(`INSERT INTO smarter_private.hand_submissions VALUES('${id(n)}','${T}',${n},'${DEALER}',
    clock_timestamp()-interval '${o.age ?? '3 seconds'}','h',jsonb_build_object('p_ref',${o.ref ? `'${o.ref}'` : 'null'},
    'p_stacks',jsonb_build_array(
     jsonb_build_object('seat_id','${id(11)}','user_id','${id(21)}','seat_joined_at','2026-12-25T00:00:00Z','stack_before',100),
     jsonb_build_object('seat_id','${id(12)}','user_id','${id(22)}','seat_joined_at','2026-12-25T00:00:00Z','stack_before',100))));
    INSERT INTO public.hand_state_snapshots VALUES('${T}',${n},false,now());`);
}
/** What fn_ca_settle_hand_stacks_absolute leaves behind for a refused hand. */
const refuse = (n: number, detail = GONE, o: { age?: string; ref?: string } = {}) =>
  psql(`INSERT INTO public.ca_settlements(settlement_type,external_ref,state,table_id,error_detail,created_at)
    VALUES('hand_stacks','${T}:'||md5('ca-hand:${T}:${n}${o.ref ? `:${o.ref}` : ''}')::uuid::text,'failed','${T}',
    '${detail}',clock_timestamp()-interval '${o.age ?? '2 seconds'}');`);
const dispose = (n: number) => psql(`SELECT ${NAME}('${T}','${id(n)}')`);

beforeEach(() => {
  psql(`
    TRUNCATE public.tables, public.table_seats, public.ca_settlements, public.hand_atomic_commits,
      public.hand_history, public.engine_table_leases, public.hand_state_snapshots, public.freeze,
      smarter_private.hand_submissions, smarter_private.hand_submission_failures,
      smarter_private.hand_submission_disposals, smarter_private.hand_submission_handoffs,
      smarter_private.hand_submission_dispatch, smarter_private.f06_hand_permits;
    INSERT INTO public.tables VALUES('${T}',NULL);
    INSERT INTO public.engine_table_leases VALUES('${T}','${NEXT}');
    INSERT INTO public.table_seats VALUES
      ('${id(11)}','${T}','${id(21)}','2026-12-25T00:00:00Z',NULL,100),
      ('${id(12)}','${T}','${id(22)}','2026-12-25T00:00:00Z',now(),0);
    ${functionIn(NEW)}`);
});

describe('a dead cash hand is closed on the first ask', () => {
  it('closes a hand refused seconds ago, which the old door left for two minutes', () => {
    hand(1000001);
    refuse(1000001);
    psql(functionIn(OLD));
    expect(dispose(1000001)).toBe('0');
    psql(functionIn(NEW));
    expect(dispose(1000001)).toBe('1');
    expect(
      psql(`SELECT (expected->>'kind')||'|'||(expected->>'credit')||'|'||(expected->'refusal'->>'error_detail')
        FROM smarter_private.hand_submission_disposals`)
    ).toBe(`refused_cashout_race_seat_generation_missing|0|${GONE}`);
    expect(psql('SELECT is_complete FROM public.hand_state_snapshots')).toBe('t');
    expect(dispose(1000001)).toBe('0'); // one receipt, once
  });

  it('reads the key a hand with a settlement reference is stored under', () => {
    hand(1000001, { ref: 'r7' });
    refuse(1000001, GONE);
    expect(dispose(1000001)).toBe('0');
    refuse(1000001, GONE, { ref: 'r7' });
    expect(dispose(1000001)).toBe('1');
  });

  it("never judges a hand by another hand's refusal, which the old door did", () => {
    // Hand 1 was refused; hand 2 was retained 30 s later and never answered.
    refuse(1000001, GONE, { age: '4 minutes 30 seconds' });
    hand(1000002, { age: '4 minutes' });
    expect(psql(`${functionIn(OLD)} SELECT ${NAME}('${T}','${id(1000002)}')`)).toBe('1');
    psql(`TRUNCATE smarter_private.hand_submission_disposals; ${functionIn(NEW)}`);
    expect(dispose(1000002)).toBe('0');
  });

  it.each([
    ['a different refusal', () => refuse(1000001, 'conservation violation: delta 0.01')],
    ['no refusal at all', () => undefined],
  ])('leaves %s alone', (_n, given) => {
    hand(1000001);
    given();
    expect(dispose(1000001)).toBe('0');
  });

  it.each([
    [
      'the dealer still holds the table',
      `UPDATE public.engine_table_leases SET lease_generation='${DEALER}'`,
    ],
    ['every chair is exactly as dealt', `UPDATE public.table_seats SET left_at=NULL, stack=100`],
    ['the hand committed', `INSERT INTO public.hand_atomic_commits VALUES('${T}',1000001)`],
    ['the hand has history', `INSERT INTO public.hand_history VALUES('${T}',1000001)`],
    [
      'a successor took it',
      `INSERT INTO smarter_private.hand_submission_handoffs VALUES('${id(1000001)}')`,
    ],
    [
      'a settlement was dispatched',
      `INSERT INTO smarter_private.hand_submission_dispatch VALUES('${id(1000001)}')`,
    ],
    [
      'a permit is open',
      `INSERT INTO smarter_private.f06_hand_permits VALUES('${T}',1000001,'reserved')`,
    ],
    ['it is a tournament table', `UPDATE public.tables SET tournament_id='${id(9)}'`],
    ['the platform is frozen', `INSERT INTO public.freeze VALUES(true)`],
  ])('still refuses when %s', (_n, state) => {
    hand(1000001);
    refuse(1000001);
    psql(state);
    expect(dispose(1000001)).toBe('0');
  });

  it('keeps the thirty minutes of the other branch', () => {
    psql(`UPDATE public.table_seats SET left_at=now();
      INSERT INTO smarter_private.hand_submission_failures VALUES('${id(1000001)}','h','{}'),('${id(1000002)}','h','{}')`);
    hand(1000001, { age: '29 minutes' });
    hand(1000002, { age: '31 minutes' });
    expect(dispose(1000001)).toBe('0');
    expect(dispose(1000002)).toBe('1');
  });
});

describe('the migration', () => {
  it('is one transaction over a pinned preimage, with an unwinding probe and no new grant', () => {
    expect(NEW.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(NEW.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(NEW).toMatch(/^-- @live-proof: /m);
    expect(NEW).toContain('REFUSED_VACATED_PREIMAGE_CHANGED');
    expect(NEW).toContain(`-- @probe-for: ${NAME}`);
    expect(NEW).toContain("RAISE EXCEPTION 'probe-unwind'");
    expect(NEW.replace(/--[^\n]*/g, '')).not.toMatch(/\bGRANT\b|\bDROP\b/i);
  });
});
