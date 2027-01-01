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
 * PostgreSQL: the installed doors, then the migration as shipped over them, asked
 * by every role in a club on its own and in a club of a union.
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
  'stranger',
] as const;
type Role = (typeof ROLES)[number];
const CLUBS = { alone: SOLO, 'in a union': MEMBER_CLUB } as const;
type Club = keyof typeof CLUBS;
const person = (club: Club, role: Role) =>
  id(2, (club === 'alone' ? 10 : 30) + ROLES.indexOf(role));
const table = (club: Club) => id(3, club === 'alone' ? 1 : 2);
const template = (club: Club) => id(4, club === 'alone' ? 1 : 2);
const STAFF: Role[] = ['owner', 'co_owner', 'admin'];

it('no stranger, agent or suspended member runs a club', () => {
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
        INSERT INTO public.tables (id, club_id, bomb_pot_enabled) VALUES ('${table(club)}', '${key}', true);
        INSERT INTO public.tables (id, club_id, is_template) VALUES ('${template(club)}', '${key}', true);
        INSERT INTO public.club_members (club_id, user_id, role) VALUES ${ROLES.filter(
          (role) => role !== 'stranger'
        )
          .map((role) => `('${key}', '${person(club, role)}', '${role}')`)
          .join(', ')};`);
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
    const doors: Record<string, (club: Club, who: string) => boolean> = {
      rules: (club, who) =>
        as(who, `SELECT 'done' FROM public.fn_set_club_rules('${CLUBS[club]}', 'x')`) === 'done',
      'force a bomb pot': (club, who) =>
        as(who, `SELECT public.fn_request_manual_bomb_pot('${table(club)}')->>'ok'`) === 'true',
      'bomb pot settings': (club, who) =>
        as(who, `SELECT public.fn_update_table_bomb_settings('${table(club)}', '{}')->>'ok'`) ===
        'true',
      'open a table': (club, who) =>
        /^[0-9a-f-]{36}$/.test(
          as(who, `SELECT public.fn_launch_table_from_template('${template(club)}')`)
        ),
      announce: (club, who) =>
        as(
          who,
          `INSERT INTO public.club_announcements (club_id) VALUES ('${CLUBS[club]}') RETURNING 'done'`
        ) === 'done',
      blacklist: (club, who) =>
        as(
          who,
          `INSERT INTO public.blacklists (club_id, banned_by) VALUES ('${CLUBS[club]}', '${who}') RETURNING 'done'`
        ) === 'done',
    };
    const allowed = (door: string, club: Club) =>
      ROLES.filter((role) => doors[door](club, person(club, role)));
    const setStatus = (club: Club, by: Role, on: Role, status: string) =>
      JSON.parse(
        as(
          person(club, by),
          `SELECT public.fn_club_set_member_status('${CLUBS[club]}', '${person(club, on)}', '${status}')`
        )
      );

    // What production held: a stranger runs three doors, and an agent opens tables.
    for (const club of Object.keys(CLUBS) as Club[]) {
      for (const door of ['rules', 'force a bomb pot', 'bomb pot settings'])
        expect(allowed(door, club), `${door}, before`).toEqual([...STAFF, 'stranger']);
      expect(allowed('open a table', club), 'before').toEqual([...STAFF, 'agent']);
      expect(setStatus(club, 'owner', 'admin', 'suspended').success).toBe(true);
    }

    sql(MIGRATION);

    for (const club of Object.keys(CLUBS) as Club[]) {
      for (const door of ['rules', 'force a bomb pot', 'bomb pot settings', 'announce'])
        expect(allowed(door, club), `${door}, ${club}`).toEqual(STAFF);
      expect(allowed('blacklist', club), club).toEqual([...STAFF, 'super_agent']);
      // Games of a union club are the union's own; a club on its own opens its own.
      expect(allowed('open a table', club), club).toEqual(club === 'alone' ? STAFF : []);

      for (const status of ['suspended', 'banned'])
        for (const staff of ['co_owner', 'admin'] as const)
          expect(setStatus(club, 'owner', staff, status)).toEqual({
            success: false,
            error: 'Change This Staff Member To Player Before Suspending Or Banning Them',
          });
      for (const member of ['super_agent', 'agent', 'sub_agent', 'player'] as const)
        expect(setStatus(club, 'admin', member, 'suspended').success, member).toBe(true);
      expect(setStatus(club, 'agent', 'player', 'suspended').success).toBe(false);
    }
    expect(doors['open a table']('in a union', UNION_OWNER)).toBe(true);

    sql("UPDATE public.club_members SET status = 'suspended' WHERE role = 'super_agent'");
    for (const club of Object.keys(CLUBS) as Club[])
      expect(allowed('blacklist', club), 'a suspended super agent').toEqual(STAFF);
    expect(
      one("SELECT count(*) FROM public.clubs WHERE settings ? 'rules_text'"),
      'nothing was left'
    ).toBe('0');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
