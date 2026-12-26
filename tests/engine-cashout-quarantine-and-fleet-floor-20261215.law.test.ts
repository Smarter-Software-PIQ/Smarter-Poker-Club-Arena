/**
 * LAW: Engine unconfirmed-cashout deal quarantine, HorseLifecycleManager
 *      active-engine guard, and designed fleet-floor target_min=1 fidelity
 *      (2026-12-15).
 *
 * Prevents recurrence of:
 *   1. ServerTableEngine.authoritative_hand_semantic_refusal +
 *      postHandTasks.hand_history_failed (incidents 1872dbfe, fa7fa493):
 *      Dealing an occupancy into Hand N+1 after a timed-out/unconfirmed cashout
 *      that commits left_at seconds later in Postgres.
 *   2. HorseLifecycleManager calling atomicCashout directly on a table owned
 *      by a live ServerTableEngine.
 *   3. ClubArenaFleetFloorLost false pages (Dec 14 10:08Z/12:07Z, Dec 15
 *      10:10Z) caused by clamping fn_cash_hourly_table_range target_min=1 up
 *      to 2 during the 03:00-13:59 Chicago [1, 2] low-traffic window.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  resolveDesignedFleetFloorTables,
  NIGHT_MIN_OPEN_TABLES,
} from '../server/src/services/StableHand.js';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('engine cashout quarantine, lifecycle active-table guard, and fleet floor fidelity (2026-12-15)', () => {
  it('ServerTableEngineBase defines bounded unconfirmed-cashout quarantine and reconciles it inside adoptSeatRoster', () => {
    const base = read('server/src/engine/ServerTableEngineBase.ts');
    expect(base).toContain('UNCONFIRMED_CASHOUT_QUARANTINE_MS = 35_000');
    expect(base).toContain(
      // The note is kept by the process since 2026-12-25 (endedOccupancies.ts).
      'nowMs + ServerTableEngineBase.UNCONFIRMED_CASHOUT_QUARANTINE_MS'
    );
    expect(base).toContain('protected markCashoutOutcomeUnconfirmed(');
    expect(base).toContain('protected clearCashoutOutcomeUnconfirmed(');
    expect(base).toContain('protected isCashoutOutcomeUnconfirmed(');
    expect(base).toContain('protected reconcileUnconfirmedCashoutsWithLoadedSeats(');

    const adoptIdx = base.indexOf('protected adoptSeatRoster(nextRoster: SeatedPlayer[])');
    expect(adoptIdx).toBeGreaterThan(-1);
    const adoptEnd = base.indexOf('this.hasLoadedSeatRoster = true;', adoptIdx);
    expect(adoptEnd).toBeGreaterThan(adoptIdx);
    expect(base.slice(adoptIdx, adoptEnd)).toContain(
      'this.reconcileUnconfirmedCashoutsWithLoadedSeats(nextRoster)'
    );
  });

  it('ServerTableEngineDealing excludes quarantined unconfirmed-cashout occupancies from deal candidates', () => {
    const dealing = read('server/src/engine/ServerTableEngineDealing.ts');
    const candIdx = dealing.indexOf('const candidates = this.seatedPlayers.filter(');
    expect(candIdx).toBeGreaterThan(-1);
    const dealableIdx = dealing.indexOf(
      'const dealable = this.admitMovedSeats(candidates);',
      candIdx
    );
    expect(dealableIdx).toBeGreaterThan(candIdx);
    expect(dealing.slice(candIdx, dealableIdx)).toContain(
      '!this.isCashoutOutcomeUnconfirmed(p.occupancy_id)'
    );
  });

  it('every engine cashout door wires markCashoutOutcomeUnconfirmed on unconfirmed failures', () => {
    const base = read('server/src/engine/ServerTableEngineBase.ts');
    const seating = read('server/src/engine/ServerTableEngineSeating.ts');
    const dealing = read('server/src/engine/ServerTableEngineDealing.ts');
    const settlement = read('server/src/engine/ServerTableEngineSettlement.ts');

    expect(
      (base.match(/this\.markCashoutOutcomeUnconfirmed\(/g) ?? []).length
    ).toBeGreaterThanOrEqual(6);
    expect(
      (seating.match(/this\.markCashoutOutcomeUnconfirmed\(/g) ?? []).length
    ).toBeGreaterThanOrEqual(4);
    expect(
      (dealing.match(/this\.markCashoutOutcomeUnconfirmed\(/g) ?? []).length
    ).toBeGreaterThanOrEqual(2);
    expect(
      (settlement.match(/this\.markCashoutOutcomeUnconfirmed\(/g) ?? []).length
    ).toBeGreaterThanOrEqual(1);
  });

  it('GameServer wires isTableEngineActive into HorseLifecycleManager and both direct cashout sweeps enforce it', () => {
    const gs = read('server/src/GameServer.ts');
    expect(gs).toMatch(
      /new HorseLifecycleManager\(\{\s*isTableEngineActive:\s*\(tableId\)\s*=>\s*this\.tableEngines\.has\(tableId\),?\s*\}\)/
    );

    const hlm = read('server/src/services/HorseLifecycleManager.ts');
    const forceIdx = hlm.indexOf('async forceResetHorse(');
    const forceCashoutIdx = hlm.indexOf('await atomicCashout(horseId', forceIdx);
    expect(forceIdx).toBeGreaterThan(-1);
    expect(forceCashoutIdx).toBeGreaterThan(forceIdx);
    expect(hlm.slice(forceIdx, forceCashoutIdx)).toContain('this.isTableEngineActive?.(tableId)');

    const staleIdx = hlm.indexOf('private async cleanupStaleSeats(');
    const staleCashoutIdx = hlm.indexOf('await atomicCashout(seat.user_id', staleIdx);
    expect(staleIdx).toBeGreaterThan(-1);
    expect(staleCashoutIdx).toBeGreaterThan(staleIdx);
    expect(hlm.slice(staleIdx, staleCashoutIdx)).toContain(
      'this.isTableEngineActive?.(seat.table_id)'
    );
  });

  it('DealRateVerifier and StableHand honour designed target_min=1 while keeping fail-closed default 2', () => {
    expect(resolveDesignedFleetFloorTables(1)).toBe(1);
    expect(resolveDesignedFleetFloorTables(2)).toBe(2);
    expect(resolveDesignedFleetFloorTables(null)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(resolveDesignedFleetFloorTables(0)).toBe(NIGHT_MIN_OPEN_TABLES);

    const verifier = read('server/src/services/DealRateVerifier.ts');
    expect(verifier).not.toMatch(
      /Math\.max\(\s*FLEET_FLOOR_TABLES\s*,\s*resolveDesignedFleetFloorTables\(/
    );
    expect(verifier).toMatch(/return\s+resolveDesignedFleetFloorTables\(\s*rawMin\s*\)\s*;/);
  });

  it('Lightning presence, dealableCount, teardown, and HorseLifecycleManager close all Wave 2 bypasses', () => {
    const base = read('server/src/engine/ServerTableEngineBase.ts');
    const dealing = read('server/src/engine/ServerTableEngineDealing.ts');
    const lp = read('server/src/lightning/LightningPresence.ts');
    const hlm = read('server/src/services/HorseLifecycleManager.ts');

    // dealableCount() matches ServerTableEngineDealing quarantine filter
    const dealableStart = base.indexOf('dealableCount(): number {');
    const dealableEnd = base.indexOf('isTournament(): boolean', dealableStart);
    expect(base.slice(dealableStart, dealableEnd)).toContain(
      '!this.isCashoutOutcomeUnconfirmed(p.occupancy_id)'
    );

    // lightningPresenceReport() threads quarantined veto and LightningPresence forces pDisconnected
    const reportStart = base.indexOf('lightningPresenceReport(): PresenceTableReport {');
    const reportEnd = base.indexOf('getLifecycleDiagnosticSnapshot()', reportStart);
    expect(base.slice(reportStart, reportEnd)).toContain(
      'const quarantined = this.isCashoutOutcomeUnconfirmed(p.occupancy_id);'
    );
    expect(lp).toContain('quarantined?: boolean;');
    expect(lp).toContain('if (quarantined.has(userId))');

    // reportHorsesTheEngineHeartbeatKeepsHere skips quarantined horses
    const liveDevStart = dealing.indexOf('async reportHorsesTheEngineHeartbeatKeepsHere(');
    expect(liveDevStart).toBeGreaterThan(-1);
    const liveDevEnd = dealing.indexOf('if (reportLightningEngineInputDeviceLive(', liveDevStart);
    expect(liveDevEnd).toBeGreaterThan(liveDevStart);
    expect(dealing.slice(liveDevStart, liveDevEnd)).toContain(
      '!this.isCashoutOutcomeUnconfirmed(p.occupancy_id)'
    );
    expect(dealing.slice(liveDevStart, liveDevEnd)).toContain(
      'this.isCashoutOutcomeUnconfirmed(horse.occupancy_id)'
    );

    // releaseDepartedSeats clears quarantine immediately
    const relStart = base.indexOf('protected releaseDepartedSeats(');
    const relEnd = base.indexOf('protected async sweepQueuedLeaves(', relStart);
    expect(base.slice(relStart, relEnd)).toContain(
      'this.clearCashoutOutcomeUnconfirmed(occupancyId);'
    );

    // HorseLifecycleManager checks cluster_id, fails closed on hand_history error, and closes TOCTOU
    expect(hlm).toContain("supabase.from('tables').select('id, tournament_id, cluster_id')");
    expect(hlm).toContain('if (recentHandError || recentHand) continue;');
  });
});
