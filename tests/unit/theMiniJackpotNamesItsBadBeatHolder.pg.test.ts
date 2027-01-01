import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

/**
 * THE MINI JACKPOT NAMES ITS BAD BEAT HOLDER (2026-12-31, from #6738).
 * A main payout stores the jackpot's winner in winner_user_id; a mini payout
 * stores the winner of the hand there. Runs the exact production reads first.
 */
const live = readFileSync(
  join(__dirname, '../fixtures/mini-jackpot-names/live-20261231.sql'),
  'utf8'
);
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [POOL, TABLE, BEAT, WON, MAIN, MINI] = [1, 2, 3, 4, 5, 6].map(id);

const schema = `
drop schema public cascade; create schema public;
do $r$ begin
  if to_regrole('anon') is null then create role anon; end if;
  if to_regrole('authenticated') is null then create role authenticated; end if;
  if to_regrole('service_role') is null then create role service_role; end if;
end $r$;
create table bbj_payouts(id uuid, pool_id uuid, hand_id uuid, table_id uuid, hand_number bigint, winner_user_id uuid, loser_user_id uuid, total_amount numeric(20,2), winner_share numeric(20,2), loser_share numeric(20,2), table_share numeric(20,2), table_player_count integer, metadata jsonb, created_at timestamptz, kind text);
create table bbj_winners(id uuid, club_id uuid, pool_id uuid, loser_id uuid, winner_id uuid, loser_hand text, winner_hand text, pool_amount_at_hit numeric(14,2), table_id uuid, hand_number bigint, winner_display_name text, loser_display_name text, kind text);
create table bbj_payout_recipients(id uuid, payout_id uuid, user_id uuid, amount numeric(20,2), created_at timestamptz);
create table profiles(id uuid primary key, alias text, username text, display_name text, first_name text, last_name text, full_name text, player_number int, arena_avatar_url text);
create table hand_history(table_id uuid, hand_number bigint, created_at timestamptz, started_at timestamptz, board jsonb, community_cards text[], community_cards2 text[], rit_boards jsonb, hole_cards jsonb, players jsonb, actions jsonb, winners jsonb, showdown jsonb, pots jsonb, game_variant text, small_blind numeric, big_blind numeric, pot_size numeric, rake_amount numeric, bbj_amount numeric, button_seat int);
create function fn_arena_name(text, text, text, text, text, text) returns text language sql as 'select $2';
create function fn_ca_listed_player(uuid) returns boolean language sql as 'select true';
insert into profiles(id, username) values ('${BEAT}', 'bad_beat'), ('${WON}', 'hand_winner');
insert into bbj_payouts(id, pool_id, table_id, hand_number, winner_user_id, loser_user_id, total_amount, metadata, created_at, kind) values
  ('${MAIN}', '${POOL}', '${TABLE}', 1, '${BEAT}', '${WON}', 100, '{}', now(), 'main'),
  ('${MINI}', '${POOL}', '${TABLE}', 2, '${WON}', '${BEAT}', 100, '{"loser_hand":"Full House","winner_hand":"Four of a Kind"}', now(), 'mini');
insert into bbj_winners(pool_id, table_id, hand_number, winner_hand, loser_hand, winner_display_name, loser_display_name, kind) values
  ('${POOL}', '${TABLE}', 1, 'Full House', 'Four of a Kind', 'bad_beat', 'hand_winner', 'main'),
  ('${POOL}', '${TABLE}', 2, null, null, 'hand_winner', 'bad_beat', 'mini');
insert into bbj_payout_recipients(payout_id, user_id, amount)
  select p, u, a from unnest(array['${MAIN}','${MINI}']::uuid[]) p, (values ('${BEAT}'::uuid, 50), ('${WON}'::uuid, 25)) v(u, a);
`;
const right = {
  who: 'bad_beat',
  hand: 'Full House',
  share: 50,
  against: 'hand_winner',
  againstHand: 'Four of a Kind',
  top: 'bad_beat',
};
const list = (s: PromoStory, kind: string) =>
  JSON.parse(
    s.play(`select jsonb_build_object('who', bad_beat_name, 'hand', bad_beat_hand, 'share', bad_beat_amount,
      'against', hand_winner_name, 'againstHand', hand_winner_hand, 'top', recipients->0->>'role')
      from fn_bbj_recent_hits('${POOL}', 5, null, null, '${kind}');`)
  );
const page = (s: PromoStory, payout: string) => {
  const d = JSON.parse(s.play(`select fn_bbj_hand_detail('${payout}');`));
  return {
    who: d.badBeatName,
    hand: d.badBeatHand,
    share: d.jackpot.recipients.find(
      (r: { userId: string }) => r.userId === d.jackpot.badBeatUserId
    ).amount,
    against: d.handWinnerName,
    againstHand: d.handWinnerHand,
    top: d.jackpot.recipients[0].role,
  };
};

let s: PromoStory;
beforeAll(() => {
  s = PromoStory.empty();
  s.play(schema + live);
});
afterAll(() => s?.stop());

describe('the mini jackpot names its bad beat holder', () => {
  it('before: the mini was shown with its players swapped and its hands unnamed', () => {
    expect(list(s, 'main')).toEqual(right);
    for (const shown of [list(s, 'mini'), page(s, MINI)])
      expect(shown).toMatchObject({
        who: 'hand_winner',
        hand: null,
        share: 25,
        top: 'hand_winner',
      });
  });

  it('names both players and both hands, on the list and on the hand page', () => {
    s.migrate('_the_mini_jackpot_names_its_bad_beat_holder_100142.sql');
    expect(list(s, 'mini')).toEqual(right);
    expect(page(s, MINI)).toEqual(right);
  });

  it('leaves a main jackpot exactly as it was', () => {
    expect(list(s, 'main')).toEqual(right);
    expect(page(s, MAIN)).toEqual(right);
  });
});
