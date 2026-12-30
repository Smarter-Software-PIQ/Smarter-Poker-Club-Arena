import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MoneyBook } from '../helpers/plantedMoneyErrors';

/** Two finished 100-chip events, 50/30/20, paid in full, and a paid bounty pool. */
const CLEAN = `
insert into tournaments(id,name,variant,status,club_id,ended_at,prize_pool,bounty_pool,payout_structure)
  select u('event '||n),'Event '||n,'freezeout','COMPLETED',u('club'),now()-interval '2 hours',100,10,
    '[{"place":1,"percentage":50},{"place":2,"percentage":30},{"place":3,"percentage":20}]' from generate_series(1,2) n;
insert into tournament_players(tournament_id,user_id,position,prize)
  select t.id,u(p.who),p.place,p.prize from tournaments t, (values('alice',1,50),('bob',2,30),('carol',3,20),('dan',4,0)) p(who,place,prize);
insert into wallet_transactions(user_id,amount,type,category,related_entity_id)
  select user_id,prize,'credit','prize',tournament_id from tournament_players where prize>0
  union all select u('alice'),10,'credit','bounty',id from tournaments;
insert into tournament_payouts(tournament_id,user_id,position,amount,source)
  select tournament_id,user_id,position,prize,'structure' from tournament_players where prize>0;`;
const CHECK = 'fn_payout_guarantee_check(2)';
const prize = (name: string) =>
  `related_entity_id=u('event 1') and category='prize' and user_id=u('${name}')`;

describe('planted errors in tournament prizes', () => {
  let book: MoneyBook;
  beforeAll(() => {
    book = MoneyBook.open(CLEAN, ['_a_prize_is_checked_against_the_player_who_was_owed_it.sql']);
  }, 90_000);
  afterAll(() => book?.close());

  it('is closed to players', () => {
    expect(book.refusedToPlayers(CHECK)).toContain('permission denied');
  });

  it('says nothing about events that paid everybody', () => {
    expect(book.read(CHECK)).toMatchObject({
      alerts_raised: 0,
      earners_not_paid: 0,
      prizes_not_as_recorded_events: 0,
    });
  });

  it.each<[string, string, Record<string, number>]>([
    [
      'a prize never paid',
      `delete from wallet_transactions where ${prize('bob')}`,
      { earners_not_paid: 1, prizes_not_as_recorded_events: 1, prizes_not_as_recorded_chips: 30 },
    ],
    [
      'a prize paid twice',
      `insert into wallet_transactions select * from wallet_transactions where ${prize('bob')}`,
      { prizes_not_as_recorded_events: 1, prizes_not_as_recorded_chips: 30 },
    ],
    [
      'a prize one cent short',
      `update wallet_transactions set amount=29.99 where ${prize('bob')}`,
      { prizes_not_as_recorded_events: 1, prizes_not_as_recorded_chips: 0.01 },
    ],
    [
      'a prize one cent over',
      `update wallet_transactions set amount=30.01 where ${prize('bob')}`,
      { prizes_not_as_recorded_events: 1, prizes_not_as_recorded_chips: 0.01 },
    ],
    [
      'a prize paid to a player who finished out of the money',
      `update wallet_transactions set user_id=u('dan') where ${prize('bob')}`,
      { prizes_not_as_recorded_events: 1, prizes_not_as_recorded_chips: 60 },
    ],
    [
      'a prize paid and recorded for the wrong player',
      `update wallet_transactions set user_id=u('dan') where ${prize('bob')};
       update tournament_players set prize=case when user_id=u('dan') then 30 else 0 end where tournament_id=u('event 1') and user_id in (u('bob'),u('dan'))`,
      { prizes_not_as_recorded_events: 1, prizes_not_as_recorded_chips: 30 },
    ],
    [
      'a prize paid to somebody who never played',
      `update wallet_transactions set user_id=u('mallory') where ${prize('bob')}`,
      { prizes_not_as_recorded_events: 1, prizes_not_as_recorded_chips: 60 },
    ],
    [
      'a paying place with nobody in it',
      `update tournament_players set position=5 where tournament_id=u('event 1') and user_id=u('bob')`,
      { vacant_paid_place_events: 1 },
    ],
    [
      'a bounty pool kept back',
      `delete from wallet_transactions where category='bounty' and related_entity_id=u('event 1')`,
      { bounty_pool_retained_events: 1, bounty_pool_retained_chips: 10 },
    ],
    [
      'a prize paid with no payout record',
      `delete from tournament_payouts where tournament_id=u('event 1') and user_id=u('bob')`,
      { paid_but_unrecorded_events: 1, paid_but_unrecorded_chips: 30 },
    ],
  ])('reports %s', (_name, plant, found) => {
    const said = book.read<Record<string, number>>(CHECK, plant);
    expect(said).toMatchObject(found);
    expect(said.alerts_raised).toBeGreaterThan(0);
  });
});
