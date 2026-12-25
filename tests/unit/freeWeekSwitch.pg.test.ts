import { expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const ROOT = resolve(__dirname, '../..');
const migration = (name: string) => resolve(ROOT, 'supabase/migrations', name);
const SWITCH = migration('20261223121933_the_free_first_week_is_turned_on.sql');

/**
 * The switch of the free first week refuses, and turns nothing on, until the database can see the
 * engine and the client that read the entitlement answer. Runs the real file over the real
 * entitlement migration. Statement statistics are a stand-in table with the columns it reads; the
 * query texts are the ones PostgREST sent production on 2026-12-23, with these functions' names.
 */
it('turns the free week on only when the engine and the client that read it are live', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the free week switch proof');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'free-week-switch-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const call = (cmd: string, args: string[]) => {
    const dropRoot = asRoot && cmd !== 'psql';
    return spawnSync(
      dropRoot ? 'runuser' : `${bin}/${cmd}`,
      dropRoot ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      {
        cwd: scratch,
        env,
        encoding: 'utf8',
        stdio: ['ignore', cmd === 'pg_ctl' ? 'ignore' : 'pipe', 'pipe'],
      }
    );
  };
  const run = (cmd: string, args: string[]) => {
    const out = call(cmd, args);
    if (out.status !== 0) throw new Error(`${cmd} failed: ${out.stderr || out.error}`);
    return (out.stdout ?? '').trim();
  };
  const PSQL = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
  const file = (path: string) => run('psql', [...PSQL, '-f', resolve(ROOT, path)]);
  const sql = (text: string) => run('psql', [...PSQL, '-c', text]);
  const opened = () => sql('SELECT opened_at IS NOT NULL FROM public.vip_trial_program');
  const refuses = (why: RegExp) => {
    const out = call('psql', [...PSQL, '-f', SWITCH]);
    expect(out.status, String(why)).not.toBe(0);
    expect(out.stderr).toMatch(why);
  };

  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    const log = resolve(scratch, 'postgres.log');
    const listen = scratchPostgresListenOptions(socket);
    showServerLogWhenStartFails(log, () =>
      run('pg_ctl', ['-D', data, '-l', log, '-o', listen, '-w', 'start'])
    );
    started = true;
    file('tests/sql/vip-monthly-allowances/fixture.sql');
    file('tests/sql/vip-monthly-allowances/preimage.sql');
    file(migration('20261223044912_vip_monthly_allowances_have_one_server_source.sql'));
    file('tests/sql/vip-entitlement/fixture.sql');
    file('tests/sql/vip-entitlement/preimage.sql');
    refuses(/the entitlement answer \(20261223065216\) is not installed/);
    file(
      migration('20261223065216_the_first_week_is_free_and_one_function_answers_who_is_vip.sql')
    );

    refuses(/the daily double \(20261223120116\) is not installed/);
    const daily = readFileSync(
      migration('20261223120116_the_free_week_pays_the_daily_double.sql'),
      'utf8'
    ).match(/CREATE OR REPLACE FUNCTION smarter_private\.daily_v1_is_vip[\s\S]*?\$vip\$;/)![0];
    sql(daily);

    sql(`CREATE TABLE public.engine_leader (id boolean PRIMARY KEY DEFAULT true, instance_id text,
      engine_version text, acquired_at timestamptz, heartbeat_at timestamptz)`);
    refuses(/no engine is running/);
    sql(
      `INSERT INTO public.engine_leader VALUES (true, 'i', 'abcd1234', now(), now() - interval '1 hour')`
    );
    refuses(/no engine is running/);
    sql(`UPDATE public.engine_leader SET heartbeat_at = now() + interval '1 hour'`);
    refuses(/statement statistics cannot be read/);

    sql(`CREATE SCHEMA IF NOT EXISTS extensions;
      CREATE TABLE extensions.pg_stat_statements (userid oid, query text, calls bigint)`);
    const asked = (role: string, fn: string, calls: number) =>
      sql(`INSERT INTO extensions.pg_stat_statements VALUES (to_regrole('${role}'),
        'WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT "public"."${fn}"() pgrst_scalar) pgrst_call) SELECT $4::bigint', ${calls})`);
    refuses(/the running engine \(abcd1234\) has asked fn_vip_entitlement 0 times/);
    // Neither a player, nor another function whose name starts the same, is the engine.
    asked('authenticated', 'fn_vip_entitlement', 500);
    asked('service_role', 'fn_vip_entitlement_report', 500);
    asked('service_role', 'fn_vip_entitlement', 19);
    refuses(/the running engine \(abcd1234\) has asked fn_vip_entitlement 19 times/);
    asked('service_role', 'fn_vip_entitlement', 1);
    asked('service_role', 'fn_my_vip_entitlement', 500);
    refuses(/players have asked fn_my_vip_entitlement 0 times/);
    expect(opened()).toBe('f');

    asked('authenticated', 'fn_my_vip_entitlement', 20);
    file(SWITCH);
    expect(opened()).toBe('t');
    for (const [, proof] of readFileSync(SWITCH, 'utf8').matchAll(/^-- @live-proof: (.+)$/gm))
      expect(sql(`SELECT ${proof}`), proof).toBe('t');

    // Installed twice, it does not move.
    const at = sql('SELECT opened_at FROM public.vip_trial_program');
    file(SWITCH);
    expect(sql('SELECT opened_at FROM public.vip_trial_program')).toBe(at);
  } finally {
    if (started) call('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
