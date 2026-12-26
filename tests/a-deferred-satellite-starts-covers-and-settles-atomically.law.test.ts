/**
 * LAW: A DEFERRED SATELLITE STARTS, COVERS ITS SEATS, AND SETTLES ATOMICALLY;
 *      UNION PROMO & COHORT SATELLITES CLOSE EARLY AT ONE SURVIVOR;
 *      ADD-ON DRAINS, MYSTERY BOUNTY CLUB READS, AND BOUNTY-ONLY PKO ENTRY CLOSES NEVER FREEZE;
 *      METRICS NEVER INVENT BOOT ZEROES; OWNER ALERTS NEVER RUN SENTENCES TOGETHER
 *      (incident 4522f699 / notification 609ab3c5, 2026-12-25).
 *
 * Registry: docs/laws.d/a-deferred-satellite-starts-covers-and-settles-atomically.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const files = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();

const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function latestDefinition(name: string): { file: string; body: string } {
  const pattern = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\(`, 'i');
  for (const file of [...files].reverse()) {
    const text = readFileSync(join(MIGRATIONS, file), 'utf8');
    const at = text.search(pattern);
    if (at < 0) continue;
    const end = text.indexOf('$function$;', text.indexOf('AS $function$', at));
    return {
      file,
      body: end < 0 ? text.slice(at) : text.slice(at, end + '$function$;'.length),
    };
  }
  throw new Error(`no migration defines public.${name}`);
}

const DEFERRAL_CLAUSES = [
  'COALESCE(NEW.late_reg_levels, NEW.rebuy_levels, 0) > 0',
  'COALESCE(NEW.late_reg_mins, 0) > 0',
  'COALESCE(NEW.is_rebuy, false)',
  'COALESCE(NEW.is_reentry, false)',
  'COALESCE(NEW.add_on_available, false)',
] as const;

describe('deferred satellites start, cover seats, and settle early without freezing', () => {
  it('trg_capture_satellite_economics_on_start shares fn_ca_fund_overlay_on_lock deferral clauses and preserves immediate-close refusal', () => {
    const lock = flat(latestDefinition('fn_ca_fund_overlay_on_lock').body);
    const capture = flat(latestDefinition('trg_capture_satellite_economics_on_start').body);
    for (const clause of DEFERRAL_CLAUSES) {
      expect(lock, `lock trigger carries ${clause}`).toContain(clause);
      expect(capture, `economics snapshot trigger carries ${clause}`).toContain(clause);
    }
    expect(capture).toContain('AND NOT v_defers_seat_funding THEN RAISE EXCEPTION');
    expect(capture).toContain(
      'satellite cannot start: funded pool % is below advertised seat promise %'
    );
    expect(capture).toContain(
      'WHEN round(COALESCE(NEW.prize_pool,0),2)>=v_required THEN round(COALESCE(NEW.prize_pool,0),2) ELSE NULL'
    );
  });

  it('all three terminal settlement authorities, both guarantee funders, and both v2/v3 satellite settlers close an early-decided pool atomically', () => {
    const apply = flat(latestDefinition('fn_apply_prize_guarantee').body);
    expect(apply).toContain(
      "NOT IN ('engine.fn_settle_tournament_places', 'engine.fn_settle_tournament_final_table_deal', 'engine.fn_settle_satellite_tournament')"
    );

    const fundClose = flat(latestDefinition('fn_ca_fund_satellite_seats_at_close_locked').body);
    expect(fundClose).toContain(
      "IF COALESCE(current_setting('ca.guarantee_entry_period_ended', true), '') IS DISTINCT FROM p_tournament_id::text THEN"
    );
    expect(fundClose).toContain(
      'IF NOT public.fn_ca_guarantee_entry_period_ended(p_tournament_id) THEN RAISE EXCEPTION'
    );

    const fundPromo = flat(latestDefinition('fn_ca_fund_union_guarantee_promo_locked').body);
    expect(fundPromo).toContain(
      "IF COALESCE(current_setting('ca.guarantee_entry_period_ended', true), '') IS DISTINCT FROM p_tournament_id::text THEN"
    );
    expect(fundPromo).toContain(
      "IF public.fn_tournament_late_registration_open(t.id) THEN RAISE EXCEPTION 'guarantee promo cannot fund before registration closes';"
    );

    const settle = flat(latestDefinition('fn_settle_satellite_tournament').body);
    const laneAt = settle.indexOf(
      'PERFORM public.fn_ca_lock_settlement_lane_for_satellite_finish(p_tournament_id);'
    );
    const finalizeAt = settle.indexOf(
      "public.fn_finalize_tournament_entry_pool_locked( p_tournament_id, 'engine.fn_settle_satellite_tournament', 'immediate')"
    );
    const gateAt = settle.indexOf(
      'public.fn_settle_satellite_tournament_pre_money_path_gate( p_tournament_id,p_observed_winner_id)'
    );
    expect(laneAt).toBeGreaterThan(0);
    expect(finalizeAt).toBeGreaterThan(laneAt);
    expect(gateAt).toBeGreaterThan(finalizeAt);

    const qualState = flat(latestDefinition('fn_get_satellite_qualifier_state').body);
    const qualFinalizeAt = qualState.indexOf(
      "e:=public.fn_finalize_tournament_entry_pool_locked(p_tournament_id,'engine.fn_settle_satellite_tournament','immediate');"
    );
    const materializeAt = qualState.indexOf(
      'e:=public.fn_materialize_satellite_entitlements_locked(p_tournament_id);'
    );
    expect(qualFinalizeAt).toBeGreaterThan(0);
    expect(materializeAt).toBeGreaterThan(qualFinalizeAt);
  });

  it('add-on drain retries, mystery bounty club re-read, bounty-only PKO entry close, and scheduled satellite seat default cannot strand dealing', () => {
    const elim = read('server/src/tournament/TournamentManagerEliminations.ts');
    expect(elim).toContain("this.noteEliminationSweepStep('triggerAddOnPeriod');");
    expect(elim).toContain('await this.triggerAddOnPeriod();');

    const base = read('server/src/tournament/TournamentManagerBase.ts');
    expect(base).toContain(
      'if (this.pendingAddOnPeriod && !this.addOnPeriodTriggered && !isMaintenanceFrozen())'
    );
    expect(base).toContain(
      'if (this.tournamentClub === undefined) {\n      await this.readTournamentClub(fresh.club_id);\n    }'
    );
    expect(base).toContain(
      'if (isBountyOnlyPkoRow(this.tournamentCache) && !this.bountyOnlyFinalTwoOwnsPause())'
    );

    const sched = read('server/src/services/ScheduledTournamentService.ts');
    expect(sched).toContain(
      'satelliteSeats = clampInt(cfg.satelliteSeats ?? targetRecord.seatsAwarded, 1, 10000, 1);'
    );
  });

  it('fn_overlay_at_risk and HorseOverlayGuard cover MTT guaranteed-seat satellites using GREATEST / Math.max at buy_in_amount', () => {
    const risk = flat(latestDefinition('fn_overlay_at_risk').body);
    expect(risk).toContain(
      'GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0))'
    );
    expect(risk).toContain("t.format_contract IN ('mtt-v1', 'mtt-v2')");
    expect(risk).toContain('/ nullif(t.buy_in_amount, 0)');

    const guard = read('server/src/services/HorseOverlayGuard.ts');
    expect(guard).toContain('export async function resolveSatelliteSeatPromises(');
    expect(guard).toContain(".or('guaranteed_prize.gt.0,satellite_seats.gt.0')");
    expect(guard).not.toContain('if (Number(row.guaranteed_prize) > 0) continue;');
    expect(guard).toContain(
      'const promised = Math.max(Number(t.guaranteed_prize) || 0, seatPromises.get(t.id) ?? 0);'
    );
  });

  it('TournamentMetrics primes boot reads outside the background bulkhead and withholds uncollected DB count samples', () => {
    const metrics = read('server/src/services/TournamentMetrics.ts');
    expect(metrics).toContain('runOutsideBackgroundDbLane(executeRefresh)');
    expect(metrics).toContain('const snapshotKnown = s.collectedAt !== 0;');
    expect(metrics).toContain(
      '...(snapshotKnown ? [`poker_tournaments_overdue_start ${s.overdueStart}`] : [])'
    );
  });

  it('fn_ca_a_real_alert_reaches_the_owner separates summaries cleanly before held-repeat text on both bell and Messenger', () => {
    const alertFn = latestDefinition('fn_ca_a_real_alert_reaches_the_owner').body;
    expect(alertFn).toContain('OWNER_PAGE_REACHES_MESSENGER_20261225');
    expect(flat(alertFn)).toContain(
      "(CASE WHEN v_summary <> '' AND right(v_summary, 1) NOT IN ('.', '!', '?') THEN '.' ELSE '' END) || format(' %s more of this kind since the last alert.', v_state.held_since_page)"
    );
    expect(alertFn.match(/v_summary\s*\|\|\s*v_held_suffix/g) ?? []).toHaveLength(2);
  });
});
