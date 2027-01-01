/**
 * LAW: PURCHASED DIAMONDS WIN REGULAR CHIPS, EVERY OTHER DIAMOND WINS PROMO CHIPS.
 *
 * Dan, 2026-12-30: "Diamonds that are bought from the diamond store, and used for diamond spins,
 * should payout in 'unrestricted chips' not promo chips." A spin that mixes the two was decided by
 * the larger share until Ruling 27 (2026-12-31) replaced that: each kind wins its own chips, in the
 * share it paid. tests/chips-follow-the-diamonds-that-paid.law.test.ts plays whole spins under it;
 * this file holds the promo chips of each kind and the three VIP grants.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chipsFollowDiamonds, payPrize } from './helpers/chipsFollowDiamonds';
import { promoRulesToday } from './helpers/promoRulesToday';
import type { PromoStory } from './helpers/promoStory';

let s: PromoStory;
const jsonRow = (sql: string) => JSON.parse(s.play(sql).trim().split('\n').at(-1)!);

beforeAll(() => {
  s = promoRulesToday();
  s.migrate('_promo_cashouts_wait_for_the_owner_and_the_last_chip_stays.sql');
  s.play(`
    create table if not exists public.diamond_purchase_lots (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null,
      purchase_id uuid,
      issued integer not null default 0,
      consumed integer not null default 0,
      refunded integer not null default 0,
      frozen_at timestamptz,
      settled_at timestamptz,
      created_at timestamptz not null default now(),
      arena_reserved bigint not null default 0
    );
    create table if not exists public.diamond_transactions (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null,
      amount bigint not null,
      transaction_type text,
      type text,
      description text,
      balance_after bigint,
      metadata jsonb default '{}'::jsonb,
      reference_id text,
      created_at timestamptz not null default now(),
      counterparty text,
      issuance_class text
    );
    create table if not exists public.diamond_bonus_spin_tickets (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null,
      funded_at timestamptz
    );
    create table if not exists public.ca_mint_ledger (
      op_id text primary key,
      action text,
      asset text,
      holder_type text,
      holder_id uuid,
      amount bigint
    );
    create table if not exists public.wheel_spins (
      id uuid primary key default gen_random_uuid(),
      club_id uuid,
      user_id uuid,
      purchased_diamonds_used bigint not null default 0,
      free_diamonds_used bigint not null default 0,
      payout_unrestricted boolean not null default false
    );
    create table if not exists public.wheel_bonus_awards (
      id uuid primary key default gen_random_uuid(),
      spin_id uuid not null references public.wheel_spins(id)
    );
    alter table public.profiles add column if not exists diamonds bigint not null default 0;
    alter table public.profiles add column if not exists diamond_balance bigint not null default 0;
    alter table public.profiles add column if not exists updated_at timestamptz default now();
    alter table public.chip_ledger add column if not exists correlation_id uuid;
    alter table public.chip_ledger add column if not exists from_label text;
    alter table public.chip_ledger add column if not exists idempotency_key text;
  `);
  s.play(chipsFollowDiamonds());

  s.play(`
    drop trigger if exists trg_ca_promo_play_through_on_ledger on public.chip_ledger;
    create trigger trg_ca_promo_play_through_on_ledger
      after insert on public.chip_ledger
      for each row
      when (NEW.category in ('promo_send','wheel_prize','plinko_prize','crash_prize','mines_prize','crossing_prize'))
      execute function public.fn_ca_promo_play_through_on_ledger();
  `);
}, 240_000);

afterAll(() => s?.stop());

describe('Purchased vs Free Diamond Spin Payout Differentiation', () => {
  it('1. 100% purchased diamonds consume purchase lots and pay unrestricted chips (zero promo grant)', () => {
    s.play(`
      select l_new('dia_bought');
      update public.profiles set diamonds = 100, diamond_balance = 100 where id = lu('dia_bought');
      insert into public.diamond_purchase_lots(user_id, issued, consumed, refunded, arena_reserved)
        values (lu('dia_bought'), 100, 0, 0, 0);
    `);

    const preview = jsonRow(`
      select d_as('dia_bought');
      select public.fn_ca_my_diamond_spin_funding_preview(100)::text;
    `);
    expect(preview).toMatchObject({
      total_diamonds: 100,
      purchased_diamonds: 100,
      free_diamonds: 0,
      purchased_used: 100,
      free_used: 0,
      payout_unrestricted: true,
    });

    const deduct = jsonRow(`
      select set_config('lab.role', 'service_role', false);
      select public.deduct_diamonds(lu('dia_bought'), 100::bigint, 'Spin', 'wheel_spin', 'wheel_spin', '{}'::jsonb, 'ref:bought:1', 0)::text;
    `);
    expect(deduct).toMatchObject({
      success: true,
      purchased_consumed: 100,
      free_consumed: 0,
    });

    s.play(payPrize('dia_bought', 'prize:dia_bought', 25, 100, 0));
    expect(
      s.play(
        `select count(*) from public.ca_promo_play_through_grants where user_id = lu('dia_bought');`
      )
    ).toBe('0');
    expect(s.wallet('dia_bought')).toMatchObject({ wallet: 25, cashable: 25, promo: 0, owed: 0 });
  });

  it('2. 100% free/earned diamonds pay promo chips (creates wheel_prize promo grant with 4x play-through)', () => {
    s.play(`
      select l_new('dia_free');
      update public.profiles set diamonds = 100, diamond_balance = 100 where id = lu('dia_free');
    `);

    const preview = jsonRow(`
      select d_as('dia_free');
      select public.fn_ca_my_diamond_spin_funding_preview(100)::text;
    `);
    expect(preview).toMatchObject({
      purchased_diamonds: 0,
      free_diamonds: 100,
      purchased_used: 0,
      free_used: 100,
      payout_unrestricted: false,
    });

    const deduct = jsonRow(`
      select set_config('lab.role', 'service_role', false);
      select public.deduct_diamonds(lu('dia_free'), 100::bigint, 'Spin', 'wheel_spin', 'wheel_spin', '{}'::jsonb, 'ref:free:1', 0)::text;
    `);
    expect(deduct).toMatchObject({
      success: true,
      purchased_consumed: 0,
      free_consumed: 100,
    });

    s.play(payPrize('dia_free', 'prize:dia_free', 25, 0, 100));
    expect(
      s.play(
        `select count(*) from public.ca_promo_play_through_grants where user_id = lu('dia_free') and source_kind = 'wheel_prize';`
      )
    ).toBe('1');
    expect(s.wallet('dia_free')).toMatchObject({ wallet: 25, promo: 25, owed: 100 });
  });

  it.each([
    ['mix_bought', 60, 40, 10],
    ['mix_free', 40, 60, 15],
    ['mix_tie', 50, 50, 12.5],
    ['mix_one', 1, 99, 24.75],
  ])(
    '3. a mixed spin pays each kind in its own share: %s, %i purchased and %i reward',
    (who, purchased, reward, promo) => {
      s.play(`
        select l_new('${who}');
        update public.profiles set diamonds = 100, diamond_balance = 100 where id = lu('${who}');
        insert into public.diamond_purchase_lots(user_id, issued) values (lu('${who}'), ${purchased});
      `);
      expect(
        jsonRow(
          `select d_as('${who}'); select public.fn_ca_my_diamond_spin_funding_preview(100)::text;`
        )
      ).toMatchObject({
        purchased_used: purchased,
        free_used: reward,
        // True only when every chip is regular, so an older page never promises more.
        payout_unrestricted: false,
      });
      expect(
        jsonRow(`
          select set_config('lab.role', 'service_role', false);
          select public.deduct_diamonds(lu('${who}'), 100::bigint, 'Spin', 'wheel_spin', 'wheel_spin', '{}'::jsonb, 'ref:${who}', 0)::text;`)
      ).toMatchObject({ purchased_consumed: purchased, free_consumed: reward });
      s.play(payPrize(who, `prize:${who}`, 25, purchased, reward));
      expect(s.wallet(who)).toMatchObject({ wallet: 25, promo, owed: promo * 4 });
    }
  );

  it('4. anti-spoofing: a game prize the paying function did not split is restricted in full', () => {
    s.play(`
      select l_new('spoof_try');
      select l_led('spoof_try', 'promo_wallet', cl(), 'player_wallet', lu('spoof_try'), 'plinko_prize', 15);
      update public.club_members set chip_balance = chip_balance + 15 where club_id = cl() and user_id = lu('spoof_try');
    `);
    expect(
      s.play(
        `select count(*) from public.ca_promo_play_through_grants where user_id = lu('spoof_try') and source_kind = 'other_promo';`
      )
    ).toBe('1');
    expect(s.wallet('spoof_try')).toMatchObject({ wallet: 15, promo: 15, owed: 60 });
  });

  it('6. gifted / received diamonds and 3-card won diamonds have no purchase lot and always pay PROMO chips', () => {
    s.play(`
      select l_new('gift_recipient');
      update public.profiles set diamonds = 200, diamond_balance = 200 where id = lu('gift_recipient');
    `);
    const preview = jsonRow(`
      select d_as('gift_recipient');
      select public.fn_ca_my_diamond_spin_funding_preview(100)::text;
    `);
    expect(preview).toMatchObject({
      purchased_diamonds: 0,
      purchased_used: 0,
      free_used: 100,
      payout_unrestricted: false,
    });
    const deduct = jsonRow(`
      select public.deduct_diamonds(
        lu('gift_recipient'),
        100::bigint,
        'Spin with gifted diamonds',
        'wheel_spin',
        'wheel_spin',
        '{"origin":"diamond_gift_received"}'::jsonb,
        'ref:gift:1',
        0
      )::text;
    `);
    expect(deduct.purchased_consumed).toBe(0);
    expect(deduct.free_consumed).toBe(100);
  });
});

/**
 * Dan, 2026-12-31: "Yes diamons purchased should deliver regular unrestricted chips. but diamonds
 * received in a $1 vip or vip renewal are restricted".
 *
 * The three grants are production's own functions. The two issuers they call (fn_ca_mint and
 * award_diamonds_v2) are stand-ins that credit the wallet and journal it as promotional.
 */
