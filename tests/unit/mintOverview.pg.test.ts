import { expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

it('reconciles both assets at distinct cutoffs without repeated historical scans', () => {
  const root = resolve(__dirname, '../..');
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for Mint overview qualification');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(root, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'overview-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? serverUser : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const server = (cmd: string) => cmd === 'initdb' || cmd === 'pg_ctl';
  const run = (cmd: string, args: string[], input?: string) =>
    asRoot && server(cmd)
      ? execFileSync('runuser', ['-u', serverUser, '--', `${bin}/${cmd}`, ...args], {
          cwd: scratch,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      : execFileSync(`${bin}/${cmd}`, args, {
          cwd: root,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        resolve(scratch, 'postgres.log'),
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;

    sql(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$SELECT current_setting('test.actor',true)$$;
      CREATE TABLE profiles(id uuid,role text,diamonds numeric);
      CREATE TABLE clubs(chip_treasury numeric);
      CREATE TABLE union_wallets(chip_balance numeric);
      CREATE TABLE club_members(chip_balance numeric);
      CREATE TABLE table_seats(stack numeric,left_at timestamptz);
      CREATE TABLE ca_mint_policy(id int,per_operation_cap_chips numeric,rolling_24h_cap_chips numeric,per_operation_cap_diamonds numeric,rolling_24h_cap_diamonds numeric,note text,updated_at timestamptz);
      CREATE TABLE ca_mint_ledger(op_id text,origin text,asset text,action text,amount numeric,created_at timestamptz);
      CREATE TABLE ca_supply_snapshots(total numeric,taken_at timestamptz,unexplained numeric);
      CREATE TABLE ca_diamond_house(balance numeric);
      CREATE FUNCTION fn_ca_arena_diamonds() RETURNS numeric LANGUAGE sql AS 'SELECT 4';
      CREATE FUNCTION fn_ca_mint_issued_24h(text) RETURNS numeric LANGUAGE sql AS 'SELECT 9';
    `);
    const files = resolve(root, 'supabase/migrations');
    const prior = readFileSync(
      resolve(
        files,
        '20260905041033_one_mint_for_diamonds_the_register_follows_the_diamond_journ.sql'
      ),
      'utf8'
    );
    // The installed predecessor omitted three comments in the JSON construction.
    const start = prior.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_mint_overview()');
    sql(prior.slice(start, prior.indexOf('$function$;', start) + 11).replace(/^ {4}--.*\n/gm, ''));
    const migration = readFileSync(
      resolve(files, '20261227084352_the_mint_overview_reads_the_register_once.sql'),
      'utf8'
    );
    sql(migration);
    expect(
      one(
        "SELECT has_function_privilege('anon','public.fn_ca_mint_overview()','execute'),has_function_privilege('authenticated','public.fn_ca_mint_overview()','execute'),has_function_privilege('service_role','public.fn_ca_mint_overview()','execute')"
      )
    ).toBe('f|t|t');
    expect(JSON.parse(one('SELECT fn_ca_mint_overview()'))).toEqual({
      ok: false,
      reason: 'the_mint_is_admin_only',
    });
    sql("ALTER DATABASE postgres SET test.actor='service_role'");
    const overview = () => JSON.parse(one('SELECT fn_ca_mint_overview()'));
    expect(overview()).toMatchObject({
      ok: true,
      mint_operations: 0,
      by_origin: [],
      reconciliation: { balanced: null },
    });
    sql(`
      INSERT INTO ca_mint_policy VALUES(1,10,100,20,200,NULL,now());
      INSERT INTO profiles(diamonds) VALUES(10),(0);
      INSERT INTO ca_diamond_house VALUES(5);
      INSERT INTO table_seats VALUES(3,NULL),(100,now());
      INSERT INTO ca_mint_ledger VALUES
       ('register-opening-baseline:1','baseline','chips','mint',100,now()-interval '3 days'),
       ('register-opening-baseline-correction:1','baseline','chips','burn',2,now()-interval '2 days'),
       ('1','operator','chips','mint',8,now()-interval '2 hours'),
       ('2','operator','chips','burn',6.25,now()),
       ('3','baseline','diamonds','mint',16,now()-interval '3 days'),
       ('4','reward','diamonds','mint',5,now()-interval '2 days'),
       ('5','reward','diamonds','mint',1,now()),
       ('6','shop','diamonds','burn',3,now());
      INSERT INTO ca_supply_snapshots VALUES (109,now()-interval '1 hour',1);
    `);
    expect(overview()).toMatchObject({
      chips_issued: 99.75,
      diamonds_issued: 19,
      mint_operations: 8,
      diamond_holders: 1,
      chips_on_the_felt: 3,
      reconciliation: {
        register_net_at_meter: 106,
        difference: 3,
        unexplained_since_baseline: 3,
        balanced: true,
      },
      issuance: {
        issued_since_baseline: 8,
        issued_24h: 8,
        retired_24h: 6.25,
        retired_since_baseline: 6.25,
      },
      policy: { headroom_24h_chips: 92 },
      diamonds: {
        balanced: true,
        headroom_24h: 191,
        issued_since_baseline: 6,
        issued_24h: 1,
        retired_24h: 3,
        by_origin: expect.arrayContaining([
          expect.objectContaining({ origin: 'reward', operations: 2, amount: 6 }),
        ]),
        by_origin_24h: expect.arrayContaining([
          expect.objectContaining({ origin: 'reward', operations: 1, amount: 1 }),
        ]),
      },
    });
    const body = one("SELECT pg_get_functiondef('fn_ca_mint_overview()'::regprocedure)");
    expect(body.match(/FROM public\.ca_mint_ledger/gi)).toHaveLength(3);
    expect(body).not.toMatch(/fn_ca_mint_supply|register_vs_supply/i);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
