import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

/** A player reads each fee they paid, and nobody else's (2026-12-30). */
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [ANN, BOB, CLUB, OTHER, GONE] = [1, 2, 10, 11, 12].map(id);

const schema = `
drop schema public cascade; create schema public; grant usage on schema public to anon, authenticated;
create or replace function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid$$;
grant usage on schema auth to anon, authenticated;
create table clubs(id uuid primary key, name text, asset text default 'chips');
create table club_members(club_id uuid, user_id uuid, status text default 'active');
create table tables(id uuid primary key, name text); create table tournaments(id uuid primary key, name text);
create table rake_records(id uuid primary key, table_id uuid, global_hand_id bigint, pot_size numeric);
create table accounting_cash_rake_sources(id uuid primary key, rake_record_id uuid, player_id uuid, club_id uuid, earned_at timestamptz, rake_credit numeric);
create table accounting_tournament_fee_sources(id uuid primary key, rake_record_id uuid, tournament_id uuid, player_id uuid, club_id uuid, charged_at timestamptz, rake_credit numeric);
create table accounting_tournament_recognized_sources(source_id uuid primary key, disposition text);
create function ca_assert_player_stats_club(u uuid, c uuid, a text) returns void language plpgsql as $$begin
  if not exists (select 1 from club_members where user_id = u and club_id = c) then
    raise exception 'not authorized for stats club' using errcode = '42501'; end if; end$$;
insert into clubs values ('${CLUB}','Deep Stack','chips'), ('${OTHER}','Felt','chips'), ('${GONE}','Gem', 'diamonds');
insert into club_members(club_id, user_id) values ('${CLUB}','${ANN}'), ('${OTHER}','${ANN}'), ('${GONE}','${ANN}'), ('${CLUB}','${BOB}');
insert into tables values ('${id(50)}','NLH 1/2'); insert into tournaments values ('${id(60)}','Nightly'), ('${id(61)}','Cancelled');
insert into rake_records values ('${id(70)}','${id(50)}',4417,60);
-- Five of Ann's hands share one instant, so a page can end inside a tie.
insert into accounting_cash_rake_sources
  select ('00000000-0000-0000-0001-'||lpad(n::text,12,'0'))::uuid, '${id(70)}', '${ANN}', case when n % 2 = 0 then '${CLUB}'::uuid else '${OTHER}'::uuid end,
         timestamptz '2026-12-30 12:00Z' - (greatest(n, 5) * interval '1 minute'), 1.25 from generate_series(1,8) n;
insert into accounting_cash_rake_sources values
  ('${id(90)}','${id(70)}','${ANN}','${GONE}','2026-12-30 13:00Z',9), ('${id(91)}','${id(70)}','${BOB}','${CLUB}','2026-12-30 13:00Z',7);
insert into accounting_tournament_fee_sources values
  ('${id(80)}','${id(70)}','${id(60)}','${ANN}','${CLUB}','2026-12-30 12:30Z',3),
  ('${id(81)}','${id(70)}','${id(61)}','${ANN}','${CLUB}','2026-12-30 12:20Z',2),
  ('${id(82)}','${id(70)}','${id(60)}','${ANN}','${CLUB}','2026-12-30 12:10Z',1);
insert into accounting_tournament_recognized_sources values ('${id(81)}','refunded'), ('${id(82)}','earned');
`;

let s: PromoStory;
beforeAll(() => {
  s = PromoStory.start([]);
  s.play(schema);
  s.migrate('_a_player_can_read_each_fee_they_paid.sql');
});
afterAll(() => s?.stop());

const as = (who: string, args = '') =>
  `set role authenticated; select set_config('request.jwt.claims', '{"sub":"${who}"}', false) is null; select ca_my_fee_receipts(${args});`;
const read = (who: string, args = '') =>
  JSON.parse(s.play(as(who, args)).split('\n').pop() as string) as {
    receipts: Record<string, unknown>[];
    more: boolean;
  };

describe('fee receipts', () => {
  it("shows the caller's own fees only, newest first, with the state of each tournament fee", () => {
    const { receipts, more } = read(ANN);
    expect(more).toBe(false);
    expect(receipts).toHaveLength(11);
    expect(receipts.slice(0, 3).map((r) => [r.game_name, r.status, r.amount])).toEqual([
      ['Nightly', 'held', 3],
      ['Cancelled', 'refunded', 2],
      ['Nightly', 'collected', 1],
    ]);
    expect(receipts[3]).toMatchObject({ kind: 'cash', game_name: 'NLH 1/2', hand_number: '4417' });
    expect(read(BOB).receipts.map((r) => r.amount)).toEqual([7]);
    expect(read(id(3)).receipts).toEqual([]);
  });

  it('pages through every fee once, even inside one instant', () => {
    const seen: unknown[] = [];
    let args = 'p_limit => 2';
    for (let page = 0; page < 20; page += 1) {
      const got = read(ANN, args);
      seen.push(...got.receipts.map((r) => r.id));
      if (!got.more) break;
      const last = got.receipts.at(-1)!;
      args = `p_limit => 2, p_before => '${last.at}', p_before_id => '${last.id}'`;
    }
    expect(seen).toEqual(read(ANN).receipts.map((r) => r.id));
    expect(new Set(seen).size).toBe(11);
  });

  it('keeps chips and Diamonds apart and one club to itself', () => {
    expect(read(ANN, "'diamonds'").receipts.map((r) => r.amount)).toEqual([9]);
    expect(new Set(read(ANN, `'chips', '${OTHER}'`).receipts.map((r) => r.club_name))).toEqual(
      new Set(['Felt'])
    );
  });

  it('refuses a club the caller is not in, a visitor, and half a page mark', () => {
    expect(s.refusal(as(BOB, `'chips', '${OTHER}'`))).toContain('not authorized');
    expect(s.refusal('set role anon; select ca_my_fee_receipts();')).toContain('permission denied');
    expect(s.refusal('set role authenticated; select ca_my_fee_receipts();')).toContain('sign in');
    expect(s.refusal(as(ANN, 'p_before => now()'))).toContain('both its time and its id');
  });
});
