import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  seatFirstBuyInReasonIsKnown,
  seatFirstBuyInRefusalText,
} from '../../src/services/TournamentService';
import { PromoStory } from '../helpers/promoStory';

/** Every guard that refuses with SQLSTATE 55000 reached the player as "That Seat Was Just Taken". */
const live = readFileSync(
  join(__dirname, '../fixtures/honest-refusals/seat-door.live-20261231.sql'),
  'utf8'
);
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [TABLE, GAME, ME, OTHER] = [1, 2, 3, 4].map(id);
const schema = `
drop schema public cascade; create schema public;
create schema if not exists auth; create schema if not exists smarter_private; create schema if not exists extensions;
create or replace function auth.uid() returns uuid language sql as $$select '${ME}'::uuid$$;
create table tables(id uuid, tournament_id uuid, max_players int, status text);
create table tournaments(id uuid, status text, variant text, max_players int, starting_chips numeric, name text);
create table table_seats(table_id uuid, user_id uuid, seat_number int, stack numeric, left_at timestamptz, joined_at timestamptz, is_sitting_out boolean);
create unique index one_player_a_seat on table_seats(table_id, seat_number) where left_at is null;
create table tournament_players(tournament_id uuid, user_id uuid, status text, chips numeric, table_id uuid, seat_number int);
create table plan(refuse text, race boolean);
create function fn_ca_lock_mtt_admission_contract() returns void language sql as '';
create function fn_caller_session_is_live() returns boolean language sql as 'select true';
create function fn_ca_tournament_recorded_seat_first(uuid, boolean) returns boolean language sql as 'select true';
create function fn_sync_seat_first_player_count(uuid) returns integer language sql as 'select 1';
create function fn_register_for_tournament(uuid, boolean) returns jsonb language plpgsql as $$
begin
  if (select refuse from plan) is not null then raise exception '%', (select refuse from plan) using errcode = '55000'; end if;
  if (select race from plan) then insert into table_seats values ('${TABLE}', '${OTHER}', 1, 500); end if;
  insert into tournament_players values ($1, '${ME}', 'registered');
  return '{"ok":true,"cost":5}';
end $$;
create or replace function smarter_private.heads_up_rematch_rederive() returns void language sql as '';
create function fn_ca_settlement_lane_doctrine() returns jsonb language sql as $$select '{"ok":true}'::jsonb$$;
insert into tables values ('${TABLE}', '${GAME}', 3, 'waiting');
insert into tournaments values ('${GAME}', 'REGISTERING', 'spin', 3, 500, 'Spin');
`;
let s: PromoStory;
const sit = (refuse: string | null, race = false) =>
  JSON.parse(
    s
      .play(
        `begin; insert into plan values (${refuse === null ? 'null' : `$m$${refuse}$m$`}, ${race});
         select fn_take_seat_and_buy_in_before_maintenance_announcement_gate('${TABLE}', 1);
         select count(*) from tournament_players; rollback;`
      )
      .split('\n')[0]
  ) as { ok: boolean; reason?: string };
beforeAll(() => {
  s = PromoStory.start([]);
  s.play(schema + live);
});
afterAll(() => s?.stop());

describe('only a taken seat is a taken seat', () => {
  it('before: a guard that refused for its own reason was called a taken seat', () => {
    expect(sit('PLATFORM_CONTRACT_MISSING: nobody took this seat').reason).toBe('seat_taken');
    s.migrate('_only_a_taken_seat_is_a_taken_seat.sql');
  });

  it('a seat another player won is still a taken seat, and a free one is still sold', () => {
    expect(sit(null, true)).toEqual({ ok: false, reason: 'seat_taken' });
    expect(sit(null).ok).toBe(true);
  });

  it.each([
    ['PLATFORM_CONTRACT_MISSING: x', 'entry_guard_refused:platform_contract_missing'],
    ['PRIVATE_GAME_SEAT_HELD: seat 1', 'entry_guard_refused:private_game_seat_held'],
    ['some sentence with insufficient in it', 'entry_guard_refused:unnamed'],
  ])('%s says what it is and buys nothing', (message, reason) => {
    expect(sit(message)).toEqual({ ok: false, reason });
    expect(seatFirstBuyInReasonIsKnown(reason)).toBe(false); // so it is reported
    expect(seatFirstBuyInRefusalText(reason)).toBe('Could Not Take That Seat, Please Try Again');
  });
});
