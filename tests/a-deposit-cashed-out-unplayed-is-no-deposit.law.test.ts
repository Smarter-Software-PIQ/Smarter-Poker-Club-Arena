/**
 * LAW: A DEPOSIT CASHED OUT UNPLAYED IS NO DEPOSIT (2026-12-25).
 *
 * WHY THIS BROKE: the deposit rule listed the claim categories that take a sale
 * back, and a cashout is not a claim: it leaves the wallet as an escrow hold. So
 * buying 25 chips and cashing the same 25 out lifted every Promo-Only limit for
 * good. The tests only ever took chips back by claim.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const BEFORE = [
  '_promo_only_cashouts_are_approved_from_the_15th.sql',
  '_players_and_owners_hear_before_a_promo_deadline.sql',
  '_one_person_has_one_promo_limit.sql',
];
let old: PromoStory;
let now: PromoStory;
beforeAll(() => {
  old = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  now = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  for (const story of [old, now]) {
    story.play(PROMO_EVENTS + PROMO_WORLD);
    for (const step of BEFORE) story.migrate(step);
  }
  // A cashout from before the rule. It must never be counted.
  now.play(`select l_new('past'); select l_promo('past',50); select l_dep('past',50);`);
  cashOut(now, 'past', 50);
  now.migrate('_a_deposit_cashed_out_unplayed_is_no_deposit.sql');
}, 240_000);
afterAll(() => {
  old?.stop();
  now?.stop();
});

/** What fn_cashier_cashout_transition writes: the escrow hold, the request, the decision. */
function cashOut(s: PromoStory, who: string, chips: number, status = 'approved') {
  s.play(`begin;
    update club_members set chip_balance=chip_balance-${chips} where user_id=lu('${who}');
    select l_led('${who}','player_wallet',lu('${who}'),'escrow',gen_random_uuid(),'escrow_hold',${chips});
    insert into cashout_requests(id,club_id,player_id,amount,status,created_at)
      values(gen_random_uuid(),cl(),lu('${who}'),${chips},'pending',clock_timestamp());
    commit;`);
  if (status !== 'pending')
    s.play(
      `update cashout_requests set status='${status}' where player_id=lu('${who}') and status='pending';`
    );
}
const promoOnly = (s: PromoStory, who: string) =>
  s.play(`select fn_ca_is_promo_only_player(cl(),lu('${who}'));`) === 't';
const used = (who: string) =>
  Number(now.play(`select used from fn_ca_promo_cap_state(lu('${who}'));`));
const net = (who: string) => Number(now.play(`select fn_ca_net_deposits(cl(),lu('${who}'));`));
const playOnce = (who: string, chips: number) =>
  now.play(`select l_buy('${who}','small',${chips}); select l_hand('${who}','small',${chips / 2},${chips / 2});
    select l_leave('${who}','small');`);

describe('chips bought and cashed out untouched', () => {
  const buys = `select l_new('a'); select l_promo('a',50); select l_dep('a',50);`;
  it('fails on the body it replaces: he stays a depositor for good', () => {
    old.play(buys);
    cashOut(old, 'a', 50);
    expect(promoOnly(old, 'a')).toBe(false);
  });

  it('stop counting once paid, in full or in part', () => {
    now.play(buys);
    expect(promoOnly(now, 'a')).toBe(false);
    cashOut(now, 'a', 50);
    expect(promoOnly(now, 'a')).toBe(true);
    now.play(`select l_new('part'); select l_promo('part',50); select l_dep('part',60);`);
    cashOut(now, 'part', 50);
    expect(net('part')).toBe(10);
  });

  it('are his own: they leave on the terms he asked under and use no promo cashout limit', () => {
    now.play(`select l_new('own'); select l_promo('own',50); select l_dep('own',50);`);
    cashOut(now, 'own', 50, 'pending');
    expect(promoOnly(now, 'own')).toBe(false);
    expect(
      now.play(`select payout_opens_at is null from cashout_requests where player_id=lu('own');`)
    ).toBe('t');
    now.play(`update cashout_requests set status='approved' where player_id=lu('own');`);
    expect(promoOnly(now, 'own')).toBe(true);
    expect(used('own')).toBe(0);
  });

  it('a declined, cancelled or expired request took nothing back', () => {
    for (const status of ['rejected', 'cancelled', 'expired']) {
      now.play(
        `select l_new('${status}'); select l_promo('${status}',50); select l_dep('${status}',50);`
      );
      cashOut(now, status, 50, status);
      expect(promoOnly(now, status), status).toBe(false);
    }
  });

  it('a new sale afterwards counts again, and two cashouts of one sale count once', () => {
    now.play(`select l_new('two'); select l_promo('two',50); select l_dep('two',50);`);
    cashOut(now, 'two', 25);
    cashOut(now, 'two', 25);
    expect(net('two')).toBe(0);
    now.play(`select l_dep('two',30);`);
    expect(net('two')).toBe(30);
  });
});

describe('a real depositor', () => {
  it('keeps his deposits when he cashes out after play, however much he won', () => {
    now.play(`select l_new('r'); select l_promo('r',50); select l_dep('r',100);`);
    playOnce('r', 100);
    cashOut(now, 'r', 150);
    expect(net('r')).toBe(100);
    // A small top-up and a large cashout before the next hand costs only the top-up.
    now.play(
      `select l_dep('r',30); update club_members set chip_balance=chip_balance+500 where user_id=lu('r');`
    );
    cashOut(now, 'r', 400);
    expect(net('r')).toBe(100);
    expect(promoOnly(now, 'r')).toBe(false);
  });

  it('chips claimed and chips cashed out are never both taken off', () => {
    now.play(`select l_new('both'); select l_promo('both',50); select l_dep('both',100);`);
    playOnce('both', 100);
    now.play(`select l_dep('both',40);
      select l_led('both','player_wallet',lu('both'),'club_treasury',cl(),'club_bank_claim',40);
      update club_members set chip_balance=300 where user_id=lu('both');`);
    cashOut(now, 'both', 100);
    expect(net('both')).toBe(100);
  });

  it('a cashout from before the rule is not counted', () => {
    expect(promoOnly(now, 'past')).toBe(false);
  });
});

it('both limits read one function, and nobody signed in can call it', () => {
  for (const reader of ['fn_ca_net_deposits(uuid,uuid)', 'fn_ca_promo_cap_state(uuid)'])
    expect(
      now.play(`select prosrc from pg_proc where oid='public.${reader}'::regprocedure;`),
      reader
    ).toContain('fn_ca_unplayed_cashouts');
  for (const role of ['anon', 'authenticated'])
    expect(
      now.play(
        `select has_function_privilege('${role}','public.fn_ca_unplayed_cashouts(uuid,uuid)','execute');`
      ),
      role
    ).toBe('f');
});
