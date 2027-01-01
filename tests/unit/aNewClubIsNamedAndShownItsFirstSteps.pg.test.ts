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
 * A CLUB IS NAMED BY ITS OWNER, AND A NEW CLUB'S FIRST STEPS ARE READ FROM WHAT
 * HAPPENED (owner order, January 1, 2027), on real isolated PostgreSQL: both
 * migrations as shipped.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const NAMES = read(
  'supabase/migrations/20270101163402_a_club_is_given_a_real_name_by_its_owner.sql'
);
const STEPS = read(
  'supabase/migrations/20270101163513_a_new_club_shows_its_owner_the_first_steps.sql'
);
const id = (n: number) => `10000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [OWNER, FRIEND, STRANGER, UNION_OWNER] = [id(1), id(2), id(3), id(4)];
const [CLUB, UNION, EVENT] = [id(11), id(12), id(13)];

it('refuses a made-up club name, and ticks a first step only for what happened', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin)
    throw new Error(
      'PostgreSQL binaries are required for the owner name and first steps regression'
    );
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'owner-first-steps-'));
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
    sql(`CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE TABLE public.clubs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id int, name text, slug text,
        description text, color_theme text, is_public boolean, requires_approval boolean, owner_id uuid, level int,
        logo_url text, avatar_url text, lifecycle_status text DEFAULT 'active', is_union boolean, is_platform boolean,
        union_id uuid, opening_checklist_started_at timestamptz DEFAULT now(),
        created_at timestamptz DEFAULT now());
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text, status text, chip_balance numeric);
      CREATE TABLE public.club_creation_requests(user_id uuid, request_id uuid, club_id uuid);
      CREATE TABLE public.unions(id uuid, owner_id uuid);
      CREATE TABLE public.union_clubs(club_id uuid, union_id uuid);
      CREATE TABLE public.chip_transactions(club_id uuid, transaction_type text, from_user_id uuid, to_user_id uuid);
      CREATE TABLE public.player_stats(club_id uuid, hands_played int);
      CREATE TABLE public.rake_attributions(club_id uuid);
      CREATE TABLE public.tournaments(id uuid, status text, started_at timestamptz);
      CREATE TABLE public.tournament_players(club_id uuid, tournament_id uuid);
      CREATE FUNCTION public.fn_club_membership_lock(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION public.fn_club_membership_count(uuid) RETURNS int LANGUAGE sql AS $$ SELECT 0 $$;
      CREATE FUNCTION public.fn_club_membership_cap() RETURNS int LANGUAGE sql AS $$ SELECT 10 $$;
      CREATE FUNCTION public.fn_club_creation_open(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;`);
    sql(NAMES);
    // Each migration proves its function before it commits, with no club and with one.
    sql(STEPS.replace('\nCOMMIT;', '\nROLLBACK;'));
    sql(`INSERT INTO public.clubs(id,name,owner_id) VALUES('${id(70)}','Probe','${STRANGER}')`);
    sql(STEPS);
    sql(`DELETE FROM public.clubs WHERE id='${id(70)}'`);
    const as = (user: string, query: string) =>
      one(`SELECT set_config('request.jwt.claim.sub','${user}',false); ${query}`)
        .split('\n')
        .slice(1)
        .join('');

    // ── The name ──
    const create = (name: string, request: string) =>
      as(
        OWNER,
        `SELECT public.fn_create_club_atomic_membership_impl('${request}','${name}')->>'name'`
      );
    const available = (name: string) => one(`SELECT public.fn_club_name_available('${name}')`);
    for (const name of ['Poker Club 344050e9', ' POKER  club 41AABFEC ']) {
      expect(() => create(name, id(50)), name).toThrow(/Give Your Club Its Own Unique Name/);
      expect(available(name), name).toBe('f');
    }
    for (const name of ['', '   ', 'AB'])
      expect(() => create(name, id(50)), name).toThrow(/between 3 and 30/);
    expect(one('SELECT count(*) FROM public.clubs')).toBe('0');
    expect(available('Friday Night Aces')).toBe('t');
    expect(create(' Friday Night Aces ', id(50))).toBe('Friday Night Aces');
    expect(available('friday night aces')).toBe('f');
    // A club already made by an older app is still its answer when it asks again.
    sql(`INSERT INTO public.clubs(id,name,owner_id) VALUES('${id(60)}','Poker Club 41aabfec','${OWNER}');
      INSERT INTO public.club_creation_requests VALUES('${OWNER}','${id(51)}','${id(60)}');`);
    expect(create('Poker Club 41aabfec', id(51))).toBe('Poker Club 41aabfec');

    // ── The first steps ──
    sql(`INSERT INTO public.clubs(id,name,owner_id) VALUES('${CLUB}','Aces','${OWNER}');
      INSERT INTO public.club_members VALUES('${CLUB}','${OWNER}','owner','active',0);
      INSERT INTO public.unions VALUES('${UNION}','${UNION_OWNER}');`);
    const steps = (user = OWNER) => {
      const answer = as(user, `SELECT public.fn_club_first_steps('${CLUB}')`);
      if (!answer) return null;
      const { clubId, invited, chipsSent, gamePlayed } = JSON.parse(answer);
      expect(clubId).toBe(CLUB);
      return [invited, chipsSent, gamePlayed].map(Number).join('');
    };
    const sent = (type: string, from: string, to: string) =>
      sql(`INSERT INTO public.chip_transactions VALUES('${CLUB}','${type}','${from}','${to}')`);
    expect(steps()).toBe('000');
    // Somebody asking to join, and the union's owner put in by the union rule, were not invited.
    sql(`INSERT INTO public.club_members VALUES('${CLUB}','${FRIEND}','player','pending',0),
        ('${CLUB}','${UNION_OWNER}','player','active',0);
      UPDATE public.clubs SET union_id='${UNION}' WHERE id='${CLUB}';`);
    expect(steps()).toBe('000');
    sql(`UPDATE public.clubs SET union_id=NULL WHERE id='${CLUB}';
      INSERT INTO public.union_clubs VALUES('${CLUB}','${UNION}');`);
    expect(steps()).toBe('000');
    sql(`UPDATE public.club_members SET status='active' WHERE user_id='${FRIEND}'`);
    expect(steps()).toBe('100');
    // The owner staking himself, and a prize, are not chips sent to somebody else.
    sent('club_bank_send', OWNER, OWNER);
    sent('wheel_prize', OWNER, FRIEND);
    expect(steps()).toBe('100');
    sent('club_bank_send', OWNER, FRIEND);
    expect(steps()).toBe('110');
    // An event nobody has played yet, or a cancelled one, is not a game.
    sql(`INSERT INTO public.player_stats VALUES('${CLUB}',0);
      INSERT INTO public.tournaments VALUES('${EVENT}','REGISTERING',NULL);
      INSERT INTO public.tournament_players VALUES('${CLUB}','${EVENT}');`);
    expect(steps()).toBe('110');
    sql(`UPDATE public.tournaments SET status='CANCELLED', started_at=now()`);
    expect(steps()).toBe('110');
    for (const [play, undo] of [
      ["UPDATE public.tournaments SET status='RUNNING'", 'DELETE FROM public.tournaments'],
      [
        `INSERT INTO public.rake_attributions VALUES('${CLUB}')`,
        'DELETE FROM public.rake_attributions',
      ],
      ['UPDATE public.player_stats SET hands_played=1', ''],
    ]) {
      sql(play);
      expect(steps(), play).toBe('111');
      if (undo) sql(undo);
    }
    // Once done it stays done, whoever leaves.
    sql(`DELETE FROM public.club_members WHERE user_id<>'${OWNER}'`);
    expect(steps()).toBe('111');

    // Nobody but the owner and a co-owner in force is answered.
    expect(steps(STRANGER)).toBeNull();
    for (const [role, status, answered] of [
      ['co_owner', 'active', true],
      ['co_owner', 'suspended', false],
      ['admin', 'active', false],
      ['player', 'active', false],
    ] as const) {
      sql(`DELETE FROM public.club_members WHERE user_id='${FRIEND}';
        INSERT INTO public.club_members VALUES('${CLUB}','${FRIEND}','${role}','${status}',0);`);
      expect(steps(FRIEND) !== null, `${role} ${status}`).toBe(answered);
    }
    // A club from before the opening marker, a union and a closed club have no list.
    for (const change of [
      'opening_checklist_started_at=NULL',
      'is_union=true',
      'is_platform=true',
      "lifecycle_status='retired'",
    ]) {
      const undo =
        "opening_checklist_started_at=now(),is_union=false,is_platform=false,lifecycle_status='active'";
      sql(`UPDATE public.clubs SET ${change}`);
      expect(steps(), change).toBeNull();
      sql(`UPDATE public.clubs SET ${undo}`);
    }
    const may = (fn: string) =>
      one(
        `SELECT string_agg(r, ',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role']) r
          WHERE has_function_privilege(r, '${fn}', 'EXECUTE')`
      );
    expect(may('public.fn_club_first_steps(uuid)')).toBe('authenticated,service_role');
    expect(may('smarter_private.club_name_is_generated(text)')).toBe('');
    expect(may('public.fn_club_name_available(text)')).toBe('anon,authenticated,service_role');
    expect(
      may('public.fn_create_club_atomic_membership_impl(uuid,text,text,text,boolean,boolean,text)')
    ).toBe('service_role');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
