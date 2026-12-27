/**
 * PERMANENT REPOSITORY LAW:
 * SINGLE-WINNER SATELLITE PROMO/PREPAID SETTLEMENT, SATELLITE TARGET & PUBLISH
 * READINESS, BREAKING-TABLE PERMIT RECOVERY, MOVEMENT PAUSE OWNERSHIP,
 * FREE-BUY CLOSING MINUTE THAW & CLIENT SATELLITE/REBUY HARDENING (2026-12-27).
 *
 * Pure source-contract law (zero browser dependencies, runs in the fast no-page
 * lane) pinning all 20 root-cause fixes across SQL migrations, server engine,
 * and client components so none of them can regress in a future edit.
 *
 * Registry: docs/laws.d/a-single-winner-satellite-promo-and-lifecycle-never-wedges.md
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { latestDeclaring } from './helpers/migrations';
import { sliceEnclosingBlock, sliceMethod } from './helpers/sourceWindow';

const readRepo = (rel: string): string => readFileSync(resolve(process.cwd(), rel), 'utf8');

function fnBodyIn(sql: string, fnName: string): string {
  const re = new RegExp(
    `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${fnName}\\s*\\([\\s\\S]*?\\$function\\$([\\s\\S]*?)\\$function\\$`,
    'i'
  );
  const m = sql.match(re);
  if (!m) throw new Error(`Function public.${fnName} not found in migration`);
  return m[1];
}

describe('Law: single-winner satellite promo/prepaid settlement and lifecycle SQL invariants', () => {
  it('1. fn_settle_satellite_tournament_pre_money_path_gate binds Promo Play Through non-wallet earning sources and adopts bust-prepaid remainders via fn_ca_satellite_pay_left_over_locked', () => {
    const { sql } = latestDeclaring('fn_settle_satellite_tournament_pre_money_path_gate');
    const body = fnBodyIn(sql, 'fn_settle_satellite_tournament_pre_money_path_gate');

    expect(sql).toMatch(
      /FUNCTION\s+public\.fn_settle_satellite_tournament_pre_money_path_gate[\s\S]{0,220}SET\s+search_path\s+TO\s+'public',\s*'pg_temp'/i
    );
    expect(body).toContain('public.fn_ca_satellite_left_over_paid_at_bust(p_tournament_id)');
    expect(body).toContain('public.fn_ca_satellite_pay_left_over_locked(');
    expect(body).toContain('public.fn_ca_promo_profit_prepare_nonwallet_earning(');
    expect(body).toContain("'app.ca_promo_profit_nonwallet_source'");
    expect(body).toContain("'satellite_seat'");
    expect(body).toContain("'satellite_ticket'");
    expect(body).not.toMatch(/idempotency_key\s+LIKE\s+'tourney:/i);
  });

  it('2. fn_ca_bounty_only_pko_final_two atomically finalizes an expired entry period before refusing not_running_with_a_final_field', () => {
    const { sql } = latestDeclaring('fn_ca_bounty_only_pko_final_two');
    const body = fnBodyIn(sql, 'fn_ca_bounty_only_pko_final_two');
    expect(body).toContain('public.fn_finalize_tournament_entry_pool_locked(');
    expect(body).toContain("'if_closed'");
  });

  it('3. trg_capture_satellite_economics_on_start and fn_ca_fund_satellite_seats_at_close_locked honor legacy satellite_target and refuse conflicting target columns', () => {
    const { sql: capSql } = latestDeclaring('trg_capture_satellite_economics_on_start');
    const { sql: fundSql } = latestDeclaring('fn_ca_fund_satellite_seats_at_close_locked');

    const capBody = fnBodyIn(capSql, 'trg_capture_satellite_economics_on_start');
    const fundBody = fnBodyIn(fundSql, 'fn_ca_fund_satellite_seats_at_close_locked');

    expect(capBody).toContain('COALESCE(NEW.satellite_target_id, NEW.satellite_target)');
    expect(capBody).toContain('NEW.satellite_target_id := v_target_id');
    expect(fundBody).toContain('COALESCE(t.satellite_target_id, t.satellite_target)');
  });

  it('4. fn_ca_satellite_target_accepts_new_feeder refuses 0-buy-in / free_buy targets and trg_lock_tournament_start_time_during_launch enforces pre-start feeder < target ordering', () => {
    const { sql: targetSql } = latestDeclaring('fn_ca_satellite_target_accepts_new_feeder');
    const { sql: lockSql } = latestDeclaring('trg_lock_tournament_start_time_during_launch');

    expect(targetSql).toContain('COALESCE(t.free_buy, false) IS FALSE');
    expect(targetSql).toContain(
      'GREATEST(COALESCE(t.buy_in_amount, 0), 0) + GREATEST(COALESCE(t.buy_in_fee, 0), 0)'
    );

    const lockBody = fnBodyIn(lockSql, 'trg_lock_tournament_start_time_during_launch');
    expect(lockBody).toContain('SATELLITE_NEW_TARGET_SCHEDULE_UNAVAILABLE');
    expect(lockBody).toContain('SATELLITE_LIVE_TARGET_SCHEDULE_CONFLICT');
  });

  it('5. fn_tournament_management_readiness_for_row and fn_guard_tournament_publish_readiness refuse incomplete satellite contracts and honor host club_treasury fallback', () => {
    const { sql: readySql } = latestDeclaring('fn_tournament_management_readiness_for_row');
    const { sql: guardSql } = latestDeclaring('fn_guard_tournament_publish_readiness');

    const readyBody = fnBodyIn(readySql, 'fn_tournament_management_readiness_for_row');
    expect(readyBody).toContain('v_target <> v_id');
    expect(readyBody).toContain('COALESCE(v_target_ticket, 0) > 0');
    expect(readyBody).toContain('v_club_floor + v_required');
    expect(readyBody).toContain("'satellite_contract_complete'");

    const guardBody = fnBodyIn(guardSql, 'fn_guard_tournament_publish_readiness');
    expect(guardBody).toContain(
      'Tournament cannot be published because its satellite contract is incomplete'
    );
  });

  it('6. fn_overlay_at_risk excludes finalized pools and keeps RUNNING late-reg tournaments visible past 30 minutes, and maintenance thaws preserve Free Buy <= 90s closing minute duration', () => {
    const { sql: overlaySql } = latestDeclaring('fn_overlay_at_risk');
    expect(overlaySql).toContain('not coalesce(t.prize_pool_finalized, false)');
    expect(overlaySql).toContain("upper(t.status) = 'RUNNING'");

    const { sql: creditSql } = latestDeclaring('fn_credit_maintenance_thaw_targets');
    const { sql: ckptSql } = latestDeclaring('fn_thaw_platform_checkpointed');
    expect(creditSql).toContain("interval '90 seconds'");
    expect(ckptSql).toContain("interval '90 seconds'");
  });
});

describe('Law: engine breaking-table permit recovery, movement pause ownership, and client readiness/rebuy invariants', () => {
  it('7. startManagedTableEngine checks source_excluded AFTER decideAbandonedGeneration and gates cohort-satellite startup hold on !satelliteFieldIsFarFromItsTickets()', () => {
    const base = readRepo('server/src/tournament/TournamentManagerBase.ts');
    const section = sliceMethod(base, 'protected startManagedTableEngine(');

    expect(section).toContain(
      'if (tableId && this.isCohortSatellite() && !this.satelliteFieldIsFarFromItsTickets())'
    );
    const decideIdx = section.indexOf('this.decideAbandonedGeneration(');
    const excludedIdx = section.indexOf("state.blocked_reason === 'source_excluded'");
    const unprovenIdx = section.indexOf("throw new Error('f06_engine_admission_unproven')");
    expect(decideIdx).toBeGreaterThan(0);
    expect(excludedIdx).toBeGreaterThan(decideIdx);
    expect(unprovenIdx).toBeGreaterThan(excludedIdx);
  });

  it('8. ServerTableEngineBase movement-only engines preserve handForHandPaused on resumeDealing and report isDrained when parked, and resumeExactOriginal clears parked state', () => {
    const engineBase = readRepo('server/src/engine/ServerTableEngineBase.ts');
    expect(engineBase).toContain('this.f06MovementAdmission?.ownerId === ownerId ||');
    expect(engineBase).toContain(
      'if (this.running && this.f06MovementAdmission != null) return true;'
    );
    expect(engineBase).toContain(
      'this.running && this.f06MovementAdmission != null && this.handForHandPaused'
    );
    expect(engineBase).toContain(
      '(this.f06MovementAdmission != null && this.handForHandResolve != null)'
    );

    const dealing = readRepo('server/src/engine/ServerTableEngineDealing.ts');
    const resumeSlice = sliceEnclosingBlock(dealing, 'this.endParkedBetweenHands();');
    expect(resumeSlice).toContain('this.endParkedBetweenHands();');
    expect(resumeSlice).toContain('if (this.armPauseOnNextHandStart)');
  });

  it('9. client satellite target pickers exclude 0-buy-in / Free Buy targets, standalone satellites expose Start Time, HandForHandBanner supports seat bubbles, and TablePage surfaces definitive rebuy refusals', () => {
    const createModal = readRepo('src/components/club/CreateTournamentModal.tsx');
    expect(createModal).toContain('t.free_buy !== true');
    expect(createModal).toContain("mttEntryRules !== 'free_buy'");
    expect(createModal).toContain("{format !== 'sng' && format !== 'spin' && (");

    const tableCfg = readRepo('src/pages/TableConfigPage.tsx');
    expect(tableCfg).toContain('t.free_buy !== true');

    const gameMgmt = readRepo('src/pages/GameManagementPage.tsx');
    expect(gameMgmt).toContain("deckSeatLimit(game.variant || 'NLH')");
    expect(gameMgmt).toContain('Tournament Start Time Must Be In The Future.');

    const hfh = readRepo('src/components/tournament/HandForHandBanner.tsx');
    expect(hfh).toContain("'The Seat Bubble'");
    expect(hfh).toContain('Secured A Seat');

    const infoPanel = readRepo('src/components/tournament/TournamentInfoPanel.tsx');
    expect(infoPanel).toContain('useSatellitePlanFor(');
    expect(infoPanel).toContain('t?.is_mystery_bounty');

    const tablePage = readRepo('src/pages/TablePage.tsx');
    expect(tablePage).toContain('rebuyErrorMessage={rebuyErrorMessage}');
    expect(tablePage).toContain("if (rebuyRefusalCode !== null && rebuyRefusalCode !== 'TIMEOUT')");
  });
});
