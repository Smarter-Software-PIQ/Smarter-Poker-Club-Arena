/**
 * A CHECK THAT RUNS AT COMMIT HAS ITS OWN RIGHTS (2026-12-26).
 *
 * The engine saves hands on a database login that may run three functions and read no table. A
 * deferred trigger runs at COMMIT, outside those functions, as the login itself. One of them ran
 * with the caller's rights, so every save in which a player left the table was refused, undone
 * and saved a second time through the gateway (54 in the first half hour of the 4 PM release).
 *
 * The proof that shipped with the login used stand-ins with no triggers, so nothing ran at
 * COMMIT. This reads every deferred trigger a migration creates, and plays the one that failed.
 */
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

/** Not on an engine path, each with its reason. */
const OWN_LOGIN_ONLY: Record<string, string> = {
  // Reads who the migration applier is, which is the caller by design.
  'smarter_private.fn_ca_migration_applier_claim_recorded': 'the applier is the caller',
};
/** Its definer rights come from a DO block this reader does not follow; production has them. */
const GIVEN_IN_A_DO_BLOCK = ['fn_accounting_tournament_fee_commit_capture'];

const bare = (name: string) => name.replace(/^public\./i, '');

function deferredTriggers(files: { name: string; sql: string }[]) {
  const triggers = new Map<string, string>();
  const ownRights = new Map<string, boolean>();
  for (const { sql } of files) {
    const steps: [number, () => void][] = [];
    const each = (re: RegExp, step: (m: RegExpMatchArray) => void) => {
      for (const m of sql.matchAll(re)) steps.push([m.index!, () => step(m)]);
    };
    each(
      /CREATE\s+CONSTRAINT\s+TRIGGER\s+(\w+)[\s\S]{0,600}?\bON\s+([\w.]+)([\s\S]{0,900}?)EXECUTE\s+(?:FUNCTION|PROCEDURE)\s+([\w.]+)\s*\(/gi,
      (m) => {
        if (/INITIALLY\s+DEFERRED/i.test(m[3])) triggers.set(`${m[1]}@${bare(m[2])}`, bare(m[4]));
      }
    );
    each(/DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?(\w+)\s+ON\s+([\w.]+)/gi, (m) =>
      triggers.delete(`${m[1]}@${bare(m[2])}`)
    );
    each(
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w.]+)\s*\(([\s\S]{0,4000}?)\bAS\s+\$\w*\$/gi,
      (m) => ownRights.set(bare(m[1]), /SECURITY\s+DEFINER/i.test(m[2]))
    );
    each(/ALTER\s+FUNCTION\s+([\w.]+)\s*\([^)]*\)([^;]*);/gi, (m) => {
      if (/SECURITY\s+DEFINER/i.test(m[2])) ownRights.set(bare(m[1]), true);
      if (/SECURITY\s+INVOKER/i.test(m[2])) ownRights.set(bare(m[1]), false);
    });
    steps.sort((a, b) => a[0] - b[0]).forEach(([, step]) => step());
  }
  return [...triggers]
    .filter(([, fn]) => ownRights.get(fn) !== true)
    .filter(([, fn]) => !(fn in OWN_LOGIN_ONLY) && !GIVEN_IN_A_DO_BLOCK.includes(fn))
    .map(([trigger, fn]) => `${trigger} runs ${fn}`);
}

const FIX = '_a_rule_that_runs_at_commit_has_its_own_rights.sql';
const FN = 'trg_fn_close_session_when_seat_vacated';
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

let corpus: { name: string; sql: string }[] = [];
/** The files as they stood before the fix: a later one that writes the function again carries the fix. */
const beforeTheFix = () => {
  const fix = corpus.find((m) => m.name.endsWith(FIX))!.name;
  return corpus.filter((m) => m.name < fix);
};
const bodies = (files: { sql: string }[]) =>
  files.flatMap((m) =>
    [
      ...m.sql.matchAll(
        new RegExp(
          `CREATE OR REPLACE FUNCTION public\\.${FN}\\(\\)[\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`,
          'gi'
        )
      ),
    ].map((found) => found[0])
  );
