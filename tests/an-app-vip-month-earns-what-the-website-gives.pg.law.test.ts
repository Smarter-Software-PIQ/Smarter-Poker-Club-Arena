/**
 * LAW: A VIP MONTH BOUGHT IN THE APP EARNS WHAT THE WEBSITE GIVES (2026-12-31).
 *
 * The $1 first month and every $20 month promise 500 Diamonds and 25 promo chips. A store payment
 * gave the membership and nothing else. Production's own settlement and award functions run here on
 * PostgreSQL, before and after the migration, and are paid through the store's events only.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carryForward } from './helpers/carryForward';
import { PromoStory } from './helpers/promoStory';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');
const MIGRATION = '_a_vip_month_bought_in_the_app_earns_what_the_website_gives.sql';
const PRODUCT = 'poker.smarter.clubarena.vip.monthly';
const DAY = 86_400_000;
/** The first month began an hour ago, so a membership is running whatever day this test runs. */
const START = Date.now() - 3_600_000;

/** Production on December 31 2026. `onSale` is the product row a later release adds. */
function production(onSale: boolean): PromoStory {
  const s = PromoStory.empty();
  const grants = fixture('promo-scenarios/vip-diamond-grants-2026-12-31.sql');
  s.play(fixture('iap-vip-awards/world.sql'));
  s.play(`SET check_function_bodies = off; ${grants}
    ${fixture('iap-vip-awards/production-2026-12-31.sql')}
    CREATE TRIGGER vip_bind_paid_signup_term AFTER INSERT ON vip_signup_promo_awards
      FOR EACH ROW EXECUTE FUNCTION smarter_private.vip_bind_paid_invoice_term();
    CREATE TRIGGER vip_bind_paid_renewal_term AFTER INSERT ON vip_renewal_promo_awards
      FOR EACH ROW EXECUTE FUNCTION smarter_private.vip_bind_paid_invoice_term();`);
  if (onSale) sell(s);
  return s;
}
const sell = (s: PromoStory) =>
  s.play(`INSERT INTO iap_products VALUES ('${PRODUCT}', 'vip', NULL, 'monthly', 20);`);

let people = 0;
function player(s: PromoStory, club = true): string {
  people += 1;
  const id = `a0000000-0000-4000-8000-${String(people).padStart(12, '0')}`;
  s.play(`INSERT INTO profiles(id) VALUES ('${id}');
    ${club ? `INSERT INTO club_members(club_id, user_id) VALUES ('c1000000-0000-4000-8000-000000000001', '${id}');` : ''}`);
  return id;
}

/** One RevenueCat event, as the World Hub webhook hands it on. `month` 0 is the $1 month. */
function event(user: string, month: number, more: Record<string, unknown> = {}) {
  const first = `1000${user.slice(-4)}0`;
  const at = START + month * 30 * DAY;
  return {
    id: `evt-${user.slice(-4)}-${month}`,
    type: month === 0 ? 'INITIAL_PURCHASE' : 'RENEWAL',
    period_type: month === 0 ? 'INTRO' : 'NORMAL',
    app_user_id: user,
    product_id: PRODUCT,
    transaction_id: month === 0 ? first : `1000${user.slice(-4)}${month}`,
    original_transaction_id: first,
    store: 'APP_STORE',
    environment: 'PRODUCTION',
    price: month === 0 ? '0.99' : '19.87',
    purchased_at_ms: String(at),
    expiration_at_ms: String(at + 30 * DAY),
    ...more,
  };
}
/** The store delivers one event, on a day of its own unless the test says it is still the same day. */
const settle = (s: PromoStory, e: object, sameDay = false) =>
  JSON.parse(
    s.play(`${sameDay ? '' : 'UPDATE switches SET day = day + 1;'}
      SELECT fn_iap_settle_event($e$${JSON.stringify(e)}$e$::jsonb);`)
  );
const refund = (user: string, month: number, more: Record<string, unknown> = {}) =>
  event(user, month, {
    id: `refund-${user.slice(-4)}-${month}`,
    type: 'CANCELLATION',
    cancel_reason: 'CUSTOMER_SUPPORT',
    price: '-19.87',
    ...more,
  });
const refundReversed = (user: string, month: number) =>
  event(user, month, {
    id: `back-${user.slice(-4)}-${month}`,
    type: 'REFUND_REVERSED',
    price: '0',
  });
