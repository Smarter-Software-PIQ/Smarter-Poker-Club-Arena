import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MoneyBook } from '../helpers/plantedMoneyErrors';

const CLEAN = `
insert into tournaments(id,name,variant,status,club_id,ended_at,starting_chips)
  select u('game '||n),'Game '||n,case n when 1 then 'spin' else 'sng' end,'COMPLETED',u('club'),now()-interval '1 hour',500 from generate_series(1,4) n;
insert into tournament_players(tournament_id,user_id,position,chips)
  select id,u('player '||p),p,case when p=1 then 1500 else 0 end from tournaments, generate_series(1,3) p;
update tournament_players set chips=chips+500,rebuys=1 where tournament_id=u('game 3') and position=1;
-- a final table deal ends a game with the chips still split
update tournament_players set chips=case position when 1 then 1200 when 2 then 800 else 0 end where tournament_id=u('game 3');
insert into tournament_payouts(tournament_id,user_id,position,amount,source) values(u('game 3'),u('player 2'),2,10,'final_table_deal');
-- a satellite stops when its last seat is won: two winners, both still holding chips
update tournament_players set chips=case position when 1 then 900 when 2 then 600 else 0 end where tournament_id=u('game 4');
update tournament_players set position=null where tournament_id=u('game 4') and position<3;
insert into tournament_payouts(tournament_id,user_id,position,amount,source)
  values(u('game 4'),u('player 1'),1,40,'satellite_seat'),(u('game 4'),u('player 2'),2,40,'satellite_ticket');`;
const CHECK = 'fn_spin_chip_conservation_check(6)';
const chips = (position: number, by: number) =>
  `update tournament_players set chips=chips+(${by}) where tournament_id=u('game 1') and position=${position};`;

describe('planted errors in spin and sit and go chips', () => {
  let book: MoneyBook;
  beforeAll(() => {
    book = MoneyBook.open(CLEAN, ['_a_losing_player_never_holds_the_winners_tournament_chips.sql']);
  }, 90_000);
  afterAll(() => book?.close());

  it('is closed to players', () => {
    expect(book.refusedToPlayers(CHECK)).toContain('permission denied');
  });

  it('says nothing about games whose winner has every chip, or that ended in a deal or with seats won', () => {
    expect(book.read(CHECK)).toMatchObject({ games_checked: 4, verdict: 'pass', alerts_raised: 0 });
  });

  it.each([
    ['one chip lost', chips(1, -1), { verdict: 'chips_destroyed', destroyed_chips: 1 }],
    ['one chip made', chips(1, 1), { verdict: 'chips_minted', minted_chips: 1 }],
    [
      'a starting stack counted twice',
      chips(1, 500),
      { verdict: 'chips_minted', minted_chips: 500 },
    ],
    [
      'a rebuy recorded without its chips',
      `update tournament_players set rebuys=1 where tournament_id=u('game 1') and position=2`,
      { verdict: 'chips_destroyed', destroyed_chips: 500 },
    ],
    [
      'chips held by a player who lost',
      chips(1, -400) + chips(2, 400),
      { verdict: 'chips_with_a_loser', misplaced_games: 1 },
    ],
    [
      'the winner and a loser changed places',
      `update tournament_players set position=3-position where tournament_id=u('game 1') and position<3`,
      { verdict: 'chips_with_a_loser', misplaced_games: 1 },
    ],
    [
      'chips held in a satellite by a player who won no seat',
      `update tournament_players set chips=chips-100 where tournament_id=u('game 4') and user_id=u('player 1');
       update tournament_players set chips=100 where tournament_id=u('game 4') and user_id=u('player 3');`,
      { verdict: 'chips_with_a_loser', misplaced_games: 1 },
    ],
  ])('reports %s', (_name, plant, found) => {
    expect(book.read(CHECK, plant)).toMatchObject({ ...found, alerts_raised: 1 });
  });
});
