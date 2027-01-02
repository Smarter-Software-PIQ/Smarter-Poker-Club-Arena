import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MoneyBook } from '../helpers/plantedMoneyErrors';

const CLEAN = `
insert into tournaments(id,name,variant,status,club_id,union_id,ended_at,total_rake) values
  (u('union event'),'Union','freezeout','COMPLETED',u('club'),u('union'),now()-interval '2 hours',10),
  (u('club event'),'Club','freezeout','COMPLETED',u('other club'),null,now()-interval '2 hours',10);
insert into rake_records(tournament_id,rake_amount,is_tournament,metadata)
  select id,2,true,jsonb_build_object('seat',n) from tournaments, generate_series(1,5) n;
insert into tournament_rake_settlements(tournament_id,club_id,union_id,amount,destination)
  select id,club_id,union_id,10,coalesce('union:'||union_id,'chip_retirement:'||club_id) from tournaments;`;
const CHECK = 'fn_tournament_rake_settlement_check(30,7)';
const event = `where tournament_id=u('union event')`;

describe('planted errors in tournament fees', () => {
  let book: MoneyBook;
  beforeAll(() => {
    book = MoneyBook.open(CLEAN, ['_the_fee_check_names_the_wallet_that_was_owed.sql']);
  }, 90_000);
  afterAll(() => book?.close());

  it('is closed to players', () => {
    expect(book.refusedToPlayers(CHECK)).toContain('permission denied');
  });

  it('says nothing about fees banked where they belong', () => {
    expect(book.read(CHECK)).toMatchObject({ missing_count: 0, verdict: 'pass', alerts_raised: 0 });
  });

  it('gives a delayed settlement its half hour, then reports it', () => {
    const late = (age: string) =>
      `delete from tournament_rake_settlements ${event}; update tournaments set ended_at=now()-interval '${age}' where id=u('union event')`;
    expect(book.read(CHECK, late('29 minutes'))).toMatchObject({ missing_count: 0 });
    expect(book.read(CHECK, late('31 minutes'))).toMatchObject({
      missing_count: 1,
      rake_unpaid: 10,
      verdict: 'rake_never_settled',
      alerts_raised: 1,
    });
  });

  it.each<[string, string, Record<string, number>]>([
    [
      'one player’s fee missing',
      `delete from rake_records ${event} and metadata->>'seat'='1'`,
      { rake_excess: 2 },
    ],
    [
      'one player’s fee counted twice',
      `insert into rake_records(tournament_id,rake_amount,is_tournament) values(u('union event'),2,true)`,
      { rake_unpaid: 2 },
    ],
    [
      'fees banked one cent short',
      `update tournament_rake_settlements set amount=9.99 ${event}`,
      { rake_unpaid: 0.01 },
    ],
    [
      'fees banked one cent over',
      `update tournament_rake_settlements set amount=10.01 ${event}`,
      { rake_excess: 0.01 },
    ],
    [
      'a refunded fee still counted',
      `insert into rake_records(tournament_id,rake_amount,is_tournament) values(u('union event'),-2,true)`,
      { rake_excess: 2 },
    ],
    [
      'fees banked for another club',
      `update tournament_rake_settlements set club_id=u('other club') ${event}`,
      { rake_unpaid: 0, rake_excess: 0 },
    ],
    [
      'fees banked to another union',
      `update tournament_rake_settlements set union_id=u('x'),destination='union:'||u('x') ${event}`,
      { rake_unpaid: 0, rake_excess: 0 },
    ],
    [
      'union fees retired by the club',
      `update tournament_rake_settlements set destination='chip_retirement:'||club_id ${event}`,
      { rake_unpaid: 0, rake_excess: 0 },
    ],
  ])('reports %s', (_name, plant, found) => {
    expect(book.read(CHECK, plant)).toMatchObject({
      ...found,
      missing_count: 1,
      receipt_mismatch_count: 1,
      verdict: 'rake_settlement_mismatch',
      alerts_raised: 1,
    });
  });
});
