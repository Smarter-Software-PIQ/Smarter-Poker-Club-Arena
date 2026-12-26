/**
 * LAW: A PROMO GOES ALL THE WAY FROM SIGNUP TO PAYOUT, AND EVERY RULE HOLDS ON
 * THE WAY (2026-12-25).
 *
 * WHY IT IS A LAW: each promo rule had its own test, and none walked the road a
 * player walks, so the 15th could be printed on four screens and enforced by
 * none. This plays one player through production's own functions, including the
 * one function that owns every request, approval and return.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const DIR = join(__dirname, '../supabase/migrations');
const OWNER_OF_CASHOUTS = 'fn_cashier_cashout_transition';

/** The body the newest migration gives production, so a later change is played too. */
function newest(name: string): string {
  const body = new RegExp(
    `CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`,
    'g'
  );
  for (const file of readdirSync(DIR).sort().reverse()) {
    const sql = readFileSync(join(DIR, file), 'utf8');
    const all = sql.includes(name) ? sql.match(body) : null;
    if (all) return all[all.length - 1];
  }
  throw new Error(`${name} has no migration`);
}

let s: PromoStory;
beforeAll(() => {
  s = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  s.play(PROMO_EVENTS + PROMO_WORLD);
  for (const step of [
    '_promo_only_cashouts_are_approved_from_the_15th.sql',
    '_players_and_owners_hear_before_a_promo_deadline.sql',
    '_one_person_has_one_promo_limit.sql',
    '_promo_chips_unlock_five_percent_at_a_time.sql',
    '_promo_chips_cash_out_at_4x_in_one_piece.sql',
  ])
    s.migrate(step);
  s.play(
    readFileSync(join(__dirname, 'fixtures/promo-scenarios/cashier-desk.sql'), 'utf8') +
      newest(OWNER_OF_CASHOUTS) +
      `select l_new('boss'); select l_new('rep'); select l_new('p',3);
       update clubs set owner_id=lu('boss'), name='Kings' where id=cl();
       update club_members set role='agent' where user_id=lu('rep');
       update club_members set agent_id=lu('rep') where user_id=lu('p');`
  );
}, 240_000);
afterAll(() => s?.stop());

const ask = (chips: number) => s.refusal(`select d_ask('p',${chips});`);
const decide = (who: string, act: string) => s.refusal(`select d_decide('${who}','p','${act}');`);
const openPayout = (when: string) =>
  s.play(`alter table cashout_requests disable trigger trg_ca_promo_cashout_eligibility_guard;
    update cashout_requests set payout_opens_at=${when} where player_id=lu('p') and status='pending';
    alter table cashout_requests enable trigger trg_ca_promo_cashout_eligibility_guard;`);
const number = (sql: string) => Number(s.play(sql));
const held = () =>
  number(`select coalesce(sum(amount),0) from chip_escrow where released_at is null;`);
const agentWallet = () => number(`select coalesce(sum(agent_wallet_balance),0) from agents;`);

describe('one player, from signup to payout', () => {
  it('signs up, gets 25 promo chips, and can take none of it out', () => {
    s.play(`select l_promo('p',25);`);
    expect(s.wallet('p')).toMatchObject({ promo: 25, cashable: 0, promoOnly: true });
    expect(ask(50)).not.toBeNull();
  });

  it('is held to small cash tables and small entries', () => {
    s.play(`select l_promo('p',175);`);
    expect(s.play(`select l_buy('p','big',50);`)).toContain('Limited To Stakes Up To 0.50');
    expect(s.refusal(`select l_enter('p','main',60,5);`)).toContain('Entries Up To 50 Chips');
  });

  it('plays, pays fees, and can cash out only once the whole 4x is paid', () => {
    s.play(
      `select l_buy('p','small',100); select l_hand('p','small',20,0); select l_leave('p','small');`
    );
    s.play(`select l_fee('p',25); select l_settle('p');`);
    expect(s.wallet('p').cashable).toBe(0);
    s.play(`select l_fee('p',774.99); select l_settle('p');`);
    expect(s.wallet('p').cashable).toBe(25);
    s.play(`select l_fee('p',0.01); select l_settle('p');`);
    expect(s.wallet('p')).toMatchObject({ wallet: 200, promo: 0, wins: 0, cashable: 200 });
  });

  it('asks 3 days after signup and is told to wait for 14', () => {
    expect(ask(60)).toContain('cashier_promo_account_age_min');
    s.play(`update profiles set created_at=now()-interval '15 days' where id=lu('p');`);
  });

  it('is told once that he can cash out, then asks, and the chips are held', () => {
    s.play(`update ca_promo_only_policy set profit_inactivity_counts_from=now()-interval '1 day';
      select fn_ca_promo_send_rule_notices(50); select fn_ca_promo_send_rule_notices(50);`);
    expect(
      number(
        `select count(*) from notifications where user_id=lu('p') and title='You Can Cash Out Now';`
      )
    ).toBe(1);
    expect(ask(60)).toBeNull();
    expect(s.wallet('p').wallet).toBe(140);
    expect(held()).toBe(60);
    expect(ask(60)).toContain('cashier_pending_request_exists');
  });

  it('his agent cannot approve it, and the owner cannot before the 15th', () => {
    openPayout(`now()+interval '2 days'`);
    expect(decide('rep', 'approval')).toContain('Require Club Owner Or Admin Approval');
    expect(decide('boss', 'approval')).toContain('This Promo Cashout Can Be Approved From');
    expect(held()).toBe(60);
    expect(agentWallet()).toBe(0);
  });

  it('the owner approves it on the day, and it is paid once', () => {
    openPayout(`now()-interval '1 minute'`);
    expect(decide('boss', 'approval')).toBeNull();
    expect(held()).toBe(0);
    expect(agentWallet()).toBe(60);
    expect(decide('boss', 'approval')).not.toBeNull();
    expect(agentWallet()).toBe(60);
  });

  it('a second request can be declined, and every chip comes back', () => {
    expect(ask(70)).toBeNull();
    expect(decide('boss', 'release')).toBeNull();
    expect(s.wallet('p')).toMatchObject({ wallet: 140, cashable: 140 });
    expect(held()).toBe(0);
  });

  it('every chip is accounted for: what went in is in a wallet, and the ledger says so', () => {
    expect(s.wallet('p').wallet + agentWallet() + held()).toBe(200);
    const legs =
      number(`select coalesce(sum(case when to_type='player_wallet' and to_entity_id=lu('p') then amount
        when from_type='player_wallet' and from_entity_id=lu('p') then -amount else 0 end),0) from chip_ledger;`);
    expect(legs).toBe(140);
    expect(
      number(
        `select coalesce(sum(case when to_type='escrow' then amount when from_type='escrow' then -amount else 0 end),0) from chip_ledger;`
      )
    ).toBe(0);
  });
});
