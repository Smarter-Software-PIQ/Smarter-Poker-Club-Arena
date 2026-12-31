import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MoneyBook } from '../helpers/plantedMoneyErrors';

const CLEAN = `
insert into hand_history(id,table_id,hand_number,created_at,pot_size,rake_amount,bbj_amount,winners)
  select u('hand '||n),u('table'),n,now()-interval '1 hour',40,4,0.5,
    jsonb_build_array(jsonb_build_object('userId',u('alice'),'amount',20),jsonb_build_object('userId',u('bob'),'amount',15.5)) from generate_series(1,3) n;`;
const CHECK = 'fn_cash_pot_conservation_check(8)';
const first = `where id=u('hand 1')`;

describe('planted errors in the cash pots', () => {
  let book: MoneyBook;
  beforeAll(() => {
    book = MoneyBook.open(CLEAN, ['_the_cash_pot_check_reads_the_last_cent.sql']);
  }, 90_000);
  afterAll(() => book?.close());

  it('is closed to players', () => {
    expect(book.refusedToPlayers(CHECK)).toContain('permission denied');
  });

  it('says nothing about pots that came out whole', () => {
    expect(book.read(CHECK)).toMatchObject({ hands_checked: 3, conditions_alerted: 0 });
  });

  it.each<[string, string, number]>([
    ['a fee missing from the hand', `update hand_history set rake_amount=0 ${first}`, 4],
    ['a fee taken twice', `update hand_history set rake_amount=8 ${first}`, 4],
    ['a pot one cent short', `update hand_history set pot_size=39.99 ${first}`, 0.01],
    ['a pot one cent over', `update hand_history set pot_size=40.01 ${first}`, 0.01],
    ['a winner paid twice', `update hand_history set winners=winners||winners ${first}`, 35.5],
    ['a winner left out', `update hand_history set winners=winners-1 ${first}`, 15.5],
    [
      'a returned bet still counted in the pot',
      `update hand_history set pot_size=pot_size+12 ${first}`,
      12,
    ],
  ])('reports %s', (_name, plant, chips) => {
    expect(book.read(CHECK, plant)).toMatchObject({
      pot_not_distributed: 1,
      pot_not_distributed_chips: chips,
      conditions_alerted: 1,
    });
  });

  it('reports one cent held by a hand with no winner', () => {
    expect(
      book.read(CHECK, `update hand_history set winners='[]',pot_size=4.51 ${first}`)
    ).toMatchObject({ no_winner_recorded: 1, no_winner_recorded_chips: 0.01 });
  });
});
