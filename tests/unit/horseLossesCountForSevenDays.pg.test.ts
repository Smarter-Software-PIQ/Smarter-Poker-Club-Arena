import { describe, expect, it } from 'vitest';
import {
  allHome,
  ANN,
  CLUB,
  club,
  CO_OWNER,
  OWNER,
  person,
  TABLE,
  type Club,
} from '../helpers/clubHorsesDb';

/**
 * THE LIMIT IS WHAT THE BANK CAN BE DOWN IN ANY SEVEN DAYS (owner order, 2027-01-02), on real PostgreSQL with production's
 * own bodies. It used to start again with every off and on, so a friend at the table and two presses of a switch took the
 * limit from the bank as often as they liked.
 */
/** One Horse comes, loses everything it was lent, and goes home with nothing. Null when the bank lends to nobody. */
const loseOne = (c: Club, amount = 200) => {
  c.engine(`DELETE FROM public.cash_rejoin_constraints;
    UPDATE public.table_seats SET is_sitting_out = false WHERE user_id = '${ANN}';`);
  const came = c.arrive().seated[0];
  if (!came) return null;
  c.wins(ANN, came.horse_id, amount);
  c.leave(came.horse_id);
  c.arrive(`'{}'::uuid[]`);
  return came.horse_id as string;
};
const daysPass = (c: Club, days: number) =>
  c.engine(`UPDATE smarter_private.club_horse_visits SET opened_at = opened_at - interval '${days} days', closed_at = closed_at - interval '${days} days';
    UPDATE smarter_private.club_horse_settings SET enabled_at = enabled_at - interval '${days} days';`);

describe('a player who takes chips from Horses on purpose', () => {
  it('takes the limit once in seven days, however often the switch is pressed', () => {
    const c = club();
    const chips = c.chips();
    c.set(true, 3, 500);
    c.sit(ANN, 1);
    let visits = 0;
    for (let press = 0; press < 5; press++) {
      while (loseOne(c)) visits++;
      c.set(false);
      c.set(true, 3, 500);
    }
    expect(c.arrive().seated).toEqual([]);
    expect(visits).toBe(2); // a third would pass 500
    expect(c.bank()).toBe(9600);
    expect(c.state()).toMatchObject({
      enabled: true,
      at_risk: 400,
      lost_7_days: 400,
      limit_days: 7,
      result: 0, // since they were last turned on
      waiting_for: 'limit',
    });
    allHome(c, chips);
    daysPass(c, 6);
    expect(loseOne(c)).toBeNull();
    daysPass(c, 1.01);
    expect(c.state()).toMatchObject({ at_risk: 0, lost_7_days: 0 });
    expect(loseOne(c)).not.toBeNull();
  });

  it('lowering it and raising it again does not start it again either, and a club given away keeps the count', () => {
    const c = club();
    c.set(true, 3, 500);
    c.sit(ANN, 1);
    loseOne(c);
    loseOne(c);
    c.set(true, 3, 100);
    expect(c.state()).toMatchObject({ at_risk: 400, max_chips: 100 });
    c.set(true, 3, 500);
    expect(loseOne(c)).toBeNull();
    c.engine(`UPDATE smarter_private.club_horse_stage SET stage = 'every_club';
      UPDATE public.clubs SET owner_id = '${CO_OWNER}' WHERE id = '${CLUB}';`);
    c.set(true, 3, 500, CO_OWNER);
    expect(loseOne(c)).toBeNull();
  });

  it('winnings make up for losses inside the seven days and never lift the limit', () => {
    const c = club();
    c.set(true, 3, 400);
    c.sit(ANN, 1);
    loseOne(c);
    const winner = c.arrive().seated[0].horse_id;
    c.wins(winner, ANN, 300);
    c.leave(winner);
    expect(c.state()).toMatchObject({ lost_7_days: 0, at_risk: 0 });
    c.engine(`DELETE FROM public.cash_rejoin_constraints;`);
    c.arrive();
    c.arrive();
    expect(c.arrive().seated).toEqual([]); // 400 out is the limit, 100 of winnings or not
    expect(c.state()).toMatchObject({ at_risk: 400, waiting_for: 'limit' });
  });

  it('a rebuy counts the seven days too', () => {
    const c = club();
    c.set(true, 3, 500);
    c.sit(ANN, 1);
    loseOne(c);
    c.set(false);
    c.set(true, 3, 500);
    c.engine(`DELETE FROM public.cash_rejoin_constraints;`);
    const horse = c.arrive().seated[0].horse_id;
    c.wins(ANN, horse, 200);
    expect(
      JSON.parse(
        c.engine(
          `SELECT public.fn_horse_fund_from_treasury('${TABLE}','${horse}',200,gen_random_uuid());`
        )
      )
    ).toMatchObject({ success: false, reason: 'club_horse_limit' });
  });
});

describe('only the owner raises it past what the owner allowed', () => {
  it('a co-owner turns them on and off, lowers it and puts it back, and no more', () => {
    const c = club();
    c.set(true, 3, 500, OWNER);
    expect(c.set(true, 3, 501, CO_OWNER)).toEqual({
      success: false,
      error: 'Only The Owner Can Raise The Limit Above 500 Chips',
    });
    expect(c.set(true, 3, 200, CO_OWNER)).toMatchObject({ max_chips: 200, owner_max_chips: 500 });
    expect(c.set(false, 3, 200, CO_OWNER)).toMatchObject({ enabled: false });
    expect(c.set(true, 5, 500, CO_OWNER)).toMatchObject({
      enabled: true,
      max_chips: 500,
      may_raise: false,
    });
    // The owner raises it, knowing what was lost, and the record says so.
    c.sit(ANN, 1);
    loseOne(c);
    expect(c.set(true, 5, 2000.5, OWNER)).toMatchObject({
      max_chips: 2000.5,
      owner_max_chips: 2000.5,
      may_raise: true,
      lost_7_days: 200,
    });
    expect(
      c.engine(`SELECT after_state->>'horses_max_chips', after_state->>'horses_lost_7_days' FROM public.audit_trail
        WHERE actor_id = '${OWNER}' ORDER BY created_at DESC LIMIT 1;`)
    ).toBe('2000.5|200.00');
    expect(c.set(true, 5, 3000, CO_OWNER)).toMatchObject({
      error: 'Only The Owner Can Raise The Limit Above 2,000.50 Chips',
    });
  });

  it("where no owner has chosen a number, a co-owner's stands", () => {
    const c = club();
    expect(c.set(true, 3, 500, CO_OWNER)).toMatchObject({ owner_max_chips: null, may_raise: true });
    expect(c.set(true, 3, 900, CO_OWNER)).toMatchObject({ max_chips: 900 });
    expect(c.set(true, 3, 700, OWNER)).toMatchObject({ owner_max_chips: 700 });
    expect(c.set(true, 3, 900, CO_OWNER)).toMatchObject({ success: false });
  });

  it('the state says to each reader whether he may raise it', () => {
    const c = club();
    c.set(true, 3, 500);
    const read = (who: string) =>
      JSON.parse(c.engine(`${person(who)} SELECT public.fn_club_horses_state('${CLUB}');`));
    expect(read(OWNER)).toMatchObject({ may_raise: true });
    expect(read(CO_OWNER)).toMatchObject({ may_raise: false });
  });
});
