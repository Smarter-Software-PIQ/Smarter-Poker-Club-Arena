import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MoneyBook } from '../helpers/plantedMoneyErrors';

/** A 22-chip event: a plain entry, one who left and came back, one with a refused rebuy, a satellite seat. */
const CLEAN = `
insert into tournaments(id,name,variant,status,club_id,buy_in_amount,buy_in_fee) values
  (u('event'),'Event','freezeout','RUNNING',u('club'),20,2),(u('cancelled'),'Off','freezeout','CANCELLED',u('club'),20,2);
insert into tournament_players(tournament_id,user_id,is_satellite_qualifier) values
  (u('event'),u('alice'),false),(u('event'),u('bob'),false),(u('event'),u('carol'),false),(u('event'),u('dan'),true),(u('cancelled'),u('alice'),false);
insert into rake_records(tournament_id,rake_amount,is_tournament,source,metadata) values
  (u('event'),2,true,'fn_award_satellite_seat',jsonb_build_object('user_id',u('dan')));
insert into wallet_transactions(user_id,amount,type,category,related_entity_id) values
  (u('alice'),22,'debit','tournament_buyin',u('event')),
  (u('bob'),22,'debit','tournament_buyin',u('event')),(u('bob'),22,'credit','refund',u('event')),(u('bob'),22,'debit','tournament_buyin',u('event')),
  (u('carol'),22,'debit','tournament_buyin',u('event')),(u('carol'),20,'debit','rebuy',u('event')),(u('carol'),20,'credit','refund',u('event')),
  (u('alice'),22,'debit','tournament_buyin',u('cancelled')),(u('alice'),22,'credit','refund',u('cancelled'));`;
const CHECK = 'fn_uncollected_entry_check(24)';
const alice = `user_id=u('alice') and related_entity_id=u('event')`;

describe('planted errors in tournament entries', () => {
  let book: MoneyBook;
  beforeAll(() => {
    book = MoneyBook.open(CLEAN, ['_an_entry_is_checked_for_its_exact_price.sql']);
  }, 90_000);
  afterAll(() => book?.close());

  it('is closed to players', () => {
    expect(book.refusedToPlayers(CHECK)).toContain('permission denied');
  });

  it('says nothing about seats that paid their price, whatever was refunded on the way', () => {
    expect(book.read(CHECK)).toMatchObject({
      seats_checked: 5,
      uncollected_entries: 0,
      wrong_price_entries: 0,
      conditions_alerted: 0,
    });
  });

  it.each<[string, string, Record<string, number>]>([
    [
      'an entry never paid',
      `delete from wallet_transactions where ${alice}`,
      { uncollected_entries: 1, chips: 22 },
    ],
    [
      'an entry charged to another player',
      `update wallet_transactions set user_id=u('mallory') where ${alice}`,
      { uncollected_entries: 1 },
    ],
    [
      'an entry charged twice',
      `insert into wallet_transactions select * from wallet_transactions where ${alice}`,
      { wrong_price_entries: 1, wrong_price_chips: 22 },
    ],
    [
      'an entry one cent short',
      `update wallet_transactions set amount=21.99 where ${alice}`,
      { wrong_price_entries: 1, wrong_price_chips: 0.01 },
    ],
    [
      'an entry one cent over',
      `update wallet_transactions set amount=22.01 where ${alice}`,
      { wrong_price_entries: 1, wrong_price_chips: 0.01 },
    ],
    [
      'an entry with its fee left out',
      `update wallet_transactions set amount=20 where ${alice}`,
      { wrong_price_entries: 1, wrong_price_chips: 2 },
    ],
    [
      'a refunded entry that kept its seat',
      `insert into wallet_transactions(user_id,amount,type,category,related_entity_id) values(u('alice'),22,'credit','refund',u('event'))`,
      { wrong_price_entries: 1, wrong_price_chips: 22 },
    ],
  ])('reports %s', (_name, plant, found) => {
    expect(book.read(CHECK, plant)).toMatchObject({ ...found, conditions_alerted: 1 });
  });
});
