/**
 * A REFUND OF SPENT PROMO CHIPS NEVER READS A DATE (2026-12-26).
 *
 * Owner: "7 days never used = expired. if they played one cent = never expired". When an entry
 * paid with a spent promo is refunded, the player gets those chips back under a new promo. The
 * refund copied the old promo's date, which an open promo may no longer carry, and read a blank
 * date as expired, which sent the chips to the fund. This installs production's last bodies of
 * the three refund functions and the fix on an isolated PostgreSQL, and plays the refund.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const FIX = '_a_refund_of_spent_promo_chips_never_reads_a_date.sql';
const REFUNDS = [
  'fn_ca_promo_refund_successor_grant',
  'fn_ca_promo_restore_refunded_entry_cost',
  'fn_ca_promo_returned_ticket_principal_fee',
];
const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];

let dir = '';
let started = false;
let socket = '';
let fix = '';
const psql = (sql: string) =>
  spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', SCRATCH_POSTGRES_PORT],
      ...['-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
const play = (sql: string) => {
  const r = psql(sql);
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const GRANT = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const PLAYER = '10000000-0000-0000-0000-000000000001';
const refund = (n: number, op: string) =>
  `select fn_ca_promo_refund_successor_grant('${GRANT(n)}',5,'${op}','player_wallet','${PLAYER}')`;

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  const corpus = migrationCorpus();
  const at = corpus.findIndex((m) => m.name.endsWith(FIX));
  fix = corpus[at].sql;
  const last = (fn: string) =>
    corpus
      .slice(0, at)
      .flatMap((m) => [
        ...m.sql.matchAll(
          new RegExp(
            `CREATE (?:OR REPLACE )?FUNCTION public\\.${fn}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`,
            'gi'
          )
        ),
      ])
      .at(-1)![0];
  dir = mkdtempSync(join(tmpdir(), 'ca-refund-date-'));
  socket = scratchPostgresSocket();
  const data = join(dir, 'd');
  const log = join(dir, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      [
        ...['-D', data, '-l', log, '-w'],
        ...['-o', `${scratchPostgresListenOptions(socket)} -c fsync=off`, 'start'],
      ],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  play(`
    create role anon; create role authenticated; create role service_role;
    create table ca_promo_play_through_settings(id boolean, enforced_from timestamptz);
    insert into ca_promo_play_through_settings values(true, now()-interval '1 day');
    create table ca_promo_play_through_grants(id uuid primary key default gen_random_uuid(), club_id uuid,
      user_id uuid, amount numeric, remaining numeric, multiplier numeric,
      fee_target numeric generated always as (round(amount*multiplier,4)) stored, source_kind text,
      source_ref text unique, source_ledger_id uuid, funded_from_type text, funded_from_id uuid,
      cycle_started_at timestamptz, granted_at timestamptz, expires_at timestamptz, closed_at timestamptz,
      close_reason text);
    create table ca_promo_principal_custody(grant_id uuid, kind text, entity_id uuid, amount numeric,
      primary key(grant_id,kind,entity_id));
    create function seed() returns trigger language plpgsql as $$ begin
      if new.closed_at is null then insert into ca_promo_principal_custody
        values(new.id,'player_wallet',new.user_id,new.remaining); end if; return null; end $$;
    create trigger seed after insert on ca_promo_play_through_grants for each row execute function seed();
    insert into ca_promo_play_through_grants(id,club_id,user_id,amount,remaining,multiplier,source_kind,source_ref,
      funded_from_type,funded_from_id,cycle_started_at,granted_at,expires_at,closed_at,close_reason)
    select v.id::uuid, '20000000-0000-0000-0000-000000000001', '${PLAYER}', 10, 0, 4, 'club_promo', v.id,
      'promo_wallet', '20000000-0000-0000-0000-000000000001', now()-interval '9 days', now()-interval '9 days',
      v.date, now(), v.why
    from (values ('${GRANT(1)}', now()+interval '5 days', 'spent'), ('${GRANT(2)}', null, 'spent'),
      ('${GRANT(3)}', now()-interval '1 day', 'spent'), ('${GRANT(4)}', null, 'returned')) v(id,date,why);
    -- The rule #14655 adds.
    alter table ca_promo_play_through_grants add constraint ca_promo_open_grants_never_expire
      check (closed_at is not null or expires_at is null);
    set check_function_bodies = off;
    ${REFUNDS.map(last).join('\n')}
  `);
}, 120_000);
afterAll(() => {
  if (started)
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(dir, 'd'), '-m', 'immediate', 'stop'], { env });
  if (dir) rmSync(dir, { recursive: true, force: true });
});

it('a refund of spent promo chips goes back to the player, whatever date the promo had', () => {
  // Before: a date that is still ahead stops the refund, and a blank one says there is none.
  expect(psql(refund(1, 'before')).stderr).toContain('ca_promo_open_grants_never_expire');

  // The scratch bodies are the corpus's; production's hashes are checked where it installs.
  play(
    fix
      .replace(/, '[0-9a-f]{32}',$/gm, ', NULL,')
      .replace('BEGIN;', 'BEGIN; SET check_function_bodies = off;')
  );
  for (const n of [1, 2, 3]) expect(play(refund(n, 'after'))).toMatch(/^[0-9a-f-]{36}$/);
  expect(
    play(`select count(*), bool_and(expires_at is null), sum(remaining), min(multiplier)
      from ca_promo_play_through_grants where closed_at is null`)
  ).toBe('3|t|15|4');
  expect(play(`select count(*), sum(amount) from ca_promo_principal_custody`)).toBe('3|15');
  // Asked again it answers with the same promo; one that went back to its fund still has none.
  play(refund(1, 'after'));
  expect(play('select count(*) from ca_promo_play_through_grants where closed_at is null')).toBe(
    '3'
  );
  expect(play(refund(4, 'after'))).toBe('');
}, 60_000);

it('no refund function decides by a date', () => {
  for (const fn of REFUNDS) {
    const body = play(`select prosrc from pg_proc where proname='${fn}'`);
    expect(body, fn).toContain('NO_DATE_20261226');
    expect(body, fn).not.toMatch(/expires_at\s*[<>]/);
  }
});
