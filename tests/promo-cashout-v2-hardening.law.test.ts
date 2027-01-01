/**
 * LAW: PROMO CASHOUT V2 SUITE — SELF-SERVE DIAGNOSTIC, PROMO DUST FORFEIT,
 * IMMUTABLE DECISION SNAPSHOT, ADMIN ANOMALIES, ANTI-ABUSE, CONSERVATION,
 * AND FUTURE-GAME RAKE PARITY (owner, 2026-12-30).
 *
 * Permanently hardens:
 *  1. Player self-serve diagnostic (`fn_ca_my_cashout_diagnostic`) with grant
 *     source attribution, multi-club name, in-play chips, deposit-unlock hint,
 *     and 14-day unlock timestamp.
 *  2. One-click sub-1-chip promo dust forfeit (`fn_ca_forfeit_promo_dust`)
 *     returning dust to the original promo fund via double-entry ledger.
 *  3. Immutable cashout decision snapshot (`cashout_requests.promo_state_snapshot`)
 *     captured on INSERT, frozen on UPDATE, and surfaced in `fn_notice_cashout_card`.
 *  4. Admin "Blocked Depositors" anomaly RPC (`fn_ca_staff_blocked_depositors`).
 *  5. Deposit-churn / partial-withdrawal anti-abuse invariant.
 *  6. Cancelled / rejected cashout refund net-neutrality (anti-double-count).
 *  7. Table-seated / in-play chips conservation.
 *  8. Multi-step wallet conservation (`cashable_now + promo_locked == wallet_balance`).
 *  9. Future-game rake parity schema guard on `fn_ca_promo_fee_events`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction, promoRulesToday } from './helpers/promoRulesToday';
import type { PromoStory } from './helpers/promoStory';

let s: PromoStory;
const ask = (who: string, chips: number) => s.refusal(`select d_ask('${who}',${chips});`);
const jsonRow = (sql: string) => JSON.parse(s.play(sql).trim().split('\n').at(-1)!);
const myDiag = (who: string) =>
  jsonRow(`select d_as('${who}'); select public.fn_ca_my_cashout_diagnostic(cl())::text;`);

beforeAll(() => {
  s = promoRulesToday();
  s.migrate('_promo_cashouts_wait_for_the_owner_and_the_last_chip_stays.sql');
  s.play(newestFunction('smarter_private.promo_side_door_guard', '20261228014147'));
  s.play('alter table union_clubs add column if not exists joined_at timestamptz;');
  s.play(
    `select l_new('boss'); update clubs set owner_id=lu('boss'), name='KINGS CLUB' where id=cl();`
  );
  s.migrate('_no_cashout_before_the_promo_rake_unless_deposits_pass_the_pr.sql');
  s.play(`
    ${newestFunction('public.fn_ca_promo_grant_notice', '20261229173152')}
    ${newestFunction('public.fn_ca_promo_play_through_on_ledger', '20261229173152')}
    alter table chip_ledger add column if not exists from_label text;
    create table if not exists ca_promo_daily_prizes(ledger_id uuid primary key,grant_id uuid);
  `);
  s.migrate('_kings_lifetime_promo_credits_before_tracking.sql');
  s.play(newestFunction('public.fn_ca_promo_fee_state_is_current'));
  s.play(newestFunction('public.fn_ca_promo_fee_state_signature', '20261229204414'));
  s.migrate('_promo_fee_cache_follows_earning_generation.sql');
  s.play(newestFunction('public.fn_ca_promo_fee_events', '20261230055000'));
  s.play(newestFunction('public.fn_ca_promo_cashout_block', '20261230055000'));
  s.migrate('_closed_promos_do_not_block_cashouts_and_spin_fees_count.sql');
  s.migrate('_under_25_promo_with_over_25_deposit_unblocks_cashable.sql');
  s.play(newestFunction('public.fn_ca_promo_pool_start', '20261230075000'));
  s.play(newestFunction('public.fn_ca_promo_shared_fee_state_live', '20261230075000'));
  s.play(newestFunction('public.fn_ca_promo_cashout_eligibility_guard', '20261230075000'));
  s.migrate('_harden_open_promo_scoping_age_exempt_sub1_and_staff_diag.sql');
  s.play(`
    alter table public.club_cashout_escalations add column if not exists notice_id uuid;
    create table if not exists public.club_payout_alert_settings (
      club_id uuid primary key,
      overdue_threshold_hours integer default 4
    );
    do $$ begin
      if to_regprocedure('public.fn_club_notice_role(uuid,uuid)') is null then
        execute $fn$
          create function public.fn_club_notice_role(p_club uuid, p_actor uuid)
          returns text language sql stable as $b$
            select case when exists(select 1 from public.clubs where id=p_club and owner_id=p_actor) then 'owner' else null end;
          $b$;
        $fn$;
      end if;
      if to_regprocedure('public.fn_notify_display_name(uuid)') is null then
        execute $fn$
          create function public.fn_notify_display_name(p_user uuid)
          returns text language sql stable as $b$
            select coalesce((select username from public.profiles where id=p_user), p_user::text);
          $b$;
        $fn$;
      end if;
      if to_regprocedure('public.fn_club_cashier_can_transact(uuid,uuid,uuid)') is null then
        execute $fn$
          create function public.fn_club_cashier_can_transact(p_club uuid, p_actor uuid, p_player uuid)
          returns boolean language sql stable as $b$
            select p_actor <> p_player;
          $b$;
        $fn$;
      end if;
    end $$;
  `);
  s.play("select d_as('boss');");
  s.migrate('_promo_cashout_v2_self_serve_dust_snapshot_and_anomalies.sql');
}, 240_000);

afterAll(() => s?.stop());

describe('Promo Cashout V2 Suite & Permanent Hardening', () => {
  it('1. player self-serve diagnostic exposes club name, grant attribution, in-play chips, and deposit-unlock hint', () => {
    s.play(`
      select l_new('v2_player');
      select l_promo('v2_player', 12);
      select l_dep('v2_player', 10);
      select l_settle('v2_player');
      insert into public.table_seats(club_id, table_id, user_id, stack, left_at)
        values (cl(), lt('small'), lu('v2_player'), 35.50, null);
    `);

    // Unauthenticated must be rejected
    expect(
      s.refusal(`
        select set_config('request.jwt.claim.sub', '', false);
        select set_config('request.jwt.claims', '{}', false);
        select public.fn_ca_my_cashout_diagnostic(cl());
      `)
    ).toContain('not_authenticated');

    const diag = myDiag('v2_player');
    expect(diag).toMatchObject({
      club_name: 'KINGS CLUB',
      wallet_balance: 22,
      in_play_chips: 35.5,
      cashable_now: 10,
      promo_locked: 12,
      open_promo_chips: 12,
      net_deposits: 10,
      blocked: true,
      block_reason: 'promo_rake_unpaid',
      deposit_unlock_eligible: true,
      deposit_needed_to_unblock: 15.01,
      can_forfeit_dust: false,
    });
    expect(Array.isArray(diag.active_grants)).toBe(true);
    expect(diag.active_grants.length).toBe(1);
    expect(diag.active_grants[0]).toMatchObject({
      original_amount: 12,
      remaining_amount: 12,
    });
    expect(typeof diag.active_grants[0].source_kind).toBe('string');
    expect(typeof diag.active_grants[0].granted_at).toBe('string');
  });

  it('2. one-click promo dust forfeit (<= 1 chip) returns dust to original promo fund and refuses > 1 chip', () => {
    s.play(`
      select l_new('dust_ok');
      select l_promo('dust_ok', 0.75);
      select l_dep('dust_ok', 50);
      select l_settle('dust_ok');

      select l_new('dust_big');
      select l_promo('dust_big', 2.00);
      select l_dep('dust_big', 50);
      select l_settle('dust_big');
    `);

    // > 1.00 chip must be refused
    const refused = s.refusal(`
      select d_as('dust_big');
      select public.fn_ca_forfeit_promo_dust(cl());
    `);
    expect(refused).toContain('promo_dust_not_eligible');

    // <= 1.00 chip succeeds, closes grant, leaves real 50 chips intact
    const promoFundBefore = Number(
      s.play(`select promo_balance from public.clubs where id = cl();`).trim()
    );
    const res = jsonRow(`
      select d_as('dust_ok');
      select public.fn_ca_forfeit_promo_dust(cl())::text;
    `);
    const promoFundAfter = Number(
      s.play(`select promo_balance from public.clubs where id = cl();`).trim()
    );
    expect(res.forfeited_amount).toBe(0.75);
    expect(res.grants_closed).toBe(1);
    expect(res.diagnostic).toMatchObject({
      wallet_balance: 50,
      cashable_now: 50,
      promo_locked: 0,
      open_promo_chips: 0,
      can_forfeit_dust: false,
      blocked: false,
    });
    expect(Number((promoFundAfter - promoFundBefore).toFixed(2))).toBe(0.75);
  });

  it('3. cashout request captures immutable promo_state_snapshot and exposes it in fn_notice_cashout_card', () => {
    s.play(`
      select l_new('snap_player');
      select l_promo('snap_player', 10);
      select l_dep('snap_player', 80);
      select l_settle('snap_player');
    `);
    expect(ask('snap_player', 50)).toBeNull();

    const snap = jsonRow(`
      select promo_state_snapshot::text from public.cashout_requests
       where player_id = lu('snap_player')
       order by created_at desc limit 1;
    `);
    expect(snap).toMatchObject({
      requested_amount: 50,
      open_promo_chips: 10,
      net_deposits: 80,
      routes_to: 'agent_immediate',
    });
    expect(typeof snap.captured_at).toBe('string');

    // Attempt to tamper with promo_state_snapshot on UPDATE: trigger must keep OLD snapshot
    s.play(`
      update public.cashout_requests
         set promo_state_snapshot = '{"tampered":true}'::jsonb
       where player_id = lu('snap_player');
    `);
    const afterUpdate = jsonRow(`
      select promo_state_snapshot::text from public.cashout_requests
       where player_id = lu('snap_player')
       order by created_at desc limit 1;
    `);
    expect(afterUpdate.tampered).toBeUndefined();
    expect(afterUpdate.requested_amount).toBe(50);

    // Agent Cashout Queue card (`fn_notice_cashout_card`) includes `promo_state_snapshot`
    const card = jsonRow(`
      select public.fn_notice_cashout_card(lu('boss'), id)::text
        from public.cashout_requests
       where player_id = lu('snap_player')
       order by created_at desc limit 1;
    `);
    expect(card.payout_schedule).toBe('standard');
    expect(card.promo_state_snapshot).toMatchObject({
      requested_amount: 50,
      routes_to: 'agent_immediate',
    });
  });

  it('4. admin blocked-depositors anomaly RPC lists blocked depositors and excludes non-staff', () => {
    s.play(`
      select l_new('anom_blocked');
      select l_promo('anom_blocked', 30);
      select l_dep('anom_blocked', 20);
      select l_settle('anom_blocked');

      select l_new('anom_clear');
      select l_promo('anom_clear', 10);
      select l_dep('anom_clear', 50);
      select l_settle('anom_clear');
    `);

    // Non-staff refused
    expect(
      s.refusal(
        "begin; select set_config('lab.role','authenticated',true); select d_as('anom_clear'); select public.fn_ca_staff_blocked_depositors(cl(), 50); rollback;"
      )
    ).toContain('staff_diagnostic_forbidden');

    // Club owner sees anom_blocked, not anom_clear
    const report = jsonRow(
      "begin; select set_config('lab.role','authenticated',true); select d_as('boss'); select public.fn_ca_staff_blocked_depositors(cl(), 50)::text; commit;"
    );
    const ids = (report.items as Array<{ user_id: string }>).map((x) => x.user_id);
    const blockedId = s.play(`select lu('anom_blocked')::text;`).trim();
    const clearId = s.play(`select lu('anom_clear')::text;`).trim();
    expect(ids).toContain(blockedId);
    expect(ids).not.toContain(clearId);
  });

  it('5. deposit-churn anti-abuse: partial cashout reducing net_deposits <= 25 re-engages blanket block', () => {
    s.play(`
      select l_new('churner');
      select l_promo('churner', 10);
      select l_dep('churner', 70);
      select l_settle('churner');
    `);
    // Net deposits 70 > 25 with 10 < 25 promo -> unblocked
    expect(ask('churner', 50)).toBeNull();
    // Approve the 50 cashout so net_deposits drops to 20 <= 25
    expect(s.refusal("select d_decide('boss','churner','approval');")).toBeNull();
    const diag = myDiag('churner');
    expect(diag.open_promo_chips).toBe(10);
    expect(diag.promo_locked).toBe(10);
    expect(diag.net_deposits).toBe(20);
    expect(diag.blocked).toBe(true);
    expect(diag.block_reason).toBe('promo_rake_unpaid');
  });

  it('6. cancelled / rejected cashout refund is 100% net-neutral (never double-counts as new deposit)', () => {
    s.play(`
      select l_new('cancel_safe');
      select l_promo('cancel_safe', 10);
      select l_dep('cancel_safe', 60);
      select l_settle('cancel_safe');
    `);
    const before = myDiag('cancel_safe');
    expect(ask('cancel_safe', 50)).toBeNull();
    // Release (cancel/reject) via the real cashout transition RPC
    expect(s.refusal("select d_decide('boss','cancel_safe','release');")).toBeNull();
    const after = myDiag('cancel_safe');
    expect(after.wallet_balance).toBe(before.wallet_balance);
    expect(after.net_deposits).toBe(before.net_deposits);
    expect(after.cashable_now).toBe(before.cashable_now);
    expect(after.promo_locked).toBe(before.promo_locked);
  });

  it('7. table buy-in and stand-up preserve real vs promo classification cleanly', () => {
    s.play(`
      select l_new('seater');
      select l_promo('seater', 10);
      select l_dep('seater', 90);
      select l_settle('seater');
      select l_buy('seater', 'small', 50);
      select l_hand('seater', 'small', 10, 0);
      select l_leave('seater', 'small');
      select l_settle('seater');
    `);
    const diag = myDiag('seater');
    expect(diag.wallet_balance).toBe(100);
    expect(diag.promo_locked).toBe(10);
    expect(diag.cashable_now).toBe(90);
    expect(diag.blocked).toBe(false);
  });

  it('8. wallet conservation invariant: cashable_now + promo_locked == wallet_balance across multi-step actions', () => {
    s.play(`select l_new('conserve');`);
    const assertConserved = () => {
      const d = myDiag('conserve');
      expect(d.cashable_now).toBeGreaterThanOrEqual(0);
      expect(d.promo_locked).toBeGreaterThanOrEqual(0);
      expect(d.own_cashable_now).toBeGreaterThanOrEqual(0);
      expect(Number((d.cashable_now + d.promo_locked).toFixed(2))).toBe(
        Number(d.wallet_balance.toFixed(2))
      );
    };

    s.play(`select l_promo('conserve', 15); select l_settle('conserve');`);
    assertConserved();
    s.play(`select l_dep('conserve', 40); select l_settle('conserve');`);
    assertConserved();
    s.play(`select l_fee('conserve', 20); select l_settle('conserve');`);
    assertConserved();
    s.play(
      `select l_buy('conserve', 'small', 25); select l_hand('conserve', 'small', 25, 12.50); select l_leave('conserve', 'small'); select l_settle('conserve');`
    );
    assertConserved();
    s.play(`select l_fee('conserve', 45); select l_settle('conserve');`);
    assertConserved();
  });

  it('9. future-game rake parity schema guard: fn_ca_promo_fee_events never drops gross_fee=0 embedded-rake entries', () => {
    const def = s.play(`
      select pg_get_functiondef(oid) from pg_proc
       where proname = 'fn_ca_promo_fee_events' and pronamespace = 'public'::regnamespace
       limit 1;
    `);
    expect(def).toContain('accounting_tournament_fee_sources');
    expect(def).toContain('fee.gross_fee > 0');
    expect(def).not.toMatch(/buy_in_fee\s*>\s*0/);
  });
});
