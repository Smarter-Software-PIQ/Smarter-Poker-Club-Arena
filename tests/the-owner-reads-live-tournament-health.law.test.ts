/**
 * THE OWNER READS LIVE TOURNAMENT HEALTH (owner order, 2026-12-30).
 *
 * On December 30 the Nightly 35K was rebuilt in a loop for 40 minutes and the
 * owner heard about it from a player. fn_ca_tournament_live_health is the one
 * read behind his live health screen. This law runs the migration on a
 * scratch PostgreSQL and holds four things:
 *
 *   1. only a signed-in owner, co-owner or admin of the event's club, the
 *      owner of its union, or a platform admin gets a row;
 *   2. an event with fewer than half its tables dealing, with no table
 *      dealing, or with busted players waiting three minutes is frozen, and
 *      the numbers measured in the incident give that verdict;
 *   3. a break, a start and a long hand at the last tables are not frozen;
 *   4. it is a read: no write statement, STABLE, one call returns every event.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [OWNER, ADMIN, PLAYER, STAFF, UNION_OWNER] = [1, 2, 3, 4, 5].map(id);
const [CLUB, OTHER_CLUB, UNION] = [10, 11, 12].map(id);
const T = { nightly: id(100), slow: id(101), quiet: id(102), fine: id(103), onBreak: id(104) };
const T2 = { starting: id(105), busts: id(106), longHand: id(107), stoppedFinal: id(108) };
const T3 = { otherClub: id(109), finished: id(110) };

const schema = `
drop schema public cascade; create schema public; grant usage on schema public to anon, authenticated;
create or replace function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid$$;
grant usage on schema auth to anon, authenticated;
create table clubs(id uuid primary key, name text);
create table unions(id uuid primary key, owner_id uuid);
create table club_members(club_id uuid, user_id uuid, role text);
create table platform_staff(user_id uuid);
create table tournaments(id uuid primary key, name text, club_id uuid, union_id uuid, status text,
  started_at timestamptz, start_time timestamptz, current_level integer, level_started_at timestamptz,
  on_break boolean, break_ends_at timestamptz, addon_from_start boolean,
  addon_period_started_at timestamptz, addon_period_ends_at timestamptz);
create table tables(id uuid primary key, tournament_id uuid, status text, is_deleted boolean);
create table hand_history(id bigserial primary key, tournament_id uuid, table_id uuid, created_at timestamptz);
create table tournament_players(tournament_id uuid, user_id uuid, status text, eliminated_at timestamptz);
create table absent_stub(tournament_id uuid, absent_players bigint, oldest_absence_minutes numeric);
create table maintenance_stub(live_minutes numeric);
insert into maintenance_stub values (2.0);
create function fn_is_platform_admin() returns boolean language sql stable security definer as
  $$select exists (select 1 from platform_staff where user_id = auth.uid())$$;
create function is_club_admin(p_club_id uuid) returns boolean language sql stable security definer as
  $$select exists (select 1 from club_members m where m.club_id = p_club_id and m.user_id = auth.uid()
                   and m.role in ('owner','co_owner','admin'))$$;
create function fn_ca_engine_live_minutes(p_from timestamptz, p_to timestamptz) returns numeric
  language sql stable as $$select live_minutes from maintenance_stub$$;
create function fn_ca_absent_tournament_players(p_min_absent_minutes integer default 10)
  returns table(tournament_id uuid, tournament_name text, absent_players bigint,
                oldest_absence_minutes numeric, prize_held numeric, detail text)
  language sql stable security definer as
  $$select a.tournament_id, ''::text, a.absent_players, a.oldest_absence_minutes, 0::numeric, ''::text
      from absent_stub a$$;
insert into clubs values ('${CLUB}','Midway Union'), ('${OTHER_CLUB}','Felt Society');
insert into unions values ('${UNION}','${UNION_OWNER}');
insert into club_members values ('${CLUB}','${OWNER}','owner'), ('${CLUB}','${ADMIN}','admin'),
  ('${CLUB}','${PLAYER}','member'), ('${OTHER_CLUB}','${PLAYER}','member');
insert into platform_staff values ('${STAFF}');

-- One event per verdict. make_event(id, name, club, tables, tables that dealt
-- in the last 60 s, seconds since the newest hand at the other tables).
create function make_event(p_id uuid, p_name text, p_club uuid, p_tables int, p_dealing int, p_quiet int)
returns void language plpgsql as $$
declare i int; v_table uuid;
begin
  insert into tournaments(id, name, club_id, union_id, status, started_at, start_time, current_level, level_started_at)
  values (p_id, p_name, p_club, case when p_club = '${CLUB}' then '${UNION}'::uuid end, 'RUNNING',
          now() - interval '2 hours', now() - interval '2 hours', 12, now() - interval '6 minutes');
  for i in 1..p_tables loop
    v_table := gen_random_uuid();
    insert into tables values (v_table, p_id, 'running', false);
    insert into hand_history(tournament_id, table_id, created_at)
    values (p_id, v_table, now() - make_interval(secs => case when i <= p_dealing then 20 else p_quiet end));
  end loop;
  insert into tables values (gen_random_uuid(), p_id, 'closed', false);
  insert into tournament_players select p_id, gen_random_uuid(), 'playing', null from generate_series(1, p_tables * 8);
  insert into tournament_players values (p_id, gen_random_uuid(), 'eliminated', now() - interval '4 minutes');
end$$;
-- The incident's own numbers: 25 of 91 tables dealing at 20:50, 42 of 83 at 21:10.
select make_event('${T.nightly}', 'Nightly 35K', '${CLUB}', 91, 25, 400);
select make_event('${T.slow}', 'Seventy Percent', '${CLUB}', 10, 7, 200);
select make_event('${T.quiet}', 'Nothing Dealt', '${CLUB}', 6, 0, 240);
select make_event('${T.fine}', 'Dealing', '${CLUB}', 10, 9, 150);
select make_event('${T.onBreak}', 'On Break', '${CLUB}', 6, 0, 240);
update tournaments set on_break = true, break_ends_at = now() + interval '3 minutes' where id = '${T.onBreak}';
select make_event('${T2.busts}', 'Busts Waiting', '${CLUB}', 10, 10, 20);
insert into absent_stub values ('${T2.busts}', 49, 12.5);
select make_event('${T2.longHand}', 'Long Hand', '${CLUB}', 2, 0, 150);
select make_event('${T2.stoppedFinal}', 'Stopped Final Table', '${CLUB}', 1, 0, 200);
select make_event('${T3.otherClub}', 'Elsewhere', '${OTHER_CLUB}', 6, 0, 500);
select make_event('${T3.finished}', 'Finished', '${CLUB}', 6, 0, 500);
update tournaments set status = 'COMPLETED' where id = '${T3.finished}';
insert into tournaments(id, name, club_id, union_id, status, started_at, start_time, current_level)
values ('${T2.starting}', 'Just Seated', '${CLUB}', '${UNION}', 'RUNNING', now() - interval '40 seconds', now() + interval '20 seconds', 0);
insert into tables values (gen_random_uuid(), '${T2.starting}', 'running', false);
`;

type Row = Record<string, unknown> & {
  tournament_id: string;
  health: string;
  health_reason: string;
};

let s: PromoStory;
beforeAll(() => {
  s = PromoStory.start([]);
  s.play(schema);
  s.migrate('_the_owner_reads_live_tournament_health.sql');
});
afterAll(() => s?.stop());

const as = (who: string, args = '') =>
  `set role authenticated; select set_config('request.jwt.claims', '{"sub":"${who}"}', false) is null;
   select coalesce(jsonb_agg(to_jsonb(h)), '[]'::jsonb) from fn_ca_tournament_live_health(${args}) h;`;
const read = (who: string, args = ''): Row[] =>
  JSON.parse(s.play(as(who, args)).split('\n').pop() as string) as Row[];
const one = (rows: Row[], tournamentId: string) =>
  rows.find((r) => r.tournament_id === tournamentId) as Row;

describe('the owner reads live tournament health', () => {
  it('only the people who run the club, the union owner or platform staff get a row', () => {
    const mine = Object.values({ ...T, ...T2 }).sort();
    expect(
      read(OWNER)
        .map((r) => r.tournament_id)
        .sort()
    ).toEqual(mine);
    expect(
      read(ADMIN)
        .map((r) => r.tournament_id)
        .sort()
    ).toEqual(mine);
    expect(
      read(UNION_OWNER)
        .map((r) => r.tournament_id)
        .sort()
    ).toEqual(mine);
    expect(
      read(STAFF)
        .map((r) => r.tournament_id)
        .sort()
    ).toEqual([...mine, T3.otherClub].sort());
    // A member of both clubs who runs neither.
    expect(read(PLAYER)).toEqual([]);
    expect(read(id(999))).toEqual([]);
    expect(
      s
        .play('set role authenticated; select count(*) from fn_ca_tournament_live_health();')
        .split('\n')
        .pop()
    ).toBe('0');
    expect(s.refusal('set role anon; select * from fn_ca_tournament_live_health();')).toContain(
      'permission denied'
    );
  });

  it('gives the December 30 numbers the verdict frozen, and lists a frozen event first', () => {
    const rows = read(OWNER);
    const nightly = one(rows, T.nightly);
    expect(nightly).toMatchObject({
      tournament_name: 'Nightly 35K',
      club_name: 'Midway Union',
      tables_total: 91,
      tables_dealing: 25,
      players_left: 91 * 8,
      current_level: 12,
      unranked_busted: 0,
      health: 'frozen',
      health_reason: 'Only 25 Of 91 Tables Dealt A Hand In The Last 90 Seconds',
    });
    expect(rows[0].health).toBe('frozen');
    expect(rows.map((r) => r.health).lastIndexOf('frozen')).toBeLessThan(
      rows.map((r) => r.health).indexOf('healthy')
    );
    expect(one(rows, T.quiet)).toMatchObject({ tables_dealing: 0, health: 'frozen' });
    expect(one(rows, T.quiet).health_reason).toMatch(
      /^No Table Has Dealt A Hand For 4\.\d Minutes$/
    );
  });

  it('busted players who wait three minutes to be ranked make an event frozen', () => {
    const busts = one(read(OWNER), T2.busts);
    expect(busts).toMatchObject({
      tables_total: 10,
      tables_dealing: 10,
      unranked_busted: 49,
      players_left: 80 - 49,
      health: 'frozen',
      health_reason: '49 Busted Players Have Waited 12.5 Minutes To Be Ranked',
    });
    s.play(`update absent_stub set absent_players = 1, oldest_absence_minutes = 1.4;`);
    expect(one(read(OWNER), T2.busts)).toMatchObject({
      health: 'slow',
      health_reason: '1 Busted Player Has Waited 1.4 Minutes To Be Ranked',
    });
  });

  it('slow, healthy, a break, a start and a long hand are not frozen', () => {
    const rows = read(OWNER);
    expect(one(rows, T.slow)).toMatchObject({
      health: 'slow',
      health_reason: 'Only 7 Of 10 Tables Dealt A Hand In The Last 90 Seconds',
    });
    expect(one(rows, T.fine)).toMatchObject({
      health: 'healthy',
      health_reason: 'Dealing Normally',
    });
    expect(one(rows, T.onBreak)).toMatchObject({ health: 'break', health_reason: 'On Break' });
    expect(one(rows, T2.starting)).toMatchObject({ health: 'starting', tables_dealing: 0 });
    // Two tables, one 150 second hand: under the doubled limit for a short field.
    expect(one(rows, T2.longHand)).toMatchObject({ health: 'healthy' });
    expect(one(rows, T2.stoppedFinal)).toMatchObject({ health: 'frozen' });
    // The closed table of each event is not counted.
    expect(one(rows, T.fine).tables_total).toBe(10);
  });

  it('a declared maintenance break is a break for every event', () => {
    s.play('update maintenance_stub set live_minutes = 0.0;');
    const rows = read(OWNER);
    expect(new Set(rows.map((r) => r.health))).toEqual(new Set(['break']));
    expect(one(rows, T.nightly).health_reason).toBe('Maintenance Break');
    s.play('update maintenance_stub set live_minutes = 2.0;');
    expect(one(read(OWNER), T.nightly).health).toBe('frozen');
  });

  it('the window is bounded and widening it changes what counts as dealing', () => {
    // 200 seconds reaches the 150 second hands of the event that reads healthy at 90.
    expect(one(read(OWNER, '200'), T.fine)).toMatchObject({
      tables_dealing: 10,
      window_seconds: 200,
    });
    expect(one(read(OWNER, '1'), T.fine).window_seconds).toBe(30);
    expect(one(read(OWNER, '99999'), T.fine).window_seconds).toBe(600);
  });

  it('is a read and nothing else', () => {
    const file = readdirSync('supabase/migrations').find((f) =>
      f.endsWith('_the_owner_reads_live_tournament_health.sql')
    ) as string;
    const sql = readFileSync(join('supabase/migrations', file), 'utf8');
    const body = sql.slice(sql.indexOf('AS $fn$'), sql.indexOf('$fn$;'));
    expect(body).not.toMatch(/\b(insert|update|delete|truncate|perform|notify|lock)\b/i);
    expect(sql).toMatch(
      /LANGUAGE sql\s+STABLE SECURITY DEFINER\s+SET search_path TO 'public', 'pg_temp'/
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_tournament_live_health(integer) FROM PUBLIC, anon;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_live_health(integer) TO authenticated, service_role;'
    );
    expect(body).toContain('auth.uid()');
    expect(body).toContain('public.is_club_admin(t.club_id)');
    expect(body).toContain('public.fn_ca_absent_tournament_players(1)');
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
  });
});
