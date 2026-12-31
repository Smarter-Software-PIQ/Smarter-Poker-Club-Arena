import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MoneyBook } from '../helpers/plantedMoneyErrors';

/** Five entries of 20+2: 100 in prizes, 10 in fees. One player left and was refunded. */
const CLEAN = `
insert into tournaments(id,name,variant,status,club_id,ended_at,buy_in_amount,buy_in_fee,prize_pool)
  select u('event '||n),'Event '||n,'freezeout','COMPLETED',u('club'),now()-interval '2 hours',20,2,100 from generate_series(1,2) n;
insert into wallet_transactions(user_id,amount,type,category,related_entity_id)
  select u('player '||p),22,'debit','tournament_buyin',id from tournaments, generate_series(1,6) p
  union all select u('player 6'),22,'credit','refund',id from tournaments
  union all select u('player 1'),70,'credit','prize',id from tournaments
  union all select u('player 2'),30,'credit','prize',id from tournaments;
insert into rake_records(tournament_id,rake_amount,is_tournament) select id,2,true from tournaments, generate_series(1,5);`;
/** Exactly how the hourly job calls it, with its one-chip tolerance. */
const CHECK = 'fn_tournament_money_conservation(1, 1.0, 200)';
const at = `related_entity_id=u('event 1')`;

describe('planted errors in a tournament’s book', () => {
  let book: MoneyBook;
  beforeAll(() => {
    book = MoneyBook.open(CLEAN, ['_the_tournament_book_is_checked_to_the_cent.sql']);
  }, 90_000);
  afterAll(() => book?.close());

  it('is closed to players', () => {
    expect(book.refusedToPlayers(CHECK)).toContain('permission denied');
  });

  it('says nothing about a book that balances', () => {
    expect(book.read(CHECK)).toMatchObject({ ok: true, scanned: 2, flagged: 0 });
  });

  it.each<[string, string, Record<string, number>]>([
    [
      'a missing fee',
      `delete from rake_records where ctid=(select min(ctid) from rake_records where tournament_id=u('event 1'))`,
      { retained_chips: 2 },
    ],
    [
      'a duplicated fee',
      `insert into rake_records(tournament_id,rake_amount,is_tournament) values(u('event 1'),2,true)`,
      { unfunded_chips: 2 },
    ],
    [
      'one cent kept',
      `update wallet_transactions set amount=29.99 where ${at} and amount=30`,
      { retained_chips: 0.01 },
    ],
    [
      'one cent too many paid out',
      `update wallet_transactions set amount=30.01 where ${at} and amount=30`,
      { unfunded_chips: 0.01 },
    ],
    [
      'a refund whose prize was still paid',
      `insert into wallet_transactions(user_id,amount,type,category,related_entity_id) values(u('player 5'),22,'credit','refund',u('event 1'))`,
      { unfunded_chips: 22 },
    ],
    [
      'an entry never collected',
      `delete from wallet_transactions where ${at} and user_id=u('player 5')`,
      { unfunded_chips: 22 },
    ],
    [
      'a prize still not posted after half an hour',
      `delete from wallet_transactions where ${at} and amount=30`,
      { retained_chips: 30 },
    ],
  ])('reports %s', (_name, plant, found) => {
    expect(book.read(CHECK, plant)).toMatchObject({ ...found, ok: false, flagged: 1, reported: 1 });
  });
});
