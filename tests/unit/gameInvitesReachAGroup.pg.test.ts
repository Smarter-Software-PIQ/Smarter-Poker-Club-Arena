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
 * GAME INVITES GO TO A GROUP AND SAY WHAT HAPPENED (2027-01-01), on real
 * isolated PostgreSQL: the installed doors, then the migration as shipped.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/game-invite-doors-installed-20270101.sql');
const MIGRATION = read(
  'supabase/migrations/20270101224157_game_invites_go_to_a_group_and_say_what_happened.sql'
);
const LINE = read('supabase/migrations/20270102000844_the_invite_list_keeps_the_whole_line.sql');
const id = (kind: number, n: number) =>
  `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [CLUB, OTHER_CLUB] = [id(1, 1), id(1, 2)];
const [SPIN, DONE, CASH_TABLE, CLUSTER] = [id(2, 1), id(2, 2), id(2, 3), id(2, 4)];
const [OWNER, SUPER, AGENT, PLAYER, MATE, OUTSIDER, GONE] = [1, 2, 3, 4, 5, 6, 7].map((n) =>
  id(3, n)
);
const crowd = (n: number) => id(4, n);

it('reaches a group, keeps its limits, and remembers who came', () => {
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
  const scratch = mkdtempSync(resolve(cache, 'game-invites-group-'));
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
      CREATE TABLE public.clubs(id uuid PRIMARY KEY, owner_id uuid, asset text DEFAULT 'chips', union_id uuid);
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text, agent_id uuid,
        status text DEFAULT 'active', membership_lifecycle_status text DEFAULT 'active',
        last_active_at timestamptz, PRIMARY KEY (club_id, user_id));
      CREATE TABLE public.friendships(user_id uuid, friend_id uuid, status text);
      CREATE TABLE public.tournaments(id uuid, club_id uuid, union_id uuid, name text, status text);
      CREATE TABLE public.tables(id uuid, club_id uuid, union_id uuid, name text, cluster_id uuid, tournament_id uuid);
      CREATE TABLE public.cash_games(id uuid, club_id uuid, union_id uuid, name text);
      CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, status text, registered_at timestamptz);
      CREATE TABLE public.table_seats(table_id uuid, user_id uuid, left_at timestamptz);
      CREATE TABLE public.club_member_daily_stats(table_id uuid, user_id uuid, stat_date date, hands_played int, updated_at timestamptz);
      CREATE TABLE public.club_invite_links(code text, inviter_id uuid);
      CREATE TABLE public.push_subscriptions(user_id uuid, is_active boolean);
      CREATE TABLE public.ca_listed_profiles(id uuid PRIMARY KEY, username text, alias text, display_name text,
        display_name_preference text, use_real_name boolean, arena_avatar_url text, level int, is_vip boolean,
        vip_tier text, vip_expires_at timestamptz, online boolean DEFAULT false);
      CREATE VIEW public.profiles AS SELECT id, alias, username FROM public.ca_listed_profiles;
      CREATE TABLE public.notifications(id uuid DEFAULT gen_random_uuid(), user_id uuid, type text, title text,
        message text, link text, action_url text, data jsonb, read boolean);
      CREATE TABLE smarter_private.ca_game_invite_sends(id bigint GENERATED ALWAYS AS IDENTITY, sender_id uuid,
        recipient_id uuid, target_key text, notification_id uuid, sent_at timestamptz DEFAULT now());
      CREATE FUNCTION public.fn_poker_can_read_games(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 IS NOT NULL $$;
      CREATE FUNCTION public.fn_club_scope_ids(p uuid) RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY[p] $$;
      CREATE FUNCTION public.fn_club_role_rank(r text) RETURNS int LANGUAGE sql AS
        $$ SELECT CASE r WHEN 'owner' THEN 100 WHEN 'super_agent' THEN 60 WHEN 'agent' THEN 40 ELSE 0 END $$;
      CREATE FUNCTION public.fn_arena_name(a text, b text, c text, d text, e text, f text) RETURNS text LANGUAGE sql AS
        $$ SELECT coalesce(a, b) $$;
      CREATE FUNCTION public.fn_profile_presence(ids uuid[]) RETURNS TABLE(user_id uuid, is_online boolean) LANGUAGE sql AS
        $$ SELECT p.id, p.online FROM public.ca_listed_profiles p WHERE p.id = ANY (ids) $$;
      ${INSTALLED}
      INSERT INTO public.clubs VALUES ('${CLUB}', '${OWNER}'), ('${OTHER_CLUB}', '${OUTSIDER}');
      INSERT INTO public.ca_listed_profiles(id, username)
        SELECT v.id::uuid, v.name FROM (VALUES ('${OWNER}','owner'),('${SUPER}','super'),('${AGENT}','agent'),
          ('${PLAYER}','player'),('${MATE}','mate'),('${OUTSIDER}','outsider'),('${GONE}','gone')) v(id, name);
      INSERT INTO public.club_members(club_id, user_id, role, agent_id, membership_lifecycle_status) VALUES
        ('${CLUB}','${OWNER}','owner',NULL,'active'), ('${CLUB}','${SUPER}','super_agent',NULL,'active'),
        ('${CLUB}','${AGENT}','agent','${SUPER}','active'), ('${CLUB}','${PLAYER}','player','${AGENT}','active'),
        ('${CLUB}','${MATE}','player',NULL,'active'), ('${CLUB}','${GONE}','player','${AGENT}','departed');
      INSERT INTO public.ca_listed_profiles(id, username)
        SELECT ('40000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'c' || n FROM generate_series(1, 320) n;
      INSERT INTO public.club_members(club_id, user_id, role)
        SELECT '${CLUB}', ('40000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'player' FROM generate_series(1, 320) n;
      INSERT INTO public.tournaments VALUES
        ('${SPIN}','${CLUB}',NULL,'5 Chip Spin','REGISTERING'), ('${DONE}','${CLUB}',NULL,'Over','COMPLETED');
      INSERT INTO public.tables VALUES ('${CASH_TABLE}','${CLUB}',NULL,'1/2 NLH','${CLUSTER}',NULL),
        ('${id(2, 9)}','${CLUB}',NULL,'Spin Table',NULL,'${SPIN}');`);
    sql(MIGRATION);
    sql(LINE);

    const as = (who: string, call: string) =>
      JSON.parse(
        one(`SELECT set_config('request.jwt.claims','{"sub":"${who}"}',false); SELECT ${call}`)
          .split('\n')
          .slice(1)
          .join('\n')
      );
    const group = (who: string, ids: string[], game = SPIN) =>
      as(
        who,
        `public.fn_send_game_invites(ARRAY['${ids.join("','")}']::uuid[],'tournament',p_tournament_id=>'${game}')`
      );
    const statuses = (answer: { results: { status: string }[] }) =>
      answer.results.map((r) => r.status);
    const reset = () => sql('TRUNCATE public.notifications, smarter_private.ca_game_invite_sends');

    // One answer for each player, and an inbox row only for those it says were sent.
    sql(`INSERT INTO public.tournament_players VALUES ('${SPIN}','${MATE}','registered', now());
      UPDATE public.ca_listed_profiles SET online = true WHERE id = '${AGENT}';
      INSERT INTO public.push_subscriptions VALUES ('${SUPER}', true), ('${PLAYER}', false);`);
    const first = group(OWNER, [AGENT, SUPER, PLAYER, MATE, OUTSIDER, GONE, OWNER, AGENT]);
    expect(statuses(first)).toEqual([
      'sent',
      'sent',
      'sent',
      'already_playing',
      'not_a_member',
      'not_a_member',
      'self',
    ]);
    // Online, or on an enrolled device, is reached now. The player is neither.
    expect([first.sent, first.seen_later]).toEqual([3, 1]);
    expect(one('SELECT count(*) FROM public.notifications')).toBe('3');
    expect(statuses(group(OWNER, [AGENT]))).toEqual(['already_sent']);
    expect(one('SELECT count(*) FROM public.notifications')).toBe('3');

    // The single door gives the answers it always gave.
    const single = (to: string, game = SPIN) =>
      as(OWNER, `public.fn_send_game_invite('${to}','tournament',p_tournament_id=>'${game}')`);
    expect(single(crowd(1))).toMatchObject({
      ok: true,
      duplicate: false,
      path: `/tournaments/${SPIN}`,
    });
    expect(single(crowd(1))).toMatchObject({ ok: true, duplicate: true });
    expect(single(MATE)).toMatchObject({ ok: false, reason: 'already_playing' });
    expect(single(OWNER)).toMatchObject({ ok: false, reason: 'self' });
    expect(single(AGENT, DONE), 'a finished game').toMatchObject({
      ok: false,
      reason: 'not_found',
    });

    // Limits: 100 a call, 200 a sender in ten minutes, six a player from everybody.
    reset();
    const many = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => crowd(from + i));
    expect(group(OWNER, many(1, 101))).toMatchObject({ ok: false, reason: 'too_many_players' });
    expect(one('SELECT count(*) FROM public.notifications')).toBe('0');
    expect(group(OWNER, many(1, 100)).sent).toBe(100);
    expect(group(OWNER, many(101, 200)).sent).toBe(100);
    const over = group(OWNER, many(201, 203));
    expect([over.sent, ...statuses(over)]).toEqual([
      0,
      'rate_limited',
      'rate_limited',
      'rate_limited',
    ]);
    reset();
    for (let n = 1; n <= 6; n += 1) expect(statuses(group(crowd(n), [PLAYER]))).toEqual(['sent']);
    expect(statuses(group(crowd(7), [PLAYER]))).toEqual(['recipient_busy']);

    // The list: whole upline nearest first, the downline, and only this club's people.
    reset();
    const list = (who: string, club = CLUB) =>
      as(who, `public.fn_game_invite_contacts('tournament','${club}',p_tournament_id=>'${SPIN}')`)
        .contacts as {
        id: string;
        source: string;
        depth?: number;
        here?: string;
        online: boolean;
        times_invited?: number;
      }[];
    const line = (who: string, source: string) =>
      list(who)
        .filter((c) => c.source === source)
        .sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0))
        .map((c) => c.id);
    expect(line(PLAYER, 'upline')).toEqual([AGENT, SUPER]);
    expect(line(MATE, 'upline'), 'no agent: the owner').toEqual([OWNER]);
    expect(line(PLAYER, 'downline')).toEqual([]);
    expect(line(SUPER, 'downline')).toEqual([AGENT, PLAYER]);
    expect(line(OWNER, 'downline')).toHaveLength(324);
    expect(list(OWNER).some((c) => c.id === OWNER || c.id === GONE)).toBe(false);
    expect(list(PLAYER, OTHER_CLUB), 'a club he is not in').toEqual([]);

    // A crowd of friends never crowds out the line, and search reaches whoever was left out.
    sql(`INSERT INTO public.ca_listed_profiles(id, username)
        SELECT ('50000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'pal' || n FROM generate_series(1, 1200) n;
      INSERT INTO public.clubs(id, owner_id) VALUES ('${id(1, 3)}', NULL);
      INSERT INTO public.friendships
        SELECT '${SUPER}', ('50000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'accepted' FROM generate_series(1, 1200) n;`);
    expect(line(SUPER, 'friend'), 'friends outside the club are not offered').toEqual([]);
    sql(`INSERT INTO public.club_members(club_id, user_id, role)
        SELECT '${CLUB}', ('50000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'player' FROM generate_series(1, 1200) n;`);
    const crowded = as(
      SUPER,
      `public.fn_game_invite_contacts('tournament','${CLUB}',p_tournament_id=>'${SPIN}')`
    );
    expect(crowded.more).toBe(true);
    expect(line(SUPER, 'downline')).toEqual([AGENT, PLAYER]);
    expect(list(SUPER).length).toBeLessThanOrEqual(503);
    expect(line(OWNER, 'downline'), 'an owner sees everybody').toHaveLength(1524);
    const found = as(
      SUPER,
      `public.fn_game_invite_contacts('tournament','${CLUB}',p_tournament_id=>'${SPIN}',p_search=>' PAL1199 ')`
    );
    expect([found.more, found.contacts.map((c: { username: string }) => c.username)]).toEqual([
      false,
      ['pal1199'],
    ]);

    // What became of an invite, in the list and in the record.
    group(AGENT, [PLAYER, SUPER, crowd(9)]);
    sql(`UPDATE public.notifications SET read = true WHERE user_id IN ('${PLAYER}','${SUPER}');
      UPDATE smarter_private.ca_game_invite_sends SET sent_at = now() - interval '5 minutes';`);
    const here = (who: string) => list(AGENT).find((c) => c.id === who)?.here;
    expect([here(PLAYER), here(crowd(9)), here(MATE), here(crowd(10))]).toEqual([
      'seen',
      'sent',
      'playing',
      undefined,
    ]);
    sql(`INSERT INTO public.tournament_players VALUES ('${SPIN}','${PLAYER}','playing', now());
      INSERT INTO public.club_member_daily_stats VALUES ('${id(2, 9)}','${PLAYER}',(now() AT TIME ZONE 'UTC')::date, 14, now()),
        ('${CASH_TABLE}','${PLAYER}',(now() AT TIME ZONE 'UTC')::date, 99, now());`);
    const record = as(AGENT, `public.fn_game_invite_results('${CLUB}')`);
    expect(record).toMatchObject({ sent: 3, seen: 2, joined: 1, hands: 14 });
    expect(record.players[0]).toMatchObject({ user_id: PLAYER, joined: 1, hands: 14 });
    expect(as(AGENT, `public.fn_game_invite_results('${OTHER_CLUB}')`)).toMatchObject({ sent: 0 });

    // A cash invite counts the hands at that game, by table or by must-move cluster.
    as(
      OWNER,
      `public.fn_send_game_invites(ARRAY['${PLAYER}']::uuid[],'cash','${CASH_TABLE}',NULL,'${CLUSTER}')`
    );
    sql(
      `UPDATE smarter_private.ca_game_invite_sends SET sent_at = now() - interval '5 minutes' WHERE sender_id = '${OWNER}'`
    );
    expect(as(OWNER, `public.fn_game_invite_results('${CLUB}')`)).toMatchObject({
      sent: 1,
      joined: 1,
      hands: 99,
    });

    const doors = [
      'public.fn_send_game_invites(uuid[],text,uuid,uuid,uuid,text,text)',
      'public.fn_game_invite_contacts(text,uuid,uuid,uuid,uuid,boolean,text)',
      'public.fn_game_invite_results(uuid,integer)',
      'smarter_private.game_invite_deliver(uuid[],text,uuid,uuid,uuid,text,text)',
    ];
    expect(
      doors.map((d) =>
        one(
          `SELECT has_function_privilege('anon','${d}','EXECUTE')||':'||has_function_privilege('authenticated','${d}','EXECUTE')`
        )
      )
    ).toEqual(['false:true', 'false:true', 'false:true', 'false:false']);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
