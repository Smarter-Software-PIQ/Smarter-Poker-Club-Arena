/**
 * LAW: PURCHASED VS FREE DIAMOND SPIN PAYOUTS (owner, 2026-12-30).
 *
 * Dan: "Diamonds that are bought from the diamond store, and used for diamond spins,
 * should payout in 'unrestricted chips' not promo chips. We need to differentiate
 * between the two. Any and all free diamonds, or diamonds earned, or any diamond
 * that wasn't purchased pays in promo chips. Every purchased diamond, pays in regular
 * unrestricted chips. if it is a 'combined bought and free spin' which ever has more
 * determines who its paid, if it has more 'purchased diamonds' it becomes unrestricted,
 * if it has more 'free diamonds' it becomes restricted bonus."
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { newestFunction, promoRulesToday } from './helpers/promoRulesToday';
import type { PromoStory } from './helpers/promoStory';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/20261230201000_purchased_diamond_spins_pay_unrestricted_chips.sql'
);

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
    create table if not exists public.ca_promo_daily_prizes (
      ledger_id uuid primary key,
      grant_id uuid
    );
    ${newestFunction('public.fn_ca_consume_purchase_lots')}
    ${newestFunction('public.fn_ca_promo_add_daily_prize')}
  `);

  // Install the target functions from our migration directly into the PG17 rig
  const sql = readFileSync(MIGRATION_PATH, 'utf8');
  const extractFn = (name: string) => {
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    if (start < 0) throw new Error(`Missing ${name} in migration`);
    const end = sql.indexOf('$function$;', start);
    if (end < 0) throw new Error(`Unterminated ${name} in migration`);
    return sql.slice(start, end + '$function$;'.length);
  };
  s.play(`
    ${extractFn('deduct_diamonds')}
    ${extractFn('fn_ca_promo_play_through_on_ledger')}
    ${extractFn('fn_ca_my_diamond_spin_funding_preview')}
  `);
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

    // Simulate unrestricted wheel_prize credit via chip_ledger with GUC set by fn_diamond_game_pay_chips
    s.play(`
      begin;
      select set_config('app.diamond_prize_unrestricted', 'true', true);
      select l_led('dia_bought', 'promo_wallet', cl(), 'player_wallet', lu('dia_bought'), 'wheel_prize', 25);
      update public.club_members set chip_balance = chip_balance + 25 where club_id = cl() and user_id = lu('dia_bought');
      commit;
    `);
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

    s.play(`
      begin;
      select set_config('app.diamond_prize_unrestricted', 'false', true);
      select l_led('dia_free', 'promo_wallet', cl(), 'player_wallet', lu('dia_free'), 'wheel_prize', 25);
      update public.club_members set chip_balance = chip_balance + 25 where club_id = cl() and user_id = lu('dia_free');
      commit;
    `);
    expect(
      s.play(
        `select count(*) from public.ca_promo_play_through_grants where user_id = lu('dia_free') and source_kind = 'wheel_prize';`
      )
    ).toBe('1');
    expect(s.wallet('dia_free')).toMatchObject({ wallet: 25, promo: 25, owed: 100 });
  });

  it('3. combined spin: strictly more purchased (60 vs 40) => unrestricted; more free (40 vs 60) => promo; exact 50/50 tie => promo', () => {
    // 60 purchased + 40 free on a 100-diamond spin -> UNRESTRICTED
    s.play(`
      select l_new('mix_bought');
      update public.profiles set diamonds = 100, diamond_balance = 100 where id = lu('mix_bought');
      insert into public.diamond_purchase_lots(user_id, issued, consumed, refunded, arena_reserved)
        values (lu('mix_bought'), 60, 0, 0, 0);
    `);
    const pBought = jsonRow(`
      select d_as('mix_bought');
      select public.fn_ca_my_diamond_spin_funding_preview(100)::text;
    `);
    expect(pBought).toMatchObject({
      purchased_used: 60,
      free_used: 40,
      payout_unrestricted: true,
    });
    const dBought = jsonRow(`
      select set_config('lab.role', 'service_role', false);
      select public.deduct_diamonds(lu('mix_bought'), 100::bigint, 'Spin', 'wheel_spin', 'wheel_spin', '{}'::jsonb, 'ref:mix:bought', 0)::text;
    `);
    expect(dBought.purchased_consumed).toBe(60);
    expect(dBought.free_consumed).toBe(40);
    expect(dBought.purchased_consumed > dBought.free_consumed).toBe(true);

    // 40 purchased + 60 free on a 100-diamond spin -> PROMO
    s.play(`
      select l_new('mix_free');
      update public.profiles set diamonds = 100, diamond_balance = 100 where id = lu('mix_free');
      insert into public.diamond_purchase_lots(user_id, issued, consumed, refunded, arena_reserved)
        values (lu('mix_free'), 40, 0, 0, 0);
    `);
    const pFree = jsonRow(`
      select d_as('mix_free');
      select public.fn_ca_my_diamond_spin_funding_preview(100)::text;
    `);
    expect(pFree).toMatchObject({
      purchased_used: 40,
      free_used: 60,
      payout_unrestricted: false,
    });

    // Exact 50/50 tie -> fail-safe PROMO
    s.play(`
      select l_new('mix_tie');
      update public.profiles set diamonds = 100, diamond_balance = 100 where id = lu('mix_tie');
      insert into public.diamond_purchase_lots(user_id, issued, consumed, refunded, arena_reserved)
        values (lu('mix_tie'), 50, 0, 0, 0);
    `);
    const pTie = jsonRow(`
      select d_as('mix_tie');
      select public.fn_ca_my_diamond_spin_funding_preview(100)::text;
    `);
    expect(pTie).toMatchObject({
      purchased_used: 50,
      free_used: 50,
      payout_unrestricted: false,
    });
  });

  it('4. anti-spoofing: direct wheel_prize / bonus-game chip_ledger insert without GUC always creates promo grant', () => {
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

  it('5. migration SQL enforces welcome/daily spins always promo and inherits payout_unrestricted to bonus games', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    expect(sql).toContain('v_payout_unrestricted := (v_purchased_used > v_free_used);');
    expect(sql).toContain("ELSIF NULLIF(p_meta ->> 'award_id', '') IS NOT NULL");
    expect(sql).toContain("ELSIF p_key LIKE 'plinko-drop:%'");
    expect(sql).toContain("COALESCE((p_meta ->> 'welcome')::boolean, false) = false");
    expect(sql).toContain("NULLIF(p_meta ->> 'bonus_ticket_id', '') IS NULL");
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

  it('7. refunding or freezing a purchased lot after an unrestricted spin win logs a review alert', () => {
    const guardMigration = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261230231000_diamond_spin_refund_guard_and_cashout_snapshot.sql'
      ),
      'utf8'
    );
    s.play(`
      create table if not exists public.wheel_spins (
        id uuid primary key default gen_random_uuid(),
        club_id uuid not null,
        user_id uuid not null,
        outcome_kind text not null default 'chips',
        outcome_amount numeric not null default 0,
        purchased_diamonds_used bigint not null default 0,
        free_diamonds_used bigint not null default 0,
        payout_unrestricted boolean not null default false,
        created_at timestamptz not null default now()
      );
      alter table public.wheel_spins
        add column if not exists club_id uuid,
        add column if not exists user_id uuid,
        add column if not exists outcome_kind text not null default 'chips',
        add column if not exists outcome_amount numeric not null default 0,
        add column if not exists payout_unrestricted boolean not null default false,
        add column if not exists created_at timestamptz not null default now();
      ${guardMigration
        .replace(/-- @live-proof:[^\n]*/g, '')
        .replace(
          /CREATE OR REPLACE FUNCTION public\.fn_ca_promo_cashout_requests_trigger[\s\S]*?GRANT EXECUTE ON FUNCTION public\.fn_ca_promo_cashout_requests_trigger\(\) TO service_role;/g,
          ''
        )
        .replace(
          /IF to_regprocedure\('public\.fn_ca_promo_cashout_requests_trigger\(\)'\) IS NULL THEN[\s\S]*?END IF;/g,
          ''
        )}
      select l_new('chargeback_user');
      insert into public.diamond_purchase_lots(id, user_id, issued, consumed, refunded, arena_reserved)
        values ('11111111-1111-4111-8111-111111111111', lu('chargeback_user'), 100, 100, 0, 0);
      insert into public.wheel_spins(club_id, user_id, outcome_kind, outcome_amount, purchased_diamonds_used, free_diamonds_used, payout_unrestricted)
        values (cl(), lu('chargeback_user'), 'chips', 75, 100, 0, true);
      update public.diamond_purchase_lots
         set refunded = 100
       where id = '11111111-1111-4111-8111-111111111111';
    `);
    const alert = jsonRow(`
      select jsonb_build_object(
        'refunded_delta', refunded_delta,
        'unrestricted_spin_count', unrestricted_spin_count,
        'unrestricted_chips_won', unrestricted_chips_won
      )::text
      from public.diamond_refund_unrestricted_spin_alerts
      where user_id = lu('chargeback_user')
      limit 1;
    `);
    expect(alert).toEqual({
      refunded_delta: 100,
      unrestricted_spin_count: 1,
      unrestricted_chips_won: 75,
    });
  });
});