const joinClub = (s: PromoStory, user: string) =>
  s.play(
    `INSERT INTO club_members(club_id, user_id) VALUES ('c1000000-0000-4000-8000-000000000001', '${user}');`
  );
/** The website's daily retry: the row's own ids, as vipRenewalChipRedrive.mjs sends them. */
const dailyRetry = (s: PromoStory, user: string) =>
  s.play(`UPDATE switches SET day = day + 1;
    SELECT COALESCE(jsonb_agg(fn_sp_vip_renewal_promo_award(user_id, stripe_subscription_id, stripe_invoice_id, amount_paid_cents, paid_at)), '[]')
      FROM vip_renewal_promo_awards WHERE user_id = '${user}' AND reversed_at IS NULL
       AND status IN ('failed', 'frozen', 'no_union_club', 'chip_dumping_disqualified');`);
const alerts = (s: PromoStory, user: string) =>
  s.play(
    `SELECT COALESCE(string_agg(source, ',' ORDER BY source), '') FROM financial_alerts WHERE NOT resolved AND context ->> 'user_id' = '${user}';`
  );
const membership = (s: PromoStory, user: string) =>
  JSON.parse(
    s.play(`SELECT COALESCE((SELECT jsonb_build_object('sub', stripe_subscription_id, 'status', status,
    'start', round(extract(epoch FROM current_period_start) * 1000), 'end', round(extract(epoch FROM current_period_end) * 1000))
    FROM vip_subscriptions WHERE user_id = '${user}'), 'null');`)
  );

/** What the player holds: Diamonds and the class they were issued under, promo chips, purchase lots. */
const holds = (s: PromoStory, user: string) =>
  JSON.parse(
    s.play(`SELECT jsonb_build_object(
      'vip', (SELECT is_vip FROM profiles WHERE id = '${user}'),
      'diamonds', (SELECT diamonds FROM profiles WHERE id = '${user}'),
      'restricted', (SELECT COALESCE(sum(amount), 0) FROM diamond_transactions WHERE user_id = '${user}' AND issuance_class = 'promotional'),
      'chips', (SELECT COALESCE(sum(amount), 0) FROM promo_payments WHERE user_id = '${user}'),
      'lots', (SELECT count(*) FROM diamond_purchase_lots WHERE user_id = '${user}'));`)
  );
const months = (n: number) => ({
  vip: true,
  diamonds: 500 * n,
  restricted: 500 * n,
  chips: 25 * n,
  lots: 0,
});
const incidents = (s: PromoStory, user: string) =>
  s.play(`SELECT string_agg(rule, ',') FROM incidents WHERE user_id = '${user}';`);

describe('before the migration', () => {
  let s: PromoStory;
  beforeAll(() => (s = production(true)), 120_000);
  afterAll(() => s?.stop());

  it("is production's own code", () => {
    const md5 = (name: string) =>
      s.play(`SELECT md5(pg_get_functiondef(oid)) FROM pg_proc WHERE proname = '${name}';`);
    expect(md5('fn_sp_vip_signup_promo_award')).toBe('56469cca701e5c830d08a5db2889e1b2');
    expect(md5('fn_sp_vip_renewal_promo_award')).toBe('03f07683a35584dd60a7188562702a14');
    expect(md5('fn_sp_vip_promo_payment_reversed')).toBe('208b6c040885a1b6e2d88054d0813af8');
    expect(md5('vip_bind_paid_invoice_term')).toBe('6f771b5c16ff0e6c4a5dbad11dc9d8c4');
    expect(md5('fn_iap_settle_event')).toBe('9cad271a4730cb9924c9e2be31f2e4da');
  });

  it('the fault: a store month gave the membership and none of what it promised', () => {
    const user = player(s);
    expect(settle(s, event(user, 0))).toMatchObject({ success: true, kind: 'vip' });
    settle(s, event(user, 1));
    expect(holds(s, user)).toEqual({ ...months(0), vip: true });
  });
});

