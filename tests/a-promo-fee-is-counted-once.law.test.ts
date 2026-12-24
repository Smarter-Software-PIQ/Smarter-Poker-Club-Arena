/**
 * LAW: A FEE THAT PAID FOR A PROMO NEVER PAYS FOR ITS WINNINGS TOO (2026-12-24).
 *
 * WHY THIS BROKE: 20261224141921 pooled every promo's 4x into one bill, but took
 * the bill from the promos still open. Paying off the pool closed every promo;
 * the ones without winnings left the bill while the fees that paid them stayed
 * in the fee count, so they then paid the 2x on winnings a second time. The
 * tests of that change used one promo, where the sum is right.
 *
 * Plays whole stories through production's own functions on a scratch
 * PostgreSQL, and shows the old body unlocking early first.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const FIX = '_a_fee_that_paid_for_a_promo_is_never_counted_again_toward_it.sql';
let old: PromoStory;
let now: PromoStory;

beforeAll(() => {
  old = PromoStory.start([]);
  now = PromoStory.start([FIX]);
}, 240_000);
afterAll(() => {
  old?.stop();
  now?.stop();
});

/** 100 + 50 promo; 50 of it wins 50, so 50 is locked winnings. Owes 600 + 100. */
const twoPromos = `
  select l_new('k'); select l_dep('k',5); select l_promo('k',100); select l_promo('k',50);
  select l_buy('k','small',55); select l_hand('k','small',55,55); select l_leave('k','small');`;

describe('promo fees are counted once', () => {
  it('fails on the body it replaces: the winnings unlock 100 fees early', () => {
    old.play(`${twoPromos} select l_fee('k',600); select l_settle('k');`);
    expect(old.wallet('k')).toMatchObject({ wins: 0, cashable: 210 });
  });

  it('two promos: 600 frees the promos, the winnings wait for the other 100', () => {
    now.play(`${twoPromos} select l_fee('k',600); select l_settle('k');`);
    expect(now.wallet('k')).toMatchObject({ promo: 0, wins: 50, cashable: 160 });
    now.play(`select l_fee('k',99); select l_settle('k');`);
    expect(now.wallet('k')).toMatchObject({ wins: 50, cashable: 160 });
    now.play(`select l_fee('k',1); select l_settle('k');`);
    expect(now.wallet('k')).toMatchObject({ wins: 0, cashable: 210 });
  });

  it('a promo that arrives before the winnings clear adds only its own 4x', () => {
    now.play(`${twoPromos.replaceAll("'k'", "'n'")} select l_fee('n',600); select l_settle('n');
      select l_promo('n',25); select l_fee('n',199); select l_settle('n');`);
    expect(now.wallet('n')).toMatchObject({ wins: 50 });
    now.play(`select l_fee('n',1); select l_settle('n');`);
    expect(now.wallet('n')).toMatchObject({ promo: 0, wins: 0, cashable: 235 });
  });

  it('after everything clears, a new promo starts from zero', () => {
    now.play(`select l_promo('k',25);`);
    expect(now.wallet('k')).toMatchObject({ promo: 25, wins: 0, paid: 0, owed: 100 });
  });

  it('one promo owes what it always owed', () => {
    now.play(`select l_new('m'); select l_dep('m',5); select l_promo('m',150);
      select l_buy('m','small',55); select l_hand('m','small',55,55); select l_leave('m','small');
      select l_fee('m',699); select l_settle('m');`);
    expect(now.wallet('m')).toMatchObject({ wins: 50 });
    now.play(`select l_fee('m',1); select l_settle('m');`);
    expect(now.wallet('m')).toMatchObject({ wins: 0, cashable: 210 });
  });
});
