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
 * A GAME INVITE STAYS INSIDE ITS CLUB (2026-12-31), on real isolated PostgreSQL:
 * the installed door, then the migration as shipped over it. On New Year's Eve
 * the owner was invited to a tournament in a club he had never joined, because
 * the player who sent it was his friend.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/send-game-invite-installed-20261231.sql');
const MIGRATION = read(
  'supabase/migrations/20261231235634_a_game_invite_stays_inside_its_club.sql'
);
const [CLUB, UNION, MEMBER_CLUB, ARENA, OPEN] = [1, 2, 3, 4, 5].map(
  (n) => `10000000-0000-0000-0000-00000000000${n}`
);
const [SENDER, OUTSIDER, CLUBMATE, LEFT, WAITING, STRANGER] = [1, 2, 3, 4, 5, 6].map(
  (n) => `20000000-0000-0000-0000-00000000000${n}`
);

it('never brings a player a game in a club he is not in', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the game invite regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'game-invite-'));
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
        $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
      CREATE TABLE public.clubs(id uuid PRIMARY KEY, union_id uuid, is_union boolean, asset text DEFAULT 'chips');
      CREATE TABLE public.union_clubs(union_id uuid, club_id uuid);
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, status text, membership_lifecycle_status text);
      CREATE TABLE public.friendships(user_id uuid, friend_id uuid, status text);
      CREATE TABLE public.tournaments(id uuid, club_id uuid, union_id uuid, name text);
      CREATE TABLE public.tables(id uuid, club_id uuid, union_id uuid, name text, cluster_id uuid, tournament_id uuid);
      CREATE TABLE public.cash_games(id uuid, club_id uuid, union_id uuid, name text);
      CREATE TABLE public.club_invite_links(code text, inviter_id uuid);
      CREATE TABLE public.profiles(id uuid, alias text, username text);
      CREATE TABLE public.notifications(id uuid DEFAULT gen_random_uuid(), user_id uuid, type text, title text,
        message text, link text, action_url text, data jsonb, read boolean);
      CREATE TABLE smarter_private.ca_game_invite_sends(sender_id uuid, recipient_id uuid, target_key text,
        notification_id uuid, sent_at timestamptz DEFAULT now());
      CREATE FUNCTION public.fn_poker_can_read_games(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 IS NOT NULL $$;
      CREATE FUNCTION public.fn_club_scope_ids(p uuid) RETURNS uuid[] LANGUAGE sql STABLE AS
        $$ SELECT CASE WHEN (SELECT is_union FROM public.clubs WHERE id = p)
             THEN ARRAY(SELECT p UNION SELECT club_id FROM public.union_clubs WHERE union_id = p) ELSE ARRAY[p] END $$;
      ${INSTALLED}
      INSERT INTO public.clubs VALUES
        ('${CLUB}', NULL, false, 'chips'), ('${UNION}', '${UNION}', true, 'chips'),
        ('${MEMBER_CLUB}', '${UNION}', false, 'chips'), ('${ARENA}', NULL, false, 'diamonds');
      INSERT INTO public.union_clubs VALUES ('${UNION}', '${MEMBER_CLUB}');
      INSERT INTO public.profiles SELECT id, NULL, 'Sender' FROM (VALUES ('${SENDER}'::uuid)) v(id);
      INSERT INTO public.club_members VALUES
        ('${CLUB}', '${SENDER}', 'active', 'active'), ('${CLUB}', '${CLUBMATE}', 'approved', 'active'),
        ('${CLUB}', '${LEFT}', 'active', 'departed'), ('${CLUB}', '${WAITING}', 'pending', 'active'),
        ('${MEMBER_CLUB}', '${OUTSIDER}', 'active', 'active');
      INSERT INTO public.friendships VALUES
        ('${SENDER}', '${OUTSIDER}', 'accepted'), ('${LEFT}', '${SENDER}', 'accepted'),
        ('${SENDER}', '${WAITING}', 'accepted'), ('${CLUBMATE}', '${SENDER}', 'accepted');
      INSERT INTO public.tournaments VALUES
        ('${CLUB}', '${CLUB}', NULL, 'Club Event'), ('${UNION}', '${UNION}', '${UNION}', 'Union Event'),
        ('${ARENA}', '${ARENA}', NULL, 'Arena Event'), ('${OPEN}', NULL, NULL, 'No Club');
      INSERT INTO public.tables VALUES ('${CLUB}', '${CLUB}', NULL, 'Club Table', NULL, NULL);
      INSERT INTO public.cash_games VALUES ('${CLUB}', '${CLUB}', NULL, 'Club Lightning');`);
    const as = (call: string) =>
      one(`SELECT set_config('request.jwt.claims','{"sub":"${SENDER}"}',false); SELECT ${call}`)
        .split('\n')
        .slice(1);
    /** One invite, and whether anything reached the player's inbox. */
    const invite = (to: string, game: string, kind = 'tournament') => {
      sql('TRUNCATE public.notifications, smarter_private.ca_game_invite_sends');
      const slot = { tournament: 'p_tournament_id', cash: 'p_table_id', lightning: 'p_cluster_id' };
      const answer = JSON.parse(
        as(`public.fn_send_game_invite('${to}','${kind}',${slot[kind as 'cash']}=>'${game}')`)[0]
      );
      const inbox = Number(one(`SELECT count(*) FROM public.notifications WHERE user_id='${to}'`));
      expect(inbox, 'an answer and an inbox agree').toBe(answer.ok ? 1 : 0);
      return answer.ok ? 'sent' : answer.reason;
    };

    // What happened to the owner: a friend, and no member of the club.
    expect(invite(OUTSIDER, CLUB)).toBe('sent');

    sql(MIGRATION);

    for (const kind of ['tournament', 'cash', 'lightning'])
      expect(invite(OUTSIDER, CLUB, kind), kind).toBe('not_a_member');
    expect(invite(LEFT, CLUB), 'left the club').toBe('not_a_member');
    expect(invite(WAITING, CLUB), 'not let in yet').toBe('not_a_member');
    expect(invite(CLUBMATE, CLUB)).toBe('sent');
    // A union's game is open to every club in it, and to nobody else.
    expect(invite(OUTSIDER, UNION)).toBe('sent');
    expect(invite(CLUBMATE, UNION)).toBe('not_a_member');
    // Open to every player: a friend, and only a friend.
    for (const game of [ARENA, OPEN]) expect(invite(OUTSIDER, game)).toBe('sent');
    expect(invite(STRANGER, ARENA)).toBe('not_a_member');
    expect(invite(STRANGER, OPEN)).toBe('not_allowed');

    // The list offers exactly the friends the door lets through.
    const offered = (club: string) =>
      as(`string_agg(f::text, ',' ORDER BY f) FROM public.fn_game_invite_friends('${club}') f`)[0];
    expect(offered(CLUB)).toBe(CLUBMATE);
    expect(offered(MEMBER_CLUB)).toBe(OUTSIDER);
    expect(offered(ARENA).split(',')).toHaveLength(4);

    expect(
      one(
        "SELECT string_agg(r||':'||has_function_privilege(r,'public.fn_game_invite_friends(uuid)','EXECUTE')||has_function_privilege(r,'smarter_private.game_invite_may_reach(uuid,uuid,uuid)','EXECUTE'),',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated']) r"
      )
    ).toBe('anon:falsefalse,authenticated:truefalse');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
