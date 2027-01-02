/**
 * LAW: ONE MEMBERSHIP IS READ BY ITS OWN KEY (2027-01-02).
 *
 * fn_cashier_member_is_active asks about one player in one club, and read the whole club's index to answer: the index
 * that holds members by agent carries its exact condition. Production's old body beside the newest, on 3,000 members.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';
import { PromoStory } from './helpers/promoStory';

const NAME = 'public.fn_cashier_member_is_active';
const CLUB = `'c0000000-0000-4000-8000-000000000000'::uuid`;
const WORLD = `
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
  do $$ begin create role service_role; exception when duplicate_object then null; end $$;
  create function u(n int) returns uuid language sql immutable as $$select md5(n::text)::uuid$$;
  create table profiles(id uuid primary key, status text);
  create table agents(club_id uuid, user_id uuid, status text, unique (club_id, user_id));
  create table club_members(club_id uuid, user_id uuid, agent_id uuid, role text, status text, chip_balance numeric, primary key (club_id, user_id));
  create index club_members_cashier_tree_idx on club_members(club_id, agent_id, user_id) include (role, status, chip_balance)
    where coalesce(status, 'active') = any (array['active', 'approved']);
  insert into profiles select u(n), case when n % 50 = 7 then 'deleted' end from generate_series(1, 3000) n;
  insert into club_members select ${CLUB}, u(n), case when n > 40 then u(1 + n % 40) end,
      case when n % 10 = 1 then 'agent' when n % 10 = 2 then 'sub_agent' when n = 3 then null else 'player' end,
      case n % 6 when 0 then 'removed' when 1 then 'approved' when 2 then null else 'active' end, n from generate_series(1, 3000) n;
  insert into agents select ${CLUB}, u(n), case when n % 3 = 0 then 'suspended' else 'active' end from generate_series(1, 3000) n where n % 10 = 1;
  vacuum analyze;`;

let was: PromoStory;
let now: PromoStory;
beforeAll(() => {
  was = PromoStory.empty();
  was.play(WORLD);
  was.play(newestFunction(NAME, '20270102'));
  now = PromoStory.empty();
  now.play(WORLD);
  now.play(newestFunction(NAME));
}, 180_000);
afterAll(() => {
  was?.stop();
  now?.stop();
});

/** Blocks an asking about one member touches, once the session has read the catalog. */
const blocks = (s: PromoStory) => {
  const asks = (n: number) => `${NAME}(${CLUB}, u(${n}))`;
  const plan = s.play(
    `select ${asks(5)} \\g /dev/null
     explain (analyze, buffers, costs off, timing off) select count(*) from generate_series(1, 200) n where ${NAME}(${CLUB}, u(n * 13));`
  );
  return Number(/Buffers: shared hit=(\d+)/.exec(plan)![1]) / 200;
};

describe('one membership is read by its own key', () => {
  it('read the whole club to answer about one member, and no longer does', () => {
    // Production runs PostgreSQL 17. From 18 on an index can skip to one player, so the old body is cheap there too.
    if (Number(was.play('show server_version_num')) < 180000) {
      expect(blocks(was)).toBeGreaterThan(20);
    }
    expect(blocks(now)).toBeLessThan(12);
  });

  it('gives the same answer about every member, and about somebody who is none', () => {
    const answers = `select md5(string_agg(user_id::text || ${NAME}(club_id, user_id), ',' order by user_id)) || ' '
        || count(*) filter (where ${NAME}(club_id, user_id)) || ' ' || ${NAME}(${CLUB}, u(9999)) from club_members;`;
    expect(now.play(answers)).toBe(was.play(answers));
    expect(now.play(answers)).toMatch(/ 2\d{3} f/);
  });
});
