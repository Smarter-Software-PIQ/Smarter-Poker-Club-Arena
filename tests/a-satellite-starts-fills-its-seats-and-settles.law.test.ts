/**
 * LAW: A SATELLITE STARTS, FILLS ITS SEATS AND SETTLES (2026-12-25).
 *
 * Satellite Into Sunday 200 Deep Stack (4522f699) never started: one rule
 * moved its seat funding to the entry close and the start check still asked
 * for the chips up front. The same change had left two more holes: a satellite
 * decided before its entry closed could not settle, and nothing saw a seat
 * guarantee that was short of entries.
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

describe('a satellite starts, fills its seats and settles', () => {
  it('the start check and the overlay defer on the same entry windows', () => {
    const lock = flat(latestDefinition('fn_ca_fund_overlay_on_lock').body);
    const start = flat(latestDefinition('trg_capture_satellite_economics_on_start').body);
    for (const clause of DEFERRAL_CLAUSES) {
      expect(lock, `the overlay defers on ${clause}`).toContain(clause);
      expect(start, `the start check defers on ${clause}`).toContain(clause);
    }
  });

  it('a close that cannot fund the seats is refused, never finalized short', () => {
    const fund = flat(latestDefinition('fn_ca_fund_satellite_seats_at_close_locked').body);
    expect(fund.match(/ERRCODE = 'P0407'/g)).toHaveLength(2);
    expect(fund).not.toContain('pool was NOT topped up');
    const apply = flat(latestDefinition('fn_apply_prize_guarantee').body);
    expect(apply).toMatch(
      /WHEN SQLSTATE 'P0407' THEN .*'ok', false, 'reason', 'satellite_seats_unfunded/
    );
  });

  it('the three settlements of a finished event can close and fund its pool, the satellite one under its finish lane', () => {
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
  });

  it('the qualifier state authority closes a cohort satellite with one player left while its entry is open', () => {
    const qualState = flat(latestDefinition('fn_get_satellite_qualifier_state').body);
    const finalizeAt = qualState.indexOf(
      "e:=public.fn_finalize_tournament_entry_pool_locked(p_tournament_id,'engine.fn_settle_satellite_tournament','immediate');"
    );
    const materializeAt = qualState.indexOf(
      'e:=public.fn_materialize_satellite_entitlements_locked(p_tournament_id);'
    );
    expect(finalizeAt).toBeGreaterThan(0);
    expect(materializeAt).toBeGreaterThan(finalizeAt);

    const elim = read('server/src/tournament/TournamentManagerEliminations.ts');
    expect(elim).not.toContain('lastSatelliteQualifierEntryOpen');
  });

  it('the overlay guard reads a seat guarantee as well as a chip one', () => {
    const risk = flat(latestDefinition('fn_overlay_at_risk').body);
    expect(risk).toContain(
      'GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0))'
    );
    expect(risk).toContain("t.format_contract IN ('mtt-v1', 'mtt-v2')");
    expect(risk).toContain('/ nullif(t.buy_in_amount, 0)');

    const guard = read('server/src/services/HorseOverlayGuard.ts');
    expect(guard).toContain('export async function resolveSatelliteSeatPromises(');
    expect(guard).toContain(".or('guaranteed_prize.gt.0,satellite_seats.gt.0')");
  });

  it('the tournament gauges publish no count the database has not given', () => {
    const metrics = read('server/src/services/TournamentMetrics.ts');
    expect(metrics).toContain('runOutsideBackgroundDbLane(executeRefresh)');
    expect(metrics).toContain('const snapshotKnown = s.collectedAt !== 0;');
    expect(metrics).toContain(
      '...(snapshotKnown ? [`poker_tournaments_overdue_start ${s.overdueStart}`] : [])'
    );
  });
});