describe('VIP Diamonds are restricted, purchased Diamonds are not', () => {
  const GRANTS = readFileSync(
    resolve(process.cwd(), 'tests/fixtures/promo-scenarios/vip-diamond-grants-2026-12-31.sql'),
    'utf8'
  );
  const sub = (who: string) => `sub_${who}`;
  const grant: Record<string, (who: string) => string> = {
    'the $1 first month': (who) => `
      insert into vip_subscriptions(user_id, stripe_subscription_id, tier, status, price_usd)
        values (lu('${who}'), '${sub(who)}', 'monthly', 'active', 20);
      select fn_sp_vip_signup_promo_award(lu('${who}'), '${sub(who)}', 'in_${who}', 100, now());`,
    'a VIP renewal': (who) => `
      insert into vip_subscriptions(user_id, stripe_subscription_id, tier, status, price_usd)
        values (lu('${who}'), '${sub(who)}', 'monthly', 'active', 20);
      select fn_sp_vip_renewal_promo_award(lu('${who}'), '${sub(who)}', 'in_${who}', 2000, now());`,
    'the lifetime month': (who) => `
      update profiles set is_vip = true, vip_tier = 'lifetime', lifetime_vip_since = now() - interval '90 days'
        where id = lu('${who}');
      select grant_lifetime_vip_monthly_diamonds(lu('${who}'),
        date_trunc('month', now() at time zone 'America/Chicago')::date);`,
  };
  const diamonds = (who: string) =>
    Number(s.play(`select diamonds from profiles where id = lu('${who}');`));
  const lots = (who: string) =>
    Number(s.play(`select count(*) from diamond_purchase_lots where user_id = lu('${who}');`));
  const buy = (who: string, amount: number) =>
    s.play(`
      update profiles set diamonds = coalesce(diamonds, 0) + ${amount} where id = lu('${who}');
      insert into diamond_purchase_lots(user_id, purchase_id, issued)
        values (lu('${who}'), gen_random_uuid(), ${amount});`);
  let spins = 0;
  /** A spin of `price` Diamonds that wins `chips`, paid as fn_wheel_spin_v7_core decides it. */
  const spin = (who: string, price: number, chips = 5) => {
    spins += 1;
    const paid = jsonRow(`
      select set_config('lab.role', 'service_role', false);
      select deduct_diamonds(lu('${who}'), ${price}::bigint, 'Spin', 'wheel_spin', 'wheel_spin',
        '{}'::jsonb, 'ref:vip:${spins}', 0)::text;`);
    expect(paid.success).toBe(true);
    const promoBefore = s.wallet(who).promo;
    s.play(payPrize(who, `prize:vip:${spins}`, chips, paid.purchased_consumed, paid.free_consumed));
    return { purchased: paid.purchased_consumed, promo: s.wallet(who).promo - promoBefore };
  };

  beforeAll(() => {
    s.play(`
      create schema if not exists smarter_private;
      alter table profiles add column if not exists is_vip boolean, add column if not exists vip_tier text,
        add column if not exists is_horse boolean default false, add column if not exists lifetime_vip_since timestamptz;
      create table vip_subscriptions(user_id uuid primary key, stripe_subscription_id text, tier text, status text, price_usd numeric);
      create table vip_signup_promo_awards(user_id uuid primary key, stripe_subscription_id text, stripe_invoice_id text unique,
        amount_paid_cents int, paid_at timestamptz, diamonds_status text not null default 'pending', diamonds_detail jsonb,
        chips_status text not null default 'pending', chips_detail jsonb, reversed_at timestamptz, updated_at timestamptz);
      create table vip_renewal_promo_awards(stripe_invoice_id text primary key, user_id uuid, stripe_subscription_id text,
        amount_paid_cents int, paid_at timestamptz, op_id uuid, status text not null default 'pending', diamonds int not null default 0,
        chips numeric not null default 25, stipend_reference_id text, club_id uuid, transaction_id uuid, last_error text,
        reversed_at timestamptz, awarded_at timestamptz, updated_at timestamptz);
      create table vip_paid_invoice_terms(stripe_invoice_id text, user_id uuid, stripe_subscription_id text, paid_at timestamptz, kind text, charge_id text);
      create table lifetime_vip_diamond_lots(id uuid primary key default gen_random_uuid(), user_id uuid, grant_month date,
        granted_amount int default 2000, remaining_amount int default 2000, status text, issued_at timestamptz, expires_at timestamptz,
        mint_op_id text, mint_transaction_id uuid, updated_at timestamptz);
      create table if not exists financial_alerts(id uuid default gen_random_uuid(), severity text, source text, message text,
        context jsonb default '{}', resolved boolean default false, resolved_at timestamptz, resolution text, created_at timestamptz default now());
      alter table financial_alerts add column if not exists resolved_at timestamptz, add column if not exists resolution text;
      create or replace function fn_club_membership_lock(uuid) returns void language sql as '';
      create or replace function fn_platform_frozen() returns boolean language sql as 'select false';
      create or replace function fn_entry_purchases_frozen() returns boolean language sql as 'select false';
      create or replace function smarter_private.bankroll_challenge_has_chip_dumping(uuid) returns boolean language sql as 'select false';
      create or replace function fn_sp_vip_signup_promo_claim_chips(uuid) returns jsonb language sql as $$select '{"success":false}'::jsonb$$;
      create or replace function test_issue(p_user uuid, p_amount numeric, p_type text, p_ref text, p_class text, p_meta jsonb)
        returns void language sql as $$
        update profiles set diamonds = coalesce(diamonds, 0) + p_amount where id = p_user;
        insert into diamond_transactions(user_id, amount, transaction_type, type, metadata, reference_id, issuance_class)
          values (p_user, p_amount, p_type, p_type, p_meta, p_ref, p_class); $$;
      create or replace function fn_ca_mint(p_asset text, p_destination text, p_target_id uuid, p_amount numeric, p_reason text, p_op_id text, p_class text)
        returns jsonb language sql as $$select test_issue(p_target_id, p_amount, 'mint', p_op_id, p_class, '{}'); select '{"ok":true}'::jsonb$$;
      create or replace function award_diamonds_v2(p_user_id uuid, p_action_key text, p_reference_id text, p_other text, p_metadata jsonb)
        returns jsonb language sql as $$select test_issue(p_user_id, 500, p_action_key, p_reference_id, 'promotional', p_metadata); select '{"success":true}'::jsonb$$;
      ${GRANTS}
    `);
  });

  it("runs production's own grants", () => {
    const md5 = (name: string) =>
      s.play(`select md5(pg_get_functiondef(oid)) from pg_proc where proname = '${name}';`);
    expect(md5('fn_sp_vip_signup_promo_award')).toBe('56469cca701e5c830d08a5db2889e1b2');
    expect(md5('fn_sp_vip_renewal_promo_award')).toBe('03f07683a35584dd60a7188562702a14');
    expect(md5('grant_lifetime_vip_monthly_diamonds')).toBe('124c7ecdf62141769248c556b5af8f3b');
  });

  it.each([
    ['the $1 first month', 'vipdollar', 500],
    ['a VIP renewal', 'viprenewal', 500],
    ['the lifetime month', 'viplifetime', 2000],
  ])('%s: no purchase lot, and its spin pays promo chips', (kind, who, amount) => {
    s.play(`select l_new('${who}'); ${grant[kind](who)}`);
    expect(diamonds(who)).toBe(amount);
    expect(lots(who)).toBe(0);
    expect(
      s.play(
        `select string_agg(issuance_class, ',') from diamond_transactions where user_id = lu('${who}');`
      )
    ).toBe('promotional');
    expect(spin(who, 100)).toEqual({ purchased: 0, promo: 5 });
    expect(s.wallet(who)).toMatchObject({ promo: 5, cashable: 0, owed: 20 });
  });

  it('the same player: purchased Diamonds pay regular chips, the VIP ones after them pay promo', () => {
    s.play(`select l_new('vipboth'); ${grant['the $1 first month']('vipboth')}`);
    buy('vipboth', 100);
    expect(spin('vipboth', 100)).toEqual({ purchased: 100, promo: 0 });
    expect(spin('vipboth', 100)).toEqual({ purchased: 0, promo: 5 });
  });

  it('a purchase lot is the only thing that separates them: with one, VIP Diamonds would pay regular chips', () => {
    s.play(`select l_new('viplot'); ${grant['a VIP renewal']('viplot')}
      insert into diamond_purchase_lots(user_id, issued) values (lu('viplot'), 500);`);
    expect(spin('viplot', 100)).toEqual({ purchased: 100, promo: 0 });
  });
});
