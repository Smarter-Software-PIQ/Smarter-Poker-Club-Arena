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
 * ONLY A CLUB'S OWN ACTIVE STAFF RUNS IT (2026-12-31), on real isolated
 * PostgreSQL: the installed door, then the migration as shipped over it, asked by
 * every role in a club on its own and in a club of a union.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/club-staff-doors-installed-20261231.sql');
const MIGRATION = read(
  'supabase/migrations/20270101042110_only_a_clubs_own_active_staff_runs_it.sql'
);
const id = (kind: number, n: number) =>
  `${kind}0000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`;
const [SOLO, MEMBER_CLUB, UNION] = [1, 2, 3].map((n) => id(1, n));
const UNION_OWNER = id(2, 99);
const ROLES = [
  'owner',
  'co_owner',
  'admin',
  'super_agent',
  'agent',
  'sub_agent',
  'player',
] as const;
type Role = (typeof ROLES)[number];
const CLUBS = { alone: SOLO, 'in a union': MEMBER_CLUB } as const;
type Club = keyof typeof CLUBS;
const person = (club: Club, role: Role) =>
  id(2, (club === 'alone' ? 10 : 30) + ROLES.indexOf(role));
const STAFF = ['co_owner', 'admin'] as const;
const MEMBERS = ['super_agent', 'agent', 'sub_agent', 'player'] as const;

it('no suspended member still holds a staff role', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the staff doors regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'staff-doors-'));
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
    run('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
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
    sql(INSTALLED);
    sql(`INSERT INTO public.unions VALUES ('${UNION}', '${UNION_OWNER}');
      INSERT INTO public.union_clubs VALUES ('${UNION}', '${MEMBER_CLUB}');
      INSERT INTO public.clubs (id, owner_id, union_id, is_union) VALUES
        ('${UNION}', '${UNION_OWNER}', '${UNION}', true);`);
    for (const club of Object.keys(CLUBS) as Club[]) {
      const key = CLUBS[club];
      sql(`INSERT INTO public.clubs (id, owner_id, union_id) VALUES
          ('${key}', '${person(club, 'owner')}', ${club === 'alone' ? 'NULL' : `'${UNION}'`});
        INSERT INTO public.club_members (club_id, user_id, role) VALUES ${ROLES.map(
          (role) => `('${key}', '${person(club, role)}', '${role}')`
        ).join(', ')};`);
    }

    /** One call by one signed-in person, in the browser's own role. Nothing it writes stays. */
    const as = (who: string, call: string) => {
      try {
        const lines = one(`BEGIN; SET LOCAL ROLE authenticated;
          SELECT set_config('request.jwt.claims', '{"sub":"${who}"}', true);
          ${call}; ROLLBACK`).split('\n');
        return lines.at(-1) ?? '';
      } catch (error) {
        return `refused: ${String((error as { stderr?: string }).stderr)}`;
      }
    };
    const setStatus = (club: Club, by: Role, on: Role, status: string) =>
      JSON.parse(
        as(
          person(club, by),
          `SELECT public.fn_club_set_member_status('${CLUBS[club]}', '${person(club, on)}', '${status}')`
        )
      );

    // What production held: an owner suspends staff, who keep the role and its powers.
    for (const club of Object.keys(CLUBS) as Club[])
      for (const staff of STAFF)
        expect(setStatus(club, 'owner', staff, 'suspended').success, 'before').toBe(true);

    sql(MIGRATION);

    for (const club of Object.keys(CLUBS) as Club[]) {
      for (const status of ['suspended', 'banned'])
        for (const staff of STAFF)
          expect(setStatus(club, 'owner', staff, status), club).toEqual({
            success: false,
            error: 'Change This Staff Member To Player Before Suspending Or Banning Them',
          });
      for (const staff of ['owner', ...STAFF] as const)
        for (const member of MEMBERS)
          expect(setStatus(club, staff, member, 'suspended').success, member).toBe(true);
      for (const member of MEMBERS)
        for (const other of MEMBERS.filter((role) => role !== member))
          expect(setStatus(club, member, other, 'suspended').success, member).toBe(false);

      // Somebody suspended with the role before today can still be reinstated.
      sql(`UPDATE public.club_members SET status = 'suspended'
            WHERE club_id = '${CLUBS[club]}' AND role = 'admin'`);
      expect(setStatus(club, 'owner', 'admin', 'active').success).toBe(true);
    }
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
