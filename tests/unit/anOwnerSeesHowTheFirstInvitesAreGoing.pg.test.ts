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
 * HOW A NEW CLUB'S FIRST INVITES ARE GOING (owner order, January 2, 2027), on real isolated PostgreSQL: the migration
 * as shipped. Opens are the links' own count; who joined and who played leave out everybody who did not come.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const PLAYERS = read(
  'supabase/migrations/20270102064336_an_owner_sees_how_the_first_invites_are_going.sql'
);
const id = (n: number) => `10000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [OWNER, FRIEND, STRANGER, UNION_OWNER, HORSE, SECOND] = [1, 2, 3, 4, 5, 6].map(id);
const [CLUB, UNION, EVENT] = [id(11), id(12), id(13)];

it('counts opens, the people who joined, and those of them who have played', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the first players count');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'first-players-'));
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
    sql(`CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE TABLE public.clubs(id uuid PRIMARY KEY, owner_id uuid, lifecycle_status text DEFAULT 'active',
        is_union boolean, is_platform boolean, union_id uuid,
        opening_checklist_started_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now());
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text, status text);
      CREATE TABLE public.unions(id uuid, owner_id uuid);
      CREATE TABLE public.union_clubs(club_id uuid, union_id uuid);
      CREATE TABLE public.club_invite_links(club_id uuid, inviter_id uuid, click_count int);
      CREATE TABLE public.player_stats(user_id uuid, club_id uuid, hands_played int);
      CREATE TABLE public.tournaments(id uuid, status text, started_at timestamptz);
      CREATE TABLE public.tournament_players(user_id uuid, club_id uuid, tournament_id uuid);
      CREATE TABLE smarter_private.club_horse_visits(club_id uuid, horse_id uuid);`);
    // The migration proves itself before it commits, with no club and with one.
    sql(PLAYERS.replace('\nCOMMIT;', '\nROLLBACK;'));
    sql(`INSERT INTO public.clubs(id,owner_id) VALUES('${CLUB}','${OWNER}');
      INSERT INTO public.club_members VALUES('${CLUB}','${OWNER}','owner','active');`);
    sql(PLAYERS);
    const count = (user: string = OWNER) => {
      const answer = one(
        `SELECT set_config('request.jwt.claim.sub','${user}',false); SELECT public.fn_club_first_players('${CLUB}')`
      )
        .split('\n')
        .slice(1)
        .join('');
      if (!answer) return null;
      const { clubId, opened, joined, played } = JSON.parse(answer);
      expect(clubId).toBe(CLUB);
      return [opened, joined, played];
    };
    // The owner playing alone is not a player who came.
    sql(`INSERT INTO public.player_stats VALUES('${OWNER}','${CLUB}',40)`);
    expect(count()).toEqual([0, 0, 0]);
    // Every link of this club, and no other club's.
    sql(`INSERT INTO public.club_invite_links VALUES('${CLUB}','${OWNER}',5),('${CLUB}','${FRIEND}',2),
      ('${id(99)}','${OWNER}',50)`);
    expect(count()).toEqual([7, 0, 0]);
    // Asking to join, the union's owner and a Horse the bank lent itself are not people who joined.
    sql(`INSERT INTO public.club_members VALUES('${CLUB}','${FRIEND}','player','pending'),
        ('${CLUB}','${UNION_OWNER}','player','active'),('${CLUB}','${HORSE}','player','active');
      INSERT INTO public.unions VALUES('${UNION}','${UNION_OWNER}');
      INSERT INTO public.union_clubs VALUES('${CLUB}','${UNION}');
      INSERT INTO smarter_private.club_horse_visits VALUES('${CLUB}','${HORSE}');
      INSERT INTO public.player_stats VALUES('${HORSE}','${CLUB}',90);`);
    expect(count()).toEqual([7, 0, 0]);
    sql(`UPDATE public.club_members SET status='active' WHERE user_id='${FRIEND}';
      INSERT INTO public.club_members VALUES('${CLUB}','${SECOND}','player','approved');`);
    expect(count()).toEqual([7, 2, 0]);
    // A hand somewhere else, no hands, and an event that never started are not a game here.
    sql(`INSERT INTO public.player_stats VALUES('${FRIEND}','${id(99)}',10),('${FRIEND}','${CLUB}',0);
      INSERT INTO public.tournaments VALUES('${EVENT}','REGISTERING',NULL);
      INSERT INTO public.tournament_players VALUES('${SECOND}','${CLUB}','${EVENT}');`);
    expect(count()).toEqual([7, 2, 0]);
    sql(`UPDATE public.tournaments SET status='CANCELLED', started_at=now()`);
    expect(count()).toEqual([7, 2, 0]);
    sql(`UPDATE public.tournaments SET status='RUNNING'`);
    expect(count()).toEqual([7, 2, 1]);
    sql(
      `UPDATE public.player_stats SET hands_played=1 WHERE user_id='${FRIEND}' AND club_id='${CLUB}'`
    );
    expect(count()).toEqual([7, 2, 2]);

    // Nobody but the owner and a co-owner in force is answered.
    expect(count(STRANGER)).toBeNull();
    for (const [role, status, answered] of [
      ['co_owner', 'active', true],
      ['co_owner', 'suspended', false],
      ['admin', 'active', false],
      ['player', 'active', false],
    ] as const) {
      sql(
        `UPDATE public.club_members SET role='${role}', status='${status}' WHERE user_id='${FRIEND}'`
      );
      expect(count(FRIEND) !== null, `${role} ${status}`).toBe(answered);
    }
    for (const change of [
      'opening_checklist_started_at=NULL',
      'is_union=true',
      'is_platform=true',
      "lifecycle_status='retired'",
    ]) {
      sql(`UPDATE public.clubs SET ${change}`);
      expect(count(), change).toBeNull();
      sql(
        `UPDATE public.clubs SET opening_checklist_started_at=now(),is_union=false,is_platform=false,lifecycle_status='active'`
      );
    }
    expect(
      one(`SELECT string_agg(r, ',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role']) r
        WHERE has_function_privilege(r, 'public.fn_club_first_players(uuid)', 'EXECUTE')`)
    ).toBe('authenticated,service_role');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