describe('after the migration', () => {
  let s: PromoStory;
  beforeAll(() => {
    s = production(false);
    s.migrate(MIGRATION);
    carryForward(s, MIGRATION);
  }, 120_000);
  afterAll(() => s?.stop());

  it('sells nothing by itself: with no product row a store VIP event is still unknown', () => {
    const user = player(s);
    expect(settle(s, event(user, 0))).toMatchObject({ success: false, error: 'unknown_product' });
    expect(holds(s, user)).toEqual({ ...months(0), vip: false });
    sell(s);
  });

  it('the first month and each renewal give 500 restricted Diamonds and 25 promo chips', () => {
    const user = player(s);
    expect(settle(s, event(user, 0))).toMatchObject({
      success: true,
      award: { kind: 'signup', diamonds: 500, chips_status: 'granted' },
    });
    expect(holds(s, user)).toEqual(months(1));
    expect(settle(s, event(user, 1))).toMatchObject({
      success: true,
      award: { kind: 'renewal', status: 'awarded', diamonds: 500, amount: 25 },
    });
    settle(s, event(user, 2));
    expect(holds(s, user)).toEqual(months(3));
    expect(
      s.play(`SELECT string_agg(kind || ' ' || (period_end - period_start), ', ' ORDER BY period_start)
        FROM vip_paid_invoice_terms WHERE user_id = '${user}';`)
    ).toBe('signup 30 days, renewal 30 days, renewal 30 days');
  });

  it('once only: a repeated event, and the same payment under a new event id, give nothing more', () => {
    const user = player(s);
    for (const month of [0, 1]) {
      settle(s, event(user, month));
      expect(settle(s, event(user, month)).duplicate).toBe(true);
      expect(
        settle(s, event(user, month, { id: `again-${user.slice(-4)}-${month}` })).success
      ).toBe(true);
    }
    expect(holds(s, user)).toEqual(months(2));
  });

  it('the first month is once per player, whichever door sold it', () => {
    const user = player(s);
    s.play(`INSERT INTO vip_subscriptions(user_id, stripe_subscription_id, tier, status, price_usd, current_period_start, current_period_end)
        VALUES ('${user}', 'sub_web', 'monthly', 'active', 20, now() - interval '1 day', now() + interval '29 days');
      SELECT fn_sp_vip_signup_promo_award('${user}', 'sub_web', 'in_web', 100, now());`);
    expect(holds(s, user)).toMatchObject({ diamonds: 500, chips: 25 });
    expect(settle(s, event(user, 0))).toMatchObject({
      success: true,
      award: { status: 'already_qualified' },
    });
    expect(holds(s, user)).toEqual(months(1));
    // Their live card membership is left alone, and a full month paid to the store still counts.
    settle(s, event(user, 1));
    expect(holds(s, user)).toEqual(months(2));
    expect(
      s.play(`SELECT stripe_subscription_id FROM vip_subscriptions WHERE user_id = '${user}';`)
    ).toBe('sub_web');
  });

  it('a returning player who pays full price at once gets a renewal', () => {
    const user = player(s);
    settle(s, event(user, 0, { period_type: 'NORMAL', price: '20' }));
    expect(holds(s, user)).toEqual(months(1));
    expect(s.play(`SELECT count(*) FROM vip_signup_promo_awards WHERE user_id = '${user}';`)).toBe(
      '0'
    );
  });

  it('Google Play names the base plan too, and is the same product', () => {
    const user = player(s);
    settle(
      s,
      event(user, 0, {
        product_id: `${PRODUCT}:p1m`,
        store: 'PLAY_STORE',
        transaction_id: `GPA.3300-${user.slice(-4)}`,
        original_transaction_id: `GPA.3300-${user.slice(-4)}`,
      })
    );
    settle(
      s,
      event(user, 1, {
        product_id: `${PRODUCT}:p1m`,
        store: 'PLAY_STORE',
        transaction_id: `GPA.3300-${user.slice(-4)}..0`,
        original_transaction_id: `GPA.3300-${user.slice(-4)}`,
      })
    );
    expect(holds(s, user)).toEqual(months(2));
  });

  it.each([
    ['a free trial', { period_type: 'TRIAL', price: '0' }],
    ['a store sandbox', { environment: 'SANDBOX' }],
    ['a month that cost nothing', { price: '0' }],
    ['a plan change', { type: 'PRODUCT_CHANGE' }],
    ['a renewal switched back on', { type: 'UNCANCELLATION' }],
  ])('%s gives the membership and no award', (_what, more) => {
    const user = player(s);
    expect(settle(s, event(user, 0, more)).award.status).toBe('not_a_paid_month');
    expect(holds(s, user)).toEqual({ ...months(0), vip: true });
    expect(incidents(s, user)).not.toContain('IAP:vip_month_not_awarded');
  });

  it('a paid month that fits no rule is filed, never dropped', () => {
    const user = player(s);
    settle(s, event(user, 0, { period_type: 'PREPAID' }));
    expect(incidents(s, user)).toBe('IAP:vip_month_not_awarded');
  });

  it('in a break the event stays open and is paid when the store sends it again', () => {
    const user = player(s);
    settle(s, event(user, 0));
    s.play('UPDATE switches SET frozen = true;');
    expect(settle(s, event(user, 1))).toMatchObject({ success: false, error: 'frozen' });
    expect(holds(s, user)).toEqual(months(1));
    s.play('UPDATE switches SET frozen = false;');
    expect(settle(s, event(user, 1)).success).toBe(true);
    expect(holds(s, user)).toEqual(months(2));
  });

  it('Diamonds that could not be given keep the membership and are given on the next delivery', () => {
    const user = player(s);
    s.play('UPDATE switches SET mint_refused = true;');
    expect(settle(s, event(user, 0))).toMatchObject({ success: false, error: 'vip_award_failed' });
    expect(holds(s, user)).toMatchObject({ vip: true, diamonds: 0 });
    s.play('UPDATE switches SET mint_refused = false;');
    expect(settle(s, event(user, 0)).success).toBe(true);
    expect(holds(s, user)).toEqual(months(1));
  });

  it("the daily retry pays a renewal whose chips waited, by the website's own call", () => {
    const user = player(s, false);
    settle(s, event(user, 1));
    expect(holds(s, user)).toEqual({ ...months(1), chips: 0 });
    s.play(
      `INSERT INTO club_members(club_id, user_id) VALUES ('c1000000-0000-4000-8000-000000000001', '${user}');`
    );
    const retry = `SELECT fn_sp_vip_renewal_promo_award(user_id, stripe_subscription_id, stripe_invoice_id, amount_paid_cents, paid_at)
      FROM vip_renewal_promo_awards WHERE user_id = '${user}';`;
    expect(JSON.parse(s.play(retry))).toMatchObject({ success: true, status: 'awarded' });
    expect(JSON.parse(s.play(retry))).toMatchObject({ status: 'already_awarded' });
    expect(holds(s, user)).toEqual(months(1));
  });

  it('a refund holds what is still owed, as a refunded card payment does', () => {
    const user = player(s, false);
    settle(s, event(user, 1));
    const refund = event(user, 1, {
      id: `refund-${user.slice(-4)}`,
      type: 'CANCELLATION',
      cancel_reason: 'CUSTOMER_SUPPORT',
      price: '-19.87',
    });
    expect(settle(s, refund)).toMatchObject({ success: true, refund_held: true });
    s.play(
      `INSERT INTO club_members(club_id, user_id) VALUES ('c1000000-0000-4000-8000-000000000001', '${user}');`
    );
    expect(
      JSON.parse(
        s.play(`SELECT fn_sp_vip_renewal_promo_award(user_id, stripe_subscription_id, stripe_invoice_id, amount_paid_cents, paid_at)
          FROM vip_renewal_promo_awards WHERE user_id = '${user}';`)
      )
    ).toMatchObject({ success: false, status: 'payment_reversed' });
    expect(holds(s, user)).toMatchObject({ chips: 0 });
  });

  it('a refund that arrives before its purchase is remembered, for the first month and for a renewal', () => {
    const user = player(s);
    settle(s, refund(user, 0));
    expect(settle(s, event(user, 0))).toMatchObject({
      success: true,
      award: { status: 'payment_reversed' },
    });
    settle(s, refund(user, 1));
    expect(settle(s, event(user, 1))).toMatchObject({
      success: true,
      award: { status: 'payment_reversed' },
    });
    expect(holds(s, user)).toEqual({ ...months(0), vip: true });
    expect(incidents(s, user)).not.toContain('IAP:vip_month_not_awarded');
    // Nobody can ask the award doors for it either.
    expect(
      JSON.parse(
        s.play(`SELECT fn_sp_vip_renewal_promo_award('${user}', 'iap:${event(user, 1).original_transaction_id}',
      'iap:${event(user, 1).transaction_id}', 2000, to_timestamp(${event(user, 1).purchased_at_ms} / 1000.0));`)
      ).status
    ).toBe('payment_reversed');
    settle(s, event(user, 2));
    expect(holds(s, user)).toEqual(months(1));
  });

  it('a refund the store takes back ends the hold, and what it held back is given', () => {
    const user = player(s, false);
    settle(s, event(user, 1));
    settle(s, refund(user, 1));
    joinClub(s, user);
    expect(dailyRetry(s, user)).toBe('[]');
    expect(alerts(s, user)).toBe('vip_promo_reversal');
    expect(settle(s, refundReversed(user, 1))).toMatchObject({
      success: true,
      refund_lifted: true,
      award: { status: 'awarded' },
    });
    expect(holds(s, user)).toEqual(months(1));
    expect(alerts(s, user)).toBe('');
    expect(settle(s, refundReversed(user, 1)).duplicate).toBe(true);
    // Refund first, taken back, and only then the purchase: it is a paid month.
    settle(s, refund(user, 2));
    settle(s, refundReversed(user, 2));
    settle(s, event(user, 2));
    expect(holds(s, user)).toEqual(months(2));
    // Refunded again after that, it is held again.
    settle(s, refund(user, 2, { id: `again-${user}` }));
    expect(alerts(s, user)).toBe('vip_promo_reversal');
  });

  it('a card refund still never comes back', () => {
    const user = player(s);
    const undo = (event: string) =>
      s.play(`SELECT fn_sp_vip_promo_payment_reversed('in_9', 'sub_9', '${event}', 'ch_9');`);
    s.play(`INSERT INTO vip_subscriptions(user_id, stripe_subscription_id, tier, status, price_usd, current_period_start, current_period_end)
      VALUES ('${user}', 'sub_9', 'monthly', 'active', 20, now() - interval '1 day', now() + interval '29 days');`);
    undo('charge.refunded');
    undo('charge.dispute.closed:won');
    expect(alerts(s, user)).toBe('vip_promo_reversal');
    expect(() => undo('store.refund_reversed')).toThrow(/Invalid VIP reversal/);
  });

  it('an event sent again for its award leaves the membership as later events made it', () => {
    const user = player(s);
    settle(s, event(user, 0));
    s.play('UPDATE switches SET frozen = true;');
    settle(s, event(user, 1));
    s.play('UPDATE switches SET frozen = false;');
    settle(s, event(user, 2));
    settle(s, event(user, 2, { id: `end-${user}`, type: 'EXPIRATION' }));
    const after = membership(s, user);
    expect(after).toMatchObject({ status: 'canceled', start: START + 60 * DAY });
    expect(settle(s, event(user, 1))).toMatchObject({
      success: true,
      tier: 'monthly',
      award: { status: 'awarded' },
    });
    expect(membership(s, user)).toEqual(after);
    expect(holds(s, user)).toEqual(months(3));
  });

  it('an event that arrives for the first time after a later one does not put the membership back either', () => {
    const user = player(s);
    settle(s, event(user, 0));
    settle(s, event(user, 2));
    const after = membership(s, user);
    expect(settle(s, event(user, 1))).toMatchObject({
      success: true,
      award: { status: 'awarded' },
    });
    expect(membership(s, user)).toEqual(after);
    settle(s, event(user, 3));
    expect(membership(s, user)).toMatchObject({ status: 'active', start: START + 90 * DAY });
    expect(holds(s, user)).toEqual(months(4));
  });

  it('a second paid month on one Chicago day waits for the daily retry, and alarms nobody', () => {
    const user = player(s);
    settle(s, event(user, 1));
    expect(settle(s, event(user, 2), true)).toMatchObject({
      success: true,
      award: { status: 'daily_limit' },
    });
    expect(holds(s, user)).toEqual(months(1));
    expect([alerts(s, user), incidents(s, user)]).toEqual(['', '']);
    expect(JSON.parse(dailyRetry(s, user))).toMatchObject([
      { success: true, status: 'awarded', diamonds: 500 },
    ]);
    expect(holds(s, user)).toEqual(months(2));
  });

  it('a subscription the store moves to another account moves with it, and each month pays once', () => {
    const first = player(s);
    const second = player(s);
    settle(s, event(first, 0));
    const before = s.play(
      `SELECT is_vip || ' ' || vip_expires_at FROM profiles WHERE id = '${first}';`
    );
    const moved = { ...event(first, 1), app_user_id: second };
    expect(settle(s, moved)).toMatchObject({
      success: true,
      moved_from_another_account: true,
      award: { status: 'awarded' },
    });
    expect(membership(s, second)).toMatchObject({
      sub: `iap:${moved.original_transaction_id}`,
      status: 'active',
    });
    expect(membership(s, first)).toMatchObject({ sub: null, status: 'canceled' });
    expect(
      s.play(`SELECT is_vip || ' ' || vip_expires_at FROM profiles WHERE id = '${first}';`)
    ).toBe(before);
    expect([holds(s, first), holds(s, second)]).toEqual([months(1), months(1)]);
    // The same payment named for the new account is already given.
    for (const month of [0, 1])
      expect(
        settle(s, { ...event(first, month), id: `restore-${second}-${month}`, app_user_id: second })
          .success
      ).toBe(true);
    // An old event of the first account does not take it back.
    settle(s, event(first, 0, { id: `late-${first}` }));
    expect(membership(s, second)).toMatchObject({
      sub: `iap:${moved.original_transaction_id}`,
      status: 'active',
      start: START + 30 * DAY,
    });
    expect([holds(s, first).diamonds, holds(s, second).diamonds]).toEqual([500, 500]);
  });

  it('a store payment cannot borrow a card subscription, nor a card payment a store one', () => {
    const user = player(s);
    s.play(`INSERT INTO vip_subscriptions(user_id, stripe_subscription_id, tier, status, price_usd, current_period_start, current_period_end)
      VALUES ('${user}', 'iap:66', 'monthly', 'active', 20, now() - interval '1 day', now() + interval '29 days');`);
    const ask = (fn: string, sub: string, pay: string, cents: number) =>
      JSON.parse(s.play(`SELECT ${fn}('${user}', '${sub}', '${pay}', ${cents}, now());`)).status;
    for (const [sub, pay] of [
      ['iap:66', 'in_67'],
      ['sub_66', 'iap:67'],
    ]) {
      expect(ask('fn_sp_vip_signup_promo_award', sub, pay, 100), `${sub} ${pay}`).toBe(
        'invalid_request'
      );
      expect(ask('fn_sp_vip_renewal_promo_award', sub, pay, 2000), `${sub} ${pay}`).toBe(
        'invalid_request'
      );
    }
    for (const ids of [
      "'in_67', 'iap:66', 'charge.refunded', 'ch_67'",
      "'iap:67', 'iap:66', 'charge.refunded', 'ch_67'",
    ])
      expect(() => s.play(`SELECT fn_sp_vip_promo_payment_reversed(${ids});`)).toThrow(
        /Invalid VIP reversal/
      );
    expect(holds(s, user)).toMatchObject({ diamonds: 0, chips: 0 });
  });

  it('switching renewal off is not a refund', () => {
    const user = player(s);
    settle(s, event(user, 0));
    const off = event(user, 0, {
      id: `off-${user.slice(-4)}`,
      type: 'CANCELLATION',
      cancel_reason: 'UNSUBSCRIBE',
    });
    expect(settle(s, off).refund_held).toBeUndefined();
    expect(
      s.play(`SELECT reversed_at IS NULL FROM vip_signup_promo_awards WHERE user_id = '${user}';`)
    ).toBe('t');
  });

  it('an award asked for without a store payment is refused, and a card payment is judged as before', () => {
    const user = player(s);
    s.play(`INSERT INTO vip_subscriptions(user_id, stripe_subscription_id, tier, status, price_usd, current_period_start, current_period_end)
      VALUES ('${user}', 'iap:77', 'monthly', 'active', 20, now() - interval '1 day', now() + interval '29 days');`);
    const ask = (fn: string, sub: string, pay: string, cents: number) =>
      JSON.parse(s.play(`SELECT ${fn}('${user}', '${sub}', '${pay}', ${cents}, now());`)).status;
    expect(ask('fn_sp_vip_signup_promo_award', 'iap:77', 'iap:78', 100)).toBe(
      'subscription_mismatch'
    );
    expect(ask('fn_sp_vip_renewal_promo_award', 'iap:77', 'iap:78', 2000)).toBe(
      'subscription_mismatch'
    );
    expect(ask('fn_sp_vip_renewal_promo_award', 'sub_none', 'in_none', 2000)).toBe(
      'subscription_mismatch'
    );
    s.play(
      `UPDATE vip_subscriptions SET stripe_subscription_id = 'sub_card' WHERE user_id = '${user}';`
    );
    expect(ask('fn_sp_vip_renewal_promo_award', 'sub_card', 'in_card', 2000)).toBe('awarded');
  });
});