let dir = '';
let socket = '';
let started = false;
const psql = (sql: string, user = 'postgres') =>
  spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', SCRATCH_POSTGRES_PORT],
      ...['-U', user, '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
const play = (sql: string) => {
  const r = psql(sql);
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  corpus = migrationCorpus();
  dir = mkdtempSync(join(tmpdir(), 'ca-commit-rights-'));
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
  const body = bodies(beforeTheFix()).at(-1)!;
  play(`
    create role anon; create role authenticated; create role service_role;
    create role engine_lane login;
    create table clubs(id uuid primary key, asset text);
    create table tables(id uuid primary key, club_id uuid, tournament_id uuid, union_id uuid);
    create schema smarter_private;
    create table smarter_private.club_horse_visits(club_id uuid, horse_id uuid, status text);
    create table table_seats(table_id uuid, user_id uuid, stack numeric, left_at timestamptz);
    create table cash_player_session(player_id uuid, scope_type text, scope_id uuid, closed_at timestamptz,
      closed_reason text, final_stack numeric, final_stack_captured_at timestamptz,
      financial_capture_status text, close_table_id uuid);
    insert into clubs values('00000000-0000-0000-0000-00000000000c','chips');
    insert into tables values('00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-00000000000c',null);
    insert into table_seats values('00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-000000000001',42.5,null);
    insert into cash_player_session(player_id,scope_type,scope_id)
      values('00000000-0000-0000-0000-000000000001','table','00000000-0000-0000-0000-00000000000a');
    ${body}
    create constraint trigger zz_close after update of left_at on table_seats
      deferrable initially deferred for each row execute function ${FN}();
    create function leave() returns void language sql security definer as 'update table_seats set left_at=now()';
    grant execute on function leave() to engine_lane;`);
}, 240_000);
afterAll(() => {
  if (started)
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(dir, 'd'), '-m', 'immediate', 'stop'], { env });
  for (const path of [dir, socket]) if (path) rmSync(path, { recursive: true, force: true });
});

describe('a check that runs at commit has its own rights', () => {
  it('holds for every deferred trigger the migrations create', () => {
    expect(deferredTriggers(corpus)).toEqual([]);
  });

  it('and the reader finds the one that failed when its fix is taken away', () => {
    expect(deferredTriggers(beforeTheFix())).toEqual([
      `zz_close_session_when_seat_vacated@table_seats runs ${FN}`,
    ]);
  });

  it('a login with no table rights can save a hand a player leaves on, once the fix is in', () => {
    // PostgreSQL 18 runs a deferred trigger as whoever queued it, so there is nothing to refuse.
    // Production is 17, where it runs as the login that commits.
    if (Number(play('show server_version_num;')) < 180000) {
      const refused = psql('begin; select leave(); commit;', 'engine_lane');
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain('permission denied for table');
      expect(play('select count(*) from table_seats where left_at is not null;')).toBe('0');
    }

    play(corpus.find((m) => m.name.endsWith(FIX))!.sql);
    const saved = psql('begin; select leave(); commit;', 'engine_lane');
    expect(saved.stderr).toBe('');
    expect(
      play('select closed_reason, final_stack, financial_capture_status from cash_player_session;')
    ).toBe('seat_vacated|42.50|exact');
    expect(psql('select * from clubs;', 'engine_lane').stderr).toContain('permission denied');

    // And so does the newest body, when a later migration has written it again.
    const fix = corpus.find((m) => m.name.endsWith(FIX))!.name;
    const newest = bodies(corpus.filter((m) => m.name > fix)).at(-1);
    if (!newest) return;
    play(`${newest}
      update table_seats set left_at=null;
      update cash_player_session set closed_at=null, closed_reason=null, final_stack=null,
        final_stack_captured_at=null, financial_capture_status=null, close_table_id=null;`);
    expect(psql('begin; select leave(); commit;', 'engine_lane').stderr).toBe('');
    expect(
      play('select closed_reason, final_stack, financial_capture_status from cash_player_session;')
    ).toBe('seat_vacated|42.50|exact');
  });
});
