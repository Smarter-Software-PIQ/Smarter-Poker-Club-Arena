/**
 * A member summary must reconcile with the cashier, even after the original
 * chips were played, returned or already unlocked. No real accounts or writes.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { memberPromoStory } from './helpers/memberPromoStory';
import type { PromoStory } from './helpers/promoStory';

let s: PromoStory;

beforeAll(() => {
  s = memberPromoStory();
}, 240000);
afterAll(() => s?.stop());

const read = (who: string, viewer = who, explicit = true) =>
  JSON.parse(
    s
      .play(
        `select d_as('${viewer}'); set lab.role='authenticated';
    set request.headers='${explicit ? '{"x-ca-promo-request":"explicit"}' : '{}'}';
    select fn_ca_member_promo_status(cl(),lu('${who}'));`
      )
      .trim()
  );

it('requires live, explicitly requested self, staff or downline access', () => {
  expect(
    s.play(`select has_function_privilege('anon','public.fn_ca_member_promo_status(uuid,uuid)','execute'),
    has_function_privilege('authenticated','smarter_private.member_promo_status(uuid,uuid)','execute'),
    has_function_privilege('authenticated','public.fn_ca_member_promo_status(uuid,uuid)','execute');`)
  ).toBe('f|f|t');
  expect(read('player', 'player', false).success).toBe(false);
  expect(read('player', 'other').success).toBe(false);
  expect(read('other', 'rep').success).toBe(false);
  expect(read('player', 'rep').success).toBe(true);
  expect(read('player', 'boss').success).toBe(true);
  expect(read('nonexistent', 'boss').success).toBe(false);
});
it('separates fees from the request age gate and from payout approval', () => {
  s.play(
    `select l_new('young',1); select l_promo('young',60);select l_fee('young',3.50);select l_settle('young');`
  );
  const status = read('young');
  expect(status).toMatchObject({
    success: true,
    verified: true,
    promo_received: 60,
    locked: 60,
    fee_target: 240,
    fee_remaining: 236.5,
    fee_credit_30d: 3.5,
    principal_fee_credit: 3.5,
    available_now: 0,
    after_all_fees: 0,
    after_all_restrictions: 60,
  });
  expect(Date.parse(status.account_age_eligible_at) - Date.parse(status.account_created_at)).toBe(
    14 * 86400000
  );
  expect(status.payout_opens_at).toBe(
    s.play(
      `select to_jsonb(fn_ca_promo_payout_opens_at('${status.account_age_eligible_at}'))#>>'{}';`
    )
  );
});
it('uses the paid fee pool once and never adds the 4x twice to winnings', () => {
  s.play(`select l_new('winner');select l_promo('winner',60);select l_buy('winner','small',60);
  select l_hand('winner','small',20,40);select l_leave('winner','small'); select l_fee('winner',5);select l_settle('winner');`);
  expect(read('winner')).toMatchObject({
    verified: true,
    fee_remaining: 235,
    winnings_fee_remaining: 80,
    total_fees_remaining: 315,
    available_now: 0,
    after_promo_fees: 60,
    after_all_fees: 100,
  });
  s.play("select l_fee('winner',235);select l_settle('winner');");
  expect(read('winner')).toMatchObject({
    verified: true,
    promo_received: 60,
    fee_remaining: 0,
    total_fees_remaining: 80,
    available_now: 60,
  });
});
it('uses actual hold requirements including the pending-request exclusion', () => {
  s.play(
    "select l_new('paid'); select l_promo('paid',60); select l_fee('paid',239.99); select l_settle('paid');"
  );
  expect(read('paid')).toMatchObject({ fee_remaining: 0.01, available_now: 0 });
  expect(s.refusal("select d_ask('paid',60);")).toContain('cashier_promo_rake_unpaid');
  s.play("select l_fee('paid',0.01); select l_settle('paid');");
  expect(read('paid')).toMatchObject({
    verified: true,
    promo_received: 60,
    available_now: 60,
    ordinary_cashable: 0,
    promo_cleared_due: 60,
  });
  s.play("select d_ask('paid',60);");
  expect(read('paid')).toMatchObject({ pending_count: 1, available_now: 0, used_24h: 60 });
});
it('includes prior paid gifts, credits excess fees once, and never infers deposited chips', () => {
  s.play(
    `select l_new('again'); select l_promo('again',60); select l_fee('again',250); select l_settle('again'); select l_dep('again',10);select l_promo('again',25);`
  );
  expect(read('again')).toMatchObject({
    verified: true,
    promo_received: 85,
    locked: 25,
    qualifying_fees: 250,
    principal_fee_credit: 250,
    fee_remaining: 90,
    fee_times: 4,
    net_deposits: 10,
    deposit_balance: null,
    unrestricted_winnings: null,
    available_now: 0,
  });
});
it('fails closed if custody and the open principal disagree', () => {
  s.play("select l_new('drift'); select l_promo('drift',65);");
  // Read inside the deferred-constraint transaction, then discard the bad leg.
  const edit = "update ca_promo_principal_custody set amount=64.99 where entity_id=lu('drift');";
  const partial = JSON.parse(
    s.play(`begin; ${edit} select smarter_private.member_promo_status(cl(),lu('drift')); rollback;`)
  );
  expect(partial).toMatchObject({ verified: false, available_now: null, after_all_fees: null });
  expect(s.refusal(edit)).toContain('promo_principal_custody_not_conserved');
  expect(read('drift')).toMatchObject({ verified: true, locked: 65 });
});
it('respects structural caps, rolling usage and the actual approval cooldown', () => {
  s.play(`select l_new('window'); select l_dep('window',200);
    select d_ask('window',50); select d_decide('boss','window','approval');
    create or replace function fn_ca_resolve_club_cashout_caps_internal(uuid) returns jsonb language sql as
      $$select '{"max_daily_cashout":110,"max_cashout_per_request":70}'::jsonb$$;`);
  expect(read('window')).toMatchObject({
    verified: true,
    available_now: 60,
    used_24h: 50,
    ordinary_cashable: 150,
    promo_cleared_due: 0,
    after_all_restrictions: 70,
  });
  s.play(
    "create or replace function fn_club_effective_cashout_cooldown_hours(uuid) returns integer language sql as 'select 24';"
  );
  expect(read('window')).toMatchObject({
    available_now: 0,
    cooldown_next_eligible_at: expect.any(String),
  });
});
it('excludes suspended members and refuses revoked sessions', () => {
  s.play("update club_members set status='suspended' where user_id=lu('other');");
  expect(read('other').success).toBe(false);
  s.play(
    "create or replace function fn_caller_session_is_live() returns boolean language sql as 'select false';"
  );
  expect(read('winner').success).toBe(false);
});

it('shows a return deadline only on untouched grants and drops it on the first play', () => {
  s.play(`update ca_promo_only_policy set promo_unplayed_counts_from=now()-interval '1 day';
    select l_new('idle');select l_promo('idle',60);`);
  const upcoming = s.play(
    `select to_jsonb(fn_ca_promo_unplayed_due_at(id))#>>'{}' from ca_promo_play_through_grants where user_id=lu('idle');`
  );
  expect(upcoming).not.toBe('');
  const due = () =>
    s.play("select smarter_private.member_promo_status(cl(),lu('idle'))->>'next_expiry_at';");
  expect(due()).toBe(upcoming);
  s.play("select l_played('idle',interval '0 seconds');");
  expect(due()).toBe('');
});
