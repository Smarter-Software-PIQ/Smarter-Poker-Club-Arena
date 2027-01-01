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
 * THE UNION OWNER LEAVES WITH THE UNION (2026-12-31), on real isolated
 * PostgreSQL over production's own membership guards. Dan: "I'M ONLY NEEDED TO
 * BE ADDED TO CLUBS THAT ARE A PART OF THE UNION."
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const FIXTURE = read('tests/fixtures/union-owner-membership-db/fixture.sql');
const MEMBER_RULE = read(
  'supabase/migrations/20261012112707_the_union_owner_is_a_member_of_every_club.sql'
);
const MIGRATION = read(
  'supabase/migrations/20270101000641_the_union_owner_leaves_with_the_union.sql'
);
const KEPT = MEMBER_RULE.slice(
  MEMBER_RULE.indexOf('CREATE OR REPLACE FUNCTION public.fn_union_owner_membership_is_kept()'),
  MEMBER_RULE.indexOf(
    'INSERT INTO public.ca_declared_money_triggers',
    MEMBER_RULE.indexOf('trg_union_owner_membership_is_kept')
  )
);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, HOST, OTHER_OWNER] = [1, 2, 3].map(id);
const [UNION, OTHER_UNION] = [11, 12].map(id);
// One club for each way the owner can stand in it.
const MADE = id(21);
const BEFORE = id(22);
const CHIPS = id(23);
const STAFF = id(24);
const SEATED = id(25);
const HIS = id(26);
const MOVED = id(27);
const ENTERED = id(28);
const CLUBS = [MADE, BEFORE, CHIPS, STAFF, SEATED, HIS, MOVED, ENTERED];

it('never leaves a union owner inside a club because of a union it has left', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the union owner regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'union-owner-leaves-'));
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
    sql(`DO $r$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN CREATE ROLE postgres SUPERUSER LOGIN; END IF;
      END $r$;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;`);
    sql(FIXTURE);
    sql(`CREATE SCHEMA IF NOT EXISTS smarter_private;
      ALTER TABLE public.club_members ADD COLUMN diamonds numeric DEFAULT 0;
      CREATE TABLE public.tables(id uuid, club_id uuid);
      CREATE TABLE public.table_seats(table_id uuid, user_id uuid, left_at timestamptz);
      CREATE TABLE public.tournaments(id uuid, club_id uuid);
      CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, status text);
      ${KEPT}
      INSERT INTO public.profiles(id, username) VALUES ('${OWNER}','owner'), ('${HOST}','host'), ('${OTHER_OWNER}','other');
      INSERT INTO public.unions(id, name, owner_id) VALUES ('${UNION}','Union','${OWNER}'), ('${OTHER_UNION}','Other','${OTHER_OWNER}');`);
    const seed = () =>
      sql(`DELETE FROM public.clubs;
        DELETE FROM public.tables; DELETE FROM public.table_seats;
        DELETE FROM public.tournaments; DELETE FROM public.tournament_players;
        INSERT INTO public.clubs(id, name, owner_id) VALUES ${CLUBS.map(
          (club) => `('${club}','c','${club === HIS ? OWNER : HOST}')`
        ).join(',')};
        INSERT INTO public.union_clubs(union_id, club_id, joined_at) VALUES ${CLUBS.map(
          (club) => `('${UNION}','${club}','2026-10-21 19:03')`
        ).join(',')};
        INSERT INTO public.club_members(club_id, user_id, role, joined_at) VALUES ${CLUBS.map(
          (club) =>
            `('${club}','${OWNER}','${club === STAFF ? 'admin' : club === HIS ? 'owner' : 'player'}','${
              club === BEFORE ? '2026-01-05' : '2026-10-21 19:03'
            }')`
        ).join(
          ','
        )}, ${CLUBS.map((club) => `('${club}','${HOST}','player','2026-10-22')`).join(',')};
        UPDATE public.club_members SET chip_balance = 2 WHERE club_id = '${CHIPS}' AND user_id = '${OWNER}';
        INSERT INTO public.tables VALUES ('${id(31)}','${SEATED}');
        INSERT INTO public.table_seats VALUES ('${id(31)}','${OWNER}',NULL);
        INSERT INTO public.tournaments VALUES ('${id(32)}','${ENTERED}');
        INSERT INTO public.tournament_players VALUES ('${id(32)}','${OWNER}','registered');`);
    const standing = (club: string, user = OWNER) =>
      one(
        `SELECT membership_lifecycle_status FROM public.club_members WHERE club_id = '${club}' AND user_id = '${user}'`
      );
    const leave = (club: string) => sql(`DELETE FROM public.union_clubs WHERE club_id = '${club}'`);

    // FAIL BEFORE: the club leaves and the owner is left inside it.
    seed();
    leave(MADE);
    expect(standing(MADE)).toBe('active');

    // PASS AFTER, and a second install changes nothing.
    // Installed as production installs it, so the guards see its real owner.
    for (let time = 0; time < 2; time += 1)
      sql(`SET SESSION AUTHORIZATION postgres;\n${MIGRATION}`);
    seed();
    for (const club of CLUBS) if (club !== MOVED) leave(club);
    expect(standing(MADE)).toBe('departed');
    expect(
      one(`SELECT status || '|' || is_active || '|' || departure_reason FROM public.club_members
            WHERE club_id = '${MADE}' AND user_id = '${OWNER}'`)
    ).toBe('suspended|false|The Club Left The Union');
    // His own memberships, his own clubs, and anything he holds or plays stay.
    for (const club of [BEFORE, CHIPS, STAFF, SEATED, HIS, ENTERED])
      expect(standing(club), club).toBe('active');
    // Nobody else is touched, and the setting that permits a departure is put back.
    expect(standing(MADE, HOST)).toBe('active');
    expect(one(`SELECT count(*) FROM public.audit_trail WHERE action = 'depart_club_member'`)).toBe(
      '1'
    );
    expect(
      one(`BEGIN; UPDATE public.union_clubs SET union_id = '${OTHER_UNION}' WHERE club_id = '${MOVED}';
        SELECT '[' || COALESCE(current_setting('app.club_membership_lifecycle_write', true), '') || ']'; COMMIT;`)
    ).toContain('[]');
    expect(standing(MOVED)).toBe('departed');

    // While the club is in the union the membership cannot end, and a changed
    // rate or a deleted club is not a departure.
    seed();
    expect(() =>
      sql(`SELECT set_config('app.club_membership_lifecycle_write', 'depart', false);
        UPDATE public.club_members SET membership_lifecycle_status = 'departed', departed_at = now()
         WHERE club_id = '${MADE}' AND user_id = '${OWNER}';`)
    ).toThrow(/UNION_OWNER_MEMBERSHIP_REQUIRED/);
    sql(`UPDATE public.union_clubs SET joined_at = joined_at WHERE club_id = '${MADE}'`);
    expect(standing(MADE)).toBe('active');
    sql(`DELETE FROM public.clubs WHERE id = '${MADE}'`);
    expect(standing(MADE)).toBe('');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
