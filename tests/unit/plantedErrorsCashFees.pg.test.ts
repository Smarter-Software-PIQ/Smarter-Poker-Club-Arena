import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installNewest } from '../helpers/newestFunctionText';
import { MoneyBook } from '../helpers/plantedMoneyErrors';

/** Three settled 40-chip hands: 4.00 rake and a 0.50 drop, split over what each player put in. */
const CLEAN = `
create function hand(int) returns uuid language sql immutable as $$select u('hand '||$1)$$;
create function rec(int) returns uuid language sql immutable as $$select u('record '||$1)$$;
create table stakes as select jsonb_build_object(u('alice')::text,20,u('bob')::text,15,u('carol')::text,5,u('dan')::text,0) pc;
insert into hand_history(id,table_id,hand_number,created_at,pot_size,rake_amount,bbj_amount,game_variant,community_cards,winners,players,actions)
  select hand(n),u('table'),n,now()-interval '30 minutes',40,4,0.5,'nlh','{2c,3c,4c,5c,6c}',
    jsonb_build_array(jsonb_build_object('userId',u('alice'),'amount',35.5)),'[{},{},{},{}]','[{"stage":"river"}]' from generate_series(1,3) n;
insert into rake_records(id,hand_id,table_id,club_id,rake_amount,bbj_contribution,pot_size,num_players,created_at,player_contributions,source,rake_method)
  select rec(n),hand(n),u('table'),u('club'),4,0.5,40,4,now()-interval '30 minutes',pc,'atomic_distribute_rake','WEIGHTED_CONTRIBUTED' from generate_series(1,3) n, stakes;
insert into rake_attributions(hand_id,player_id,rake_amount,weighted_rake_credit,eligible_contribution,bbj_attributed_contribution,rake_record_id,table_id,club_id,rake_method,created_at)
  select r.hand_id,a.user_id,a.credit,a.credit,(pc->>a.user_id::text)::numeric,b.credit,r.id,r.table_id,r.club_id,r.rake_method,r.created_at
    from rake_records r, stakes, fn_allocate_rake_credits(4,pc) a join fn_allocate_rake_credits(0.5,(select pc from stakes)) b using(user_id);
insert into accounting_cash_bank_receipts select id,u('union'),club_id,created_at,rake_amount from rake_records;
insert into bbj_contributions(pool_id,club_id,table_id,hand_number,amount,main_portion,backup_portion,promo_portion,hand_id)
  select u('pool'),u('club'),u('table'),n,0.5,0.3,0.1,0.1,hand(n) from generate_series(1,3) n;
`;

const AUDIT = `coalesce((select jsonb_object_agg(check_name,violations) from fn_rake_bbj_invariants(2) where violations>0),'{}')`;
const DRIFT = `(fn_rake_attribution_drift_audit(2)->>'drift_hands')::int`;
const LAW = `coalesce((select jsonb_object_agg(kind,n) from (select kind,count(*) n from fn_rake_law_violations('2 hours') group by 1) k),'{}')`;
const NEVER_BANKED = 'I7_raked_hand_never_banked';
const NOT_ATTRIBUTED = 'I6_ledger_not_reconciled';
const DROP_NOT_BANKED = 'I5_drop_not_banked_to_pool';
const one = 'hand_id=hand(1)';
/** A 0.06 pot: 4% rounds to nothing, the drop is 0.01, and no rake record is written. */
const SMALL = `
insert into hand_history(id,table_id,hand_number,created_at,pot_size,rake_amount,bbj_amount,game_variant,community_cards,winners,players,actions)
  values(hand(9),u('table'),9,now()-interval '30 minutes',0.06,0,0.01,'nlh','{2c,3c,4c,5c,6c}','[]','[{},{},{}]','[{"stage":"river"}]');
insert into bbj_contributions(pool_id,club_id,table_id,hand_number,amount,main_portion,backup_portion,promo_portion,hand_id)
  values(u('pool'),u('club'),u('table'),9,0.01,0.01,0,0,hand(9));
`;
const small = 'where hand_id=hand(9)';
const credit = (name: string, by: number) =>
  `update rake_attributions set rake_amount=rake_amount+(${by}),weighted_rake_credit=weighted_rake_credit+(${by}) where ${one} and player_id=u('${name}');`;

