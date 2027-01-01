import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

/**
 * AN ANONYMOUS TABLE STAYS ANONYMOUS IN MY STATS (2026-12-31, from #12607).
 * A total over the hands with one opponent names that opponent. Runs the exact
 * production bodies first, then the migration.
 */
const live = readFileSync(
  join(__dirname, '../fixtures/anonymous-nemesis/live-20261231.sql'),
  'utf8'
);
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [ME, OPEN_FOE, HIDDEN_FOE, CLUB, OPEN, HIDDEN] = [1, 2, 3, 4, 5, 6].map(id);

/** Thirty hands with one opponent at one table, one chip lost in each. */
const hands = (table: string, foe: string, from: number) => `
insert into ca_hand_facts(hand_id, user_id, club_id, table_id, played_at, opponent_ids)
  select ('10000000-0000-0000-0000-' || lpad((${from} + g)::text, 12, '0'))::uuid, '${ME}', '${CLUB}', '${table}', now(), array['${foe}']::uuid[]
    from generate_series(1, 30) g;
insert into ca_hand_transfers(hand_id, table_id, club_id, winner_id, loser_id, amount, played_at)
  select hand_id, table_id, club_id, '${foe}', '${ME}', 1, now() from ca_hand_facts where table_id = '${table}';`;

const schema = `
drop schema public cascade; create schema public;
do $r$ begin
  if to_regrole('anon') is null then create role anon; end if;
  if to_regrole('authenticated') is null then create role authenticated; end if;
  if to_regrole('service_role') is null then create role service_role; end if;
end $r$;
create table clubs(id uuid primary key, asset text, lifecycle_status text);
create table club_members(user_id uuid, club_id uuid, status text);
create table profiles(id uuid primary key, username text, avatar_url text);
create table tables(id uuid primary key, is_anonymous boolean);
create table ca_hand_facts(hand_id uuid, user_id uuid, club_id uuid, table_id uuid, tournament_id uuid, played_at timestamptz, opponent_ids uuid[]);
create table ca_hand_transfers(hand_id uuid, table_id uuid, club_id uuid, winner_id uuid, loser_id uuid, amount numeric, played_at timestamptz);
create table cash_participant_funding_receipts(id bigint, table_id uuid, account_entity_id uuid, seat_joined_at timestamptz, funding_club_id uuid, recorded_at timestamptz, operation_kind text);
create table cash_seat_move_receipts(move_id bigint, to_table_id uuid, player_id uuid, created_at timestamptz, club_id uuid);
create table tournament_players(tournament_id uuid, user_id uuid, club_id uuid);
create table rake_attributions(hand_id uuid, player_id uuid, club_id uuid);
create function ca_assert_self(uuid) returns void language sql as '';
create function ca_assert_player_stats_club(uuid, uuid, text) returns void language sql as '';
create function fn_ca_listed_player(uuid) returns boolean language sql as 'select true';
insert into clubs values ('${CLUB}', 'chips', 'active');
insert into club_members values ('${ME}', '${CLUB}', 'active');
insert into profiles values ('${OPEN_FOE}', 'open_foe', null), ('${HIDDEN_FOE}', 'hidden_foe', null);
insert into tables values ('${OPEN}', false), ('${HIDDEN}', true);
${hands(OPEN, OPEN_FOE, 0)}
${hands(HIDDEN, HIDDEN_FOE, 100)}
`;
const names = (json: string) =>
  (JSON.parse(json).worst as Array<{ username: string }>).map((row) => row.username).sort();
const all = `select ca_player_nemesis('${ME}');`;
const byClub = `select ca_player_nemesis_by_club('${ME}', null, 25, 10, 'chips', '${CLUB}');`;

let s: PromoStory;
beforeAll(() => {
  s = PromoStory.empty();
  s.play(schema + live);
});
afterAll(() => s?.stop());

describe('an anonymous table stays anonymous in My Stats', () => {
  it('before: both lists named the anonymous opponent', () => {
    expect(names(s.play(all))).toEqual(['hidden_foe', 'open_foe']);
    expect(names(s.play(byClub))).toEqual(['hidden_foe', 'open_foe']);
  });

  it('leaves the anonymous hands out and keeps every other figure', () => {
    const before = JSON.parse(s.play(all)).worst.find(
      (row: { username: string }) => row.username === 'open_foe'
    );
    s.migrate('_anonymous_tables_stay_out_of_the_nemesis_totals.sql');
    for (const read of [all, byClub]) expect(names(s.play(read))).toEqual(['open_foe']);
    expect(JSON.parse(s.play(all)).worst).toEqual([before]);
    expect(before).toMatchObject({ net_chips: -30, hands_together: 30 });
  });

  it('leaves them out of a dated window too', () => {
    expect(names(s.play(`select ca_player_nemesis('${ME}', 7);`))).toEqual(['open_foe']);
  });
});
