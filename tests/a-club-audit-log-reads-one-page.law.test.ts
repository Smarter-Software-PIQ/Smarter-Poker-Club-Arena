/**
 * LAW: A CLUB'S AUDIT LOG READS ONE PAGE (2027-01-02).
 *
 * The newest 50 rows of one club cost production 42,128 blocks: every row the club ever wrote was read, sorted, and
 * asked about one by one. Production's own rules, old beside new, on 4,000 rows of one club.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';
import { PromoStory } from './helpers/promoStory';

const id = (n: number) => `a0000000-0000-4000-8000-00000000000${n}`;
const [CLUB, OTHER, OWNER, STAFF, PLAYER, GONE, STRANGER] = [1, 2, 3, 4, 5, 6, 7].map(id);

const WORLD = `
  create schema if not exists smarter_private; create schema auth;
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
  do $$ begin create role service_role; exception when duplicate_object then null; end $$;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid', true), '')::uuid$$;
  grant usage on schema auth to authenticated;
  create table profiles(id uuid primary key, status text);
  create table clubs(id uuid primary key, owner_id uuid, asset text default 'chips');
  create table agents(club_id uuid, user_id uuid, status text);
  create table club_members(club_id uuid, user_id uuid, role text, status text, primary key (club_id, user_id));
  create table audit_trail(id uuid primary key default gen_random_uuid(), club_id uuid, action text, created_at timestamptz not null);
  create index idx_audit_trail_club_action on audit_trail(club_id, action, created_at desc);
  ${newestFunction('public.fn_cashier_member_is_active')}
  ${newestFunction('public.is_club_admin')}
  alter table audit_trail enable row level security; alter table club_members enable row level security;
  grant select on audit_trail, club_members, clubs to authenticated;
  create policy "Members can read own club memberships" on club_members for select to authenticated using (user_id = (select auth.uid()));
  create policy "club admins read own club rows" on audit_trail for select to authenticated using (club_id is not null and is_club_admin(club_id));
  create policy "club owners read own club rows" on audit_trail for select to authenticated
    using (club_id in (select c.id from clubs c where c.owner_id = (select auth.uid())));
  insert into clubs(id, owner_id) values ('${CLUB}', '${OWNER}'), ('${OTHER}', '${STRANGER}');
  insert into club_members values ('${CLUB}', '${OWNER}', 'owner', 'active'), ('${CLUB}', '${STAFF}', 'admin', 'active'),
    ('${CLUB}', '${PLAYER}', 'player', 'active'), ('${CLUB}', '${GONE}', 'admin', 'removed'), ('${OTHER}', '${STAFF}', 'player', 'active');
  insert into audit_trail(club_id, action, created_at)
    select case when n % 5 = 0 then null when n % 5 = 1 then '${OTHER}'::uuid else '${CLUB}'::uuid end, 'act' || n % 7, now() - n * interval '1 minute'
      from generate_series(1, 6666) n;
  analyze;`;

let was: PromoStory;
let now: PromoStory;
beforeAll(() => {
  was = PromoStory.empty();
  was.play(WORLD);
  now = PromoStory.empty();
  now.play(WORLD);
  now.migrate('_a_club_audit_log_reads_one_page.sql');
}, 180_000);
afterAll(() => {
  was?.stop();
  now?.stop();
});

const as = (s: PromoStory, who: string, sql: string) =>
  s.play(
    `begin; set local track_functions = 'all'; select set_config('test.uid', '${who}', true) \\g /dev/null
     set local role authenticated; ${sql} rollback;`
  );
const PAGE = `select id, action from audit_trail where club_id = '${CLUB}' order by created_at desc limit 50`;
/** How often the page asked whether the viewer runs the club. */
const asked = (s: PromoStory, who: string) =>
  Number(
    /asked=(\d+)/.exec(
      as(
        s,
        who,
        `create temp table page as ${PAGE}; reset role;
         select 'asked=' || coalesce(sum(calls), 0) from pg_stat_xact_user_functions where funcname = 'is_club_admin';`
      )
    )?.[1]
  );
const readable = (s: PromoStory, who: string) =>
  /seen=(.*)/.exec(
    as(
      s,
      who,
      `select 'seen=' || count(*) filter (where club_id = '${CLUB}') || ' ' || count(*) filter (where club_id = '${OTHER}')
                || ' ' || count(*) filter (where club_id is null) from audit_trail;`
    )
  )?.[1];

describe("a club's audit log", () => {
  it('asked about every row the club ever wrote, and now asks once per club the viewer helps run', () => {
    expect(asked(was, STAFF)).toBeGreaterThan(3_900);
    expect(asked(now, STAFF)).toBe(1);
    expect(asked(now, PLAYER)).toBe(0);
  });

  it('reads the newest 50 from the index, with nothing sorted', () => {
    const plan = (s: PromoStory) => as(s, STAFF, `explain (costs off) ${PAGE};`);
    expect(plan(was)).toMatch(/Sort/);
    expect(plan(now)).toMatch(/Index Scan using idx_audit_trail_club_recent/);
    expect(plan(now)).not.toMatch(/Sort/);
  });

  it.each([
    ['the owner', OWNER, /^[1-9]\d{3} 0 0$/],
    ['an admin', STAFF, /^[1-9]\d{3} 0 0$/],
    ['a player', PLAYER, /^0 0 0$/],
    ['an admin who was removed', GONE, /^0 0 0$/],
    ['the owner of another club', STRANGER, /^0 [1-9]\d{3} 0$/],
    ['nobody signed in', '', /^0 0 0$/],
  ])('%s reads exactly what he read before', (_, who, seen) => {
    expect(readable(was, who)).toMatch(seen);
    expect(readable(now, who)).toBe(readable(was, who));
  });
});
