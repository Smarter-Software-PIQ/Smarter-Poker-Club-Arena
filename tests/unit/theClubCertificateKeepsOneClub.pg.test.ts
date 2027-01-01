import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * THE CLUB CERTIFICATE KEEPS ONE CLUB (2026-12-31), on real isolated
 * PostgreSQL: the installed readers, then the migration as shipped over them.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/certification-inventory-installed-20261231.sql');
const MIGRATION = read(
  'supabase/migrations/20261231231956_the_club_certificate_keeps_one_club_and_its_accounts.sql'
);
const id = (n: number) => `10000000-0000-0000-0000-00000000000${n}`;
const [STANDING, RESIDUE, PLAYER, NEW, OLD, LEFT, REAL] = [1, 2, 3, 4, 5, 6, 7].map(id);

it('keeps the standing accounts out of the residue sweep and lets their schedules run', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the standing club regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'standing-club-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const run = (cmd: string, args: string[], input?: string) => {
    const drop = asRoot && cmd !== 'psql';
    return execFileSync(
      drop ? 'runuser' : `${bin}/${cmd}`,
      drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    );
  };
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
    sql(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.profiles(id uuid PRIMARY KEY, email text, status text,
        is_horse boolean, is_admin boolean, created_at timestamptz);
      CREATE TABLE public.clubs(id uuid PRIMARY KEY, owner_id uuid, created_at timestamptz);
      CREATE TABLE public.tournament_schedules(id uuid PRIMARY KEY, club_id uuid, created_at timestamptz);
      CREATE FUNCTION public.fn_ca_reserved_certification_identity(p_user_id uuid) RETURNS boolean
        LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id
          AND p.email LIKE 'ca-customization-cert-postdeploy-%@example.invalid') $$;
      ${INSTALLED}
      INSERT INTO public.profiles(id, email, status, created_at) VALUES
        ('${STANDING}', 'ca-customization-cert-postdeploy-standing-owner@example.invalid', 'active', now() - interval '9 days'),
        ('${RESIDUE}', 'ca-customization-cert-postdeploy-1767222000000-abc@example.invalid', 'active', now() - interval '9 days'),
        ('${PLAYER}', 'standing-owner@example.com', 'active', now() - interval '9 days');
      INSERT INTO public.clubs SELECT id, id, now() - interval '9 days' FROM public.profiles;
      INSERT INTO public.tournament_schedules VALUES
        ('${NEW}', '${STANDING}', now() - interval '161 minutes'),
        ('${OLD}', '${STANDING}', now() - interval '163 minutes'),
        ('${LEFT}', '${RESIDUE}', now()),
        ('${REAL}', '${PLAYER}', now() - interval '9 days');`);
    const listed = () => [
      one("SELECT string_agg(id::text, ',') FROM public.fn_ca_stale_certification_accounts(now())"),
      one(
        "SELECT string_agg(id::text, ',') FROM public.fn_ca_stale_certification_accounts_after(now(), NULL, NULL)"
      ),
    ];
    /** Which schedules may no longer create events. */
    const stopped = () =>
      Object.fromEntries(
        Object.entries({ NEW, OLD, LEFT, REAL }).map(([name, id]) => [
          name,
          one(`SELECT public.fn_ca_certification_schedule_past_its_run('${id}')`) === 't',
        ])
      );

    // As installed, the sweep would retire the standing club between two runs,
    // and its recurring tournaments would never create an event.
    expect(listed()[0]).toContain(STANDING);
    expect(listed()[1]).toContain(STANDING);
    expect(stopped()).toEqual({ NEW: true, OLD: true, LEFT: true, REAL: false });

    sql(MIGRATION);

    expect(listed()).toEqual([RESIDUE, RESIDUE]);
    expect(stopped()).toEqual({ NEW: false, OLD: true, LEFT: true, REAL: false });
    const standing = (id: string) =>
      one(`SELECT public.fn_ca_is_standing_certification_identity('${id}')`);
    expect([STANDING, RESIDUE, PLAYER].map(standing)).toEqual(['t', 'f', 'f']);
    sql(`UPDATE public.profiles SET is_admin = true WHERE id = '${STANDING}'`);
    expect(standing(STANDING)).toBe('f');
    for (const door of [
      'fn_ca_is_standing_certification_identity(uuid)',
      'fn_ca_stale_certification_accounts(timestamptz)',
      'fn_ca_stale_certification_accounts_after(timestamptz,timestamptz,uuid)',
      'fn_ca_certification_schedule_past_its_run(uuid,timestamptz)',
    ])
      expect(
        one(
          `SELECT string_agg(r||':'||has_function_privilege(r,'public.${door}','EXECUTE'),',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role']) r`
        ),
        door
      ).toBe('anon:false,authenticated:false,service_role:true');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
