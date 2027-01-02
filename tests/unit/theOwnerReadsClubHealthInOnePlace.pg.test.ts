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
 * CLUB HEALTH (owner order, January 2, 2027), on real isolated PostgreSQL: the migration as shipped. Where the chips are,
 * counted once each, and the events nobody filled, never the ones somebody called off.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const HEALTH = read(
  'supabase/migrations/20270102070559_the_owner_reads_club_health_in_one_place.sql'
);
const id = (n: number) => `10000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [OWNER, FRIEND, STRANGER, HORSE, BANNED] = [1, 2, 3, 4, 5].map(id);
const [CLUB, OTHER, CASH, FELT] = [11, 12, 21, 22].map(id);

it('says where the chips are and how many events did not fill, to the owner alone', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the club health read');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'club-health-'));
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
        asset text DEFAULT 'chips', chip_treasury numeric, created_at timestamptz DEFAULT now());
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text, status text, chip_balance numeric,
        last_active_at timestamptz);
      CREATE TABLE public.profiles(id uuid PRIMARY KEY, status text, last_login timestamptz, last_seen timestamptz);
      CREATE FUNCTION public.fn_ca_listed_player(p uuid) RETURNS boolean LANGUAGE sql STABLE AS
        $$ SELECT p <> '${id(9)}' $$;
      CREATE TABLE public.tables(id uuid, club_id uuid, tournament_id uuid, status text DEFAULT 'running');
      CREATE TABLE public.table_seats(table_id uuid, club_id uuid, user_id uuid, stack numeric, left_at timestamptz);
      CREATE TABLE public.tournaments(id uuid DEFAULT gen_random_uuid(), club_id uuid, status text, min_players int,
        start_time timestamptz, started_at timestamptz);
      CREATE TABLE public.tournament_cancellation_receipts(tournament_id uuid, source_player_count int, settled_at timestamptz);
      CREATE TABLE smarter_private.club_horse_visits(club_id uuid, horse_id uuid, status text);
      CREATE FUNCTION public.fn_club_bank_role(p_club_id uuid, p_user_id uuid DEFAULT NULL) RETURNS text LANGUAGE sql STABLE AS
        $$ SELECT CASE WHEN EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = auth.uid()) THEN 'owner'
             ELSE (SELECT m.role FROM public.club_members m WHERE m.club_id = p_club_id AND m.user_id = auth.uid() AND m.status = 'active') END $$;`);
    // The migration proves itself before it commits, with no club and with one.
    sql(HEALTH.replace('\nCOMMIT;', '\nROLLBACK;'));
    sql(`INSERT INTO public.clubs(id,owner_id,chip_treasury) VALUES('${CLUB}','${OWNER}',900.5)`);
    sql(HEALTH);
    const health = (user: string = OWNER) =>
      JSON.parse(
        one(
          `SELECT set_config('request.jwt.claim.sub','${user}',false); SELECT public.fn_club_health('${CLUB}')`
        )
          .split('\n')
          .slice(1)
          .join('')
      );
    const { success, club_id, ...empty } = health();
    expect([success, club_id]).toEqual([true, CLUB]);
    expect(empty).toEqual({
      bank: 900.5,
      in_wallets: 0,
      at_tables: 0,
      with_horses: 0,
      members: 0,
      members_seen: 0,
      events_due: 0,
      events_short: 0,
    });

    // ── The chips: its own members, cash tables wherever they are, and its lent Horse apart ──
    sql(`INSERT INTO public.club_members VALUES('${CLUB}','${OWNER}','owner','active',100),
        ('${CLUB}','${FRIEND}','player',NULL,20.25),('${CLUB}','${BANNED}','player','banned',7),
        ('${CLUB}','${HORSE}','player','active',3),('${OTHER}','${FRIEND}','player','active',5000);
      INSERT INTO smarter_private.club_horse_visits VALUES('${CLUB}','${HORSE}','open');
      INSERT INTO public.tables VALUES('${CASH}','${CLUB}',NULL),('${FELT}','${CLUB}','${id(30)}');
      INSERT INTO public.table_seats VALUES('${CASH}','${CLUB}','${FRIEND}',40,NULL),
        ('${CASH}','${CLUB}','${HORSE}',60,NULL),('${CASH}','${CLUB}','${FRIEND}',999,now()),
        ('${CASH}','${OTHER}','${STRANGER}',77,NULL),('${FELT}','${CLUB}','${FRIEND}',10000,NULL);`);
    expect(health()).toMatchObject({ in_wallets: 120.25, at_tables: 40, with_horses: 63 });
    // ── The members: a lent Horse at the table is neither one of them nor one seen ──
    const members = () => {
      const { members: all, members_seen } = health();
      return [all, members_seen];
    };
    sql(`INSERT INTO public.profiles(id) SELECT DISTINCT user_id FROM public.club_members`);
    // The owner has not been heard from, his friend is at a table, and the banned one is not on the roster.
    expect(members()).toEqual([2, 1]);
    sql(`UPDATE public.profiles SET last_seen=now() - interval '8 days' WHERE id='${OWNER}'`);
    expect(members()).toEqual([2, 1]);
    for (const heard of [
      `UPDATE public.profiles SET last_login=now() - interval '6 days' WHERE id='${OWNER}'`,
      `UPDATE public.profiles SET last_login=NULL, last_seen=now() WHERE id='${OWNER}'`,
      `UPDATE public.profiles SET last_seen=NULL WHERE id='${OWNER}';
        UPDATE public.club_members SET last_active_at=now() WHERE user_id='${OWNER}'`,
    ]) {
      sql(heard);
      expect(members(), heard).toEqual([2, 2]);
    }
    // Somebody the roster does not list, and a closed account, are not members here either.
    sql(`INSERT INTO public.club_members VALUES('${CLUB}','${id(9)}','player','active',0),
        ('${CLUB}','${id(8)}','player','active',0);
      INSERT INTO public.profiles VALUES('${id(9)}',NULL,now(),now()),('${id(8)}','deleted',now(),now());`);
    expect(members()).toEqual([2, 2]);
    // Gone home, he is a member like anybody else.
    sql(`UPDATE smarter_private.club_horse_visits SET status='closed'`);
    expect(health()).toMatchObject({ in_wallets: 123.25, at_tables: 100, with_horses: 0 });
    expect(members()).toEqual([3, 3]);

    // ── The events ──
    const event = (
      status: string,
      start: string,
      started: string,
      receipt?: [players: number, settled: string],
      club = CLUB
    ) =>
      sql(`WITH t AS (INSERT INTO public.tournaments(club_id,status,min_players,start_time,started_at)
          VALUES('${club}','${status}',3,${start},${started}) RETURNING id)
        INSERT INTO public.tournament_cancellation_receipts
        SELECT id, ${receipt?.[0] ?? 0}, ${receipt?.[1] ?? 'now()'} FROM t WHERE ${Boolean(receipt)}`);
    const events = () => {
      const { events_due, events_short } = health();
      return [events_due, events_short];
    };
    const day = "now() - interval '1 day'";
    event('COMPLETED', day, day);
    expect(events()).toEqual([1, 0]);
    event('CANCELLED', day, 'NULL', [1, `${day} + interval '30 minutes'`]);
    expect(events()).toEqual([2, 1]);
    // Called off before its start, called off full, still open, last week's, and another club's.
    event('CANCELLED', day, 'NULL', [0, `${day} - interval '1 hour'`]);
    event('CANCELLED', day, 'NULL', [3, `${day} + interval '1 hour'`]);
    event('REGISTERING', day, 'NULL');
    event('CANCELLED', "now() - interval '8 days'", 'NULL', [0, 'now()']);
    event('CANCELLED', day, 'NULL', [0, 'now()'], OTHER);
    event('REGISTERING', "now() + interval '1 day'", 'NULL');
    expect(events()).toEqual([2, 1]);

    // ── Nobody else ──
    for (const [role, status, answered] of [
      ['co_owner', 'active', true],
      ['co_owner', 'suspended', false],
      ['admin', 'active', false],
      ['player', 'active', false],
    ] as const) {
      sql(`UPDATE public.club_members SET role='${role}', status='${status}'
        WHERE user_id='${FRIEND}' AND club_id='${CLUB}'`);
      const answer = health(FRIEND);
      expect(answer.success, `${role} ${status}`).toBe(answered);
      if (!answered) expect(Object.keys(answer).sort()).toEqual(['error', 'success']);
    }
    expect(health(STRANGER)).not.toHaveProperty('bank');
    sql(`UPDATE public.clubs SET asset='diamonds'`);
    expect(health().success).toBe(false);
    expect(
      one(`SELECT string_agg(r, ',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role']) r
        WHERE has_function_privilege(r, 'public.fn_club_health(uuid)', 'EXECUTE')`)
    ).toBe('authenticated,service_role');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