describe('planted errors in the cash fee books', () => {
  let book: MoneyBook;
  beforeAll(() => {
    book = MoneyBook.open(CLEAN, [
      '_the_cash_fee_audit_checks_whose_fee_it_was.sql',
      '_a_banked_drop_on_a_hand_with_no_rake_is_banked.sql',
    ]);
    // And the audit a later migration leaves: it must find, and leave alone, the same things.
    book.play(installNewest('fn_rake_bbj_invariants'));
  }, 90_000);
  afterAll(() => book?.close());

  it('is closed to players', () => {
    expect(book.refusedToPlayers('fn_rake_bbj_invariants(2)')).toContain('permission denied');
  });

  it('says nothing about a clean book', () => {
    expect(book.read(AUDIT)).toEqual({});
    expect(book.read(DRIFT)).toBe(0);
    expect(book.read(LAW)).toEqual({});
    expect(book.read(`to_jsonb(fn_rake_law_check('2 hours'))`)).toBe(0);
  });

  // Eight correct hands at a 0.01/0.02 table paged as critical on 2026-12-31.
  it('says nothing about a banked drop on a hand too small for rake', () => {
    expect(book.read(AUDIT, SMALL)).toEqual({});
  });

  it.each([
    ['missing', `delete from bbj_contributions ${small}`],
    ['one cent over', `update bbj_contributions set amount=0.02,main_portion=0.02 ${small}`],
    ['banked twice', `insert into bbj_contributions select * from bbj_contributions ${small}`],
    ['in another club’s pool', `update bbj_contributions set pool_id=u('other pool') ${small}`],
    ['booked to another club', `update bbj_contributions set club_id=u('other club') ${small}`],
    ['with parts that do not add up', `update bbj_contributions set main_portion=0 ${small}`],
  ])('the cash fee audit reports a drop on such a hand %s', (_name, plant) => {
    expect(book.read(AUDIT, `${SMALL}${plant};`)).toEqual({ [NEVER_BANKED]: 1 });
  });

  it.each<[string, string, string]>([
    ['a missing fee', `delete from rake_records where ${one}`, NEVER_BANKED],
    [
      'a fee recorded and never banked',
      'delete from accounting_cash_bank_receipts where rake_record_id=rec(1)',
      NEVER_BANKED,
    ],
    [
      'a fee banked one cent short',
      'update accounting_cash_bank_receipts set amount=3.99 where rake_record_id=rec(1)',
      NEVER_BANKED,
    ],
    [
      'a fee banked one cent over',
      'update accounting_cash_bank_receipts set amount=4.01 where rake_record_id=rec(1)',
      NEVER_BANKED,
    ],
    [
      'a fee banked for the wrong club',
      `update accounting_cash_bank_receipts set club_id=u('other club') where rake_record_id=rec(1)`,
      NEVER_BANKED,
    ],
    [
      'a player charged twice',
      `insert into rake_attributions select * from rake_attributions where ${one} and player_id=u('bob')`,
      NOT_ATTRIBUTED,
    ],
    [
      'a player never charged',
      `delete from rake_attributions where ${one} and player_id=u('bob')`,
      NOT_ATTRIBUTED,
    ],
    ['one cent short on a player', credit('bob', -0.01), NOT_ATTRIBUTED],
    ['one cent over on a player', credit('bob', 0.01), NOT_ATTRIBUTED],
    [
      'one cent moved between two players',
      credit('bob', -0.01) + credit('alice', 0.01),
      NOT_ATTRIBUTED,
    ],
    [
      'a fee credited to somebody who was not in the pot',
      `update rake_attributions set player_id=u('mallory') where ${one} and player_id=u('bob')`,
      NOT_ATTRIBUTED,
    ],
    [
      'two players with each other’s fee',
      credit('alice', -1.5) + credit('carol', 1.5),
      NOT_ATTRIBUTED,
    ],
    [
      'a returned bet still counted as staked',
      `update rake_attributions set eligible_contribution=25 where ${one} and player_id=u('alice')`,
      NOT_ATTRIBUTED,
    ],
    [
      'a jackpot share credited to the wrong player',
      `update rake_attributions set bbj_attributed_contribution=bbj_attributed_contribution+case player_id when u('alice') then -0.1 when u('bob') then 0.1 else 0 end where ${one}`,
      NOT_ATTRIBUTED,
    ],
    ['a missing drop', `delete from bbj_contributions where ${one}`, DROP_NOT_BANKED],
    [
      'a duplicated drop',
      `insert into bbj_contributions select * from bbj_contributions where ${one}`,
      DROP_NOT_BANKED,
    ],
    [
      'a drop one cent short',
      `update bbj_contributions set amount=0.49,main_portion=0.29 where ${one}`,
      DROP_NOT_BANKED,
    ],
    [
      'a drop in another club’s pool',
      `update bbj_contributions set pool_id=u('other pool') where ${one}`,
      DROP_NOT_BANKED,
    ],
    [
      'a drop booked to another club',
      `update bbj_contributions set club_id=u('other club') where ${one}`,
      DROP_NOT_BANKED,
    ],
    [
      'a drop whose parts do not add up',
      `update bbj_contributions set main_portion=0.29 where ${one}`,
      DROP_NOT_BANKED,
    ],
    [
      'a posting later than five minutes',
      `delete from rake_records where ${one}; insert into cash_rake_pending values(hand(1),u('table'),1,4,now()-interval '6 minutes')`,
      'I9_rake_owed_by_a_pending_envelope',
    ],
  ])('the cash fee audit reports %s', (_name, plant, check) => {
    expect(book.read<Record<string, number>>(AUDIT, plant)[check]).toBe(1);
  });

  it.each([
    ['a missing credit', `delete from rake_attributions where ${one} and player_id=u('carol')`],
    [
      'a duplicated credit',
      `insert into rake_attributions select * from rake_attributions where ${one} and player_id=u('carol')`,
    ],
    ['one cent short', credit('alice', -0.01)],
    ['one cent over', credit('alice', 0.01)],
  ])('the attribution drift audit reports %s', (_name, plant) => {
    expect(book.read(DRIFT, plant)).toBe(1);
  });

  it.each([
    [
      'a fee one cent over the price',
      'update hand_history set rake_amount=4.01 where id=hand(1)',
      'over_spec',
    ],
    [
      'a fee one cent under the price',
      'update hand_history set rake_amount=3.99 where id=hand(1)',
      'under_spec',
    ],
    ['a fee never taken', 'update hand_history set rake_amount=0 where id=hand(1)', 'under_spec'],
    ['a fee taken twice', 'update hand_history set rake_amount=8 where id=hand(1)', 'over_spec'],
    [
      'a drop one cent over',
      `update rake_records set bbj_contribution=0.51 where ${one}`,
      'bbj_over_spec',
    ],
    [
      'a drop one cent under',
      `update rake_records set bbj_contribution=0.49 where ${one}`,
      'bbj_under_spec',
    ],
    [
      'a fee kept on a hand with no flop',
      `update hand_history set community_cards=null,actions='[{"stage":"preflop"}]' where id=hand(1)`,
      'no_flop_no_drop',
    ],
  ])('the rake law check reports %s', (_name, plant, kind) => {
    expect(book.read<Record<string, number>>(LAW, plant)[kind]).toBe(1);
    expect(book.read(`to_jsonb(fn_rake_law_check('2 hours'))`, plant)).toBeGreaterThan(0);
  });
});
