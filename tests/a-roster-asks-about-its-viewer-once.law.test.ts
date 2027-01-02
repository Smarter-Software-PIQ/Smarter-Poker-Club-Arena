/**
 * LAW: A ROSTER ASKS ABOUT ITS VIEWER ONCE (2027-01-02).
 *
 * The Cashier and the tournament leaderboard asked one question again for every row: may this viewer see the Horse
 * mark, is this member active (twice), may this player be listed (once per entry of every event). Production's own
 * readers, old beside new, on 300 members and 40 events, counting the askings and comparing every row.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';
import { PromoStory } from './helpers/promoStory';

const FIXED = '20270102075828';
const READERS = [
  'public.fn_club_cashier_members',
  'public.fn_club_cashier_members_v2',
  'public.fn_club_cashier_members_page_v3',
  'public.fn_club_tournament_stats',
];
const BEFORE = readFileSync(
  join(__dirname, 'fixtures/roster-asks-once/production-2027-01-02.sql'),
  'utf8'
);
const CLUB = `'c0000000-0000-4000-8000-000000000000'::uuid`;
const MEMBERS = 300;

const WORLD = `
  create schema if not exists smarter_private; create schema auth;
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
  do $$ begin create role service_role; exception when duplicate_object then null; end $$;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid', true), '')::uuid$$;
  create function u(n int) returns uuid language sql immutable as $$select ('a0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid$$;
  create table profiles(id uuid primary key, alias text, username text, display_name text, first_name text, last_name text, full_name text,
    player_number text, arena_avatar_url text, is_horse boolean, status text, listed boolean default true);
  create table club_members(club_id uuid, user_id uuid, agent_id uuid, role text, status text, chip_balance numeric, primary key (club_id, user_id));
  create table agents(club_id uuid, user_id uuid, status text);
  create table tournaments(id uuid primary key, club_id uuid, buy_in_amount numeric, buy_in_fee numeric, is_private boolean, ended_at timestamptz);
  create table tournament_players(tournament_id uuid, user_id uuid, username text, status text, position int, prize numeric);
  -- Three answers about a person, kept simple here: what is under test is how often they are asked.
  create function fn_ca_listed_player(p uuid) returns boolean language plpgsql stable as $$begin return coalesce((select listed from public.profiles where id = p), false); end$$;
  create function fn_can_see_horse_flag(p uuid) returns boolean language plpgsql stable as $$begin return auth.uid() = public.u(0); end$$;
  create function fn_ca_reserved_certification_identity(p uuid) returns boolean language plpgsql stable as $$begin return false; end$$;
  create function fn_club_cashier_scope(c uuid, p uuid) returns text language sql stable as
    $$select case when p = public.u(0) then 'all' when exists (select 1 from public.agents a where a.club_id = c and a.user_id = p) then 'tree' else 'none' end$$;
  create function fn_club_tournament_leaderboard_folded(c uuid) returns table(folded_before timestamptz, user_id uuid, tournaments_played int, wins int,
    final_tables int, itm_finishes int, total_prizes numeric, total_buy_ins numeric, biggest_win numeric, username text) language sql stable as
    $$select null::timestamptz, null::uuid, 0, 0, 0, 0, 0::numeric, 0::numeric, 0::numeric, null::text where false$$;
  ${newestFunction('public.fn_arena_name')}
  ${newestFunction('public.fn_cashier_member_is_active')}
  ${newestFunction('public.fn_club_active_cashier_edges')}
  insert into profiles(id, alias, username, player_number, is_horse, status, listed)
    select u(n), case when n % 3 = 0 then 'Alias ' || (n * 37) % 301 end, 'user' || n, n::text, n % 4 = 0, case when n = 50 then 'deleted' end, n <> 51
      from generate_series(0, ${MEMBERS - 1}) n;
  insert into club_members select ${CLUB}, u(n), case when n > 10 then u(1 + n % 10) end,
      case when n = 0 then 'owner' when n <= 10 then 'agent' else 'player' end, case when n = 52 then 'removed' else 'active' end, n * 1.25
      from generate_series(0, ${MEMBERS - 1}) n;
  insert into agents select ${CLUB}, u(n), 'active' from generate_series(1, 10) n;
  insert into tournaments select u(1000 + t), ${CLUB}, 5, 0.5, false, now() - t * interval '1 hour' from generate_series(1, 40) t;
  insert into tournament_players select u(1000 + t), u((t * 7 + p) % ${MEMBERS}), 'user', case when p = 1 then 'winner' else 'eliminated' end, p, case when p < 10 then 50 - p else 0 end
      from generate_series(1, 40) t, generate_series(1, 60) p;
  analyze;`;

let was: PromoStory;
let now: PromoStory;
beforeAll(() => {
  was = PromoStory.empty();
  was.play(
    WORLD +
      BEFORE +
      READERS.slice(1, 3)
        .map((name) => newestFunction(name, FIXED))
        .join('\n')
  );
  now = PromoStory.empty();
  now.play(WORLD + READERS.map((name) => newestFunction(name)).join('\n'));
}, 180_000);
afterAll(() => {
  was?.stop();
  now?.stop();
});

const ROSTER = `fn_club_cashier_members(${CLUB})`;
const PAGE = `fn_club_cashier_members_page_v3(${CLUB}, null, null, 500)`;
const LEADERS = `fn_club_tournament_stats(${CLUB}, 50, 0)`;
const read = (s: PromoStory, who: number, call: string) => {
  const out =
    s.play(`begin; set local track_functions = 'all'; select set_config('test.uid', u(${who})::text, true) \\g /dev/null
    create temp table got as select row_number() over () as n, x.* from ${call} x;
    select 'rows=' || coalesce(jsonb_agg(to_jsonb(got) order by n), '[]')::text from got;
    select 'calls=' || coalesce(jsonb_object_agg(funcname, calls), '{}')::text from pg_stat_xact_user_functions; rollback;`);
  const line = (key: string) => JSON.parse(new RegExp(`^${key}=(.*)$`, 'm').exec(out)![1]);
  return {
    rows: line('rows') as Record<string, unknown>[],
    calls: line('calls') as Record<string, number>,
  };
};

describe('a roster asks about its viewer once', () => {
  it('the Cashier page asked once a member whether the viewer may see the Horse mark', () => {
    expect(read(was, 0, PAGE).calls.fn_can_see_horse_flag).toBeGreaterThan(MEMBERS);
    // Once in the list and once in the page over it, whatever the club's size.
    expect(read(now, 0, PAGE).calls.fn_can_see_horse_flag).toBe(2);
  });

  it('whether a member is active is asked once a member, and his name is worked out once', () => {
    const before = read(was, 0, ROSTER).calls;
    const after = read(now, 0, ROSTER).calls;
    expect(before.fn_cashier_member_is_active).toBeGreaterThan(MEMBERS * 1.9);
    expect(after.fn_cashier_member_is_active).toBe(MEMBERS);
    expect(before.fn_arena_name).toBeGreaterThan(MEMBERS * 1.9);
    expect(after.fn_arena_name).toBeLessThanOrEqual(MEMBERS);
  });

  it('the leaderboard asks once a player whether he may be listed, never once an entry', () => {
    expect(read(was, 0, LEADERS).calls.fn_ca_listed_player).toBe(40 * 60);
    expect(read(now, 0, LEADERS).calls.fn_ca_listed_player).toBeLessThanOrEqual(MEMBERS);
  });

  it.each([
    ['the owner', 0, 297],
    ['an agent, without the one who was removed', 3, 29],
    ['a player', 200, 0],
  ])('%s reads the same rows in the same order', (_, who, members) => {
    for (const call of [ROSTER, PAGE, LEADERS]) {
      expect(read(now, who, call).rows).toEqual(read(was, who, call).rows);
    }
    expect(read(now, who, ROSTER).rows).toHaveLength(members);
    expect(read(now, who, LEADERS).rows).toHaveLength(50);
  });

  it('the player report asks once too', () => {
    const body = newestFunction('public.ca_club_player_page_core_20261006_pacific_basis_core');
    expect(body).toContain('(SELECT public.fn_can_see_horse_flag(p_club_id))');
    expect(body.match(/fn_can_see_horse_flag/g)).toHaveLength(1);
  });
});
