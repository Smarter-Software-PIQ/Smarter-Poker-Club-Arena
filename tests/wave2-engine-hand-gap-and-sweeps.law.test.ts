import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('Wave 2B engine between-hand gap, sweep prefetch, transport, observability, and memory hardening', () => {
  it('releases tournament deals before step 15 table_unlock recount and overlaps pending seat moves with chip_continuity at high bulkhead priority', () => {
    const settle = read('server/src/engine/ServerTableEngineSettlement.ts');
    expect(settle).toMatch(/protected dealWaitsForRecount\(\): boolean\s*\{\s*return false;\s*\}/);
    expect(settle).toContain('prefetchedPendingMovesRead');
    expect(settle).toContain(
      "runWithEventDbPriority('high', () =>\n          this.chipContinuity.evaluate("
    );
    expect(settle).toContain("runWithEventDbPriority('high', () =>\n      Promise.allSettled([");

    const wallets = read('server/src/services/supabase/wallets.ts');
    expect(wallets).toContain("runWithEventDbPriority('high', async () => {");
    expect(wallets).toContain(
      "runWithEventDbPriority('high', () =>\n        supabase.rpc('fn_horse_fund_from_treasury'"
    );

    const seats = read('server/src/services/supabase/seats.ts');
    expect(seats).toContain('export async function readLeavePendingSeats(');
  });

  it('skips hourly cash close RPC for human-seated cash tables and elevates live cash pre-deal RPCs to high bulkhead priority', () => {
    const hourly = read('server/src/services/supabase/cashHourlyTables.ts');
    expect(hourly).toContain(
      'export function hourlyCashCloseCannotApply(seatedCount: number, hasHuman = false): boolean'
    );
    expect(hourly).toContain('return floorPolicyEnabledHere && (seatedCount === 0 || hasHuman);');

    const dealing = read('server/src/engine/ServerTableEngineDealing.ts');
    expect(dealing).toContain('this.humansSeated() > 0');

    const bulkhead = read('server/src/services/supabase/eventDatabaseBulkhead.ts');
    for (const rpc of [
      'fn_cash_seat_moves_pending',
      'fn_nit_status',
      'fn_cash_hourly_table_close',
      'fn_horse_fund_from_treasury',
      'atomic_table_addon',
    ]) {
      expect(bulkhead).toContain(`'${rpc}'`);
    }
  });

  it('batch-prefetches tournament bust guards/PKO evidence, skips wasted obligation SELECT on bountyHeadNotAttributed, emits seat_moved, and broadcasts pause_owners on gate transitions', () => {
    const elim = read('server/src/tournament/TournamentManagerEliminations.ts');
    expect(elim).toContain('protected async prefetchBustBatch(');
    expect(elim).toContain('this.prefetchBustBatch(');
    expect(elim).toContain('bountyHeadNotAttributed\n        ? { data: null, error: null }');

    const mgr = read('server/src/tournament/TournamentManager.ts');
    expect(mgr).toContain("type: 'seat_moved'");
    expect(mgr).toContain('protected emitTournamentSeatMovedEvent(');
    // All 4 confirmed tournament move commit sites emit seat_moved (balance, table break, replay, quarantine).
    expect(mgr.split('this.emitTournamentSeatMovedEvent(').length - 1).toBe(4);

    const base = read('server/src/engine/ServerTableEngineBase.ts');
    expect(base).toContain('protected notifyPauseOwnersSnapshot(): void');
    expect(base).toContain('this.hasLoadedSeatRoster = true;');
    expect(base).toContain('(this.hasLoadedSeatRoster || (this.seatedPlayers?.length ?? 0) > 0)');
    expect(base).toContain(
      'const cachedLightning = getClusterLightningEnabled(String(this.tableInfo.cluster_id))'
    );
    // Weekly payout resume routes between-hands deferral through notifyPauseOwnersSnapshot (honoring boot guard).
    expect(base).toContain('if (weeklyPayoutCleared && this.running && !this.handController)');
  });

  it('hardens Wave 3B engine prefetch safety, rebuy dedup/bulkhead 55P03, phase attribution, short-deck helper, journal freelistBytes, and standby placeholders', () => {
    const settle = read('server/src/engine/ServerTableEngineSettlement.ts');
    expect(settle).toContain('tableMovesPlannedGeneration(this.tableId)');
    expect(settle).toContain('gameWideMovesPlannedGeneration(clusterId)');
    expect(settle).toContain('movesPlannedGeneration(clusterId)');
    expect(settle).toContain('override stop(): Promise<void>');

    const elim = read('server/src/tournament/TournamentManagerEliminations.ts');
    expect(elim).toContain('private horseRebuyResolved?: Map<');
    expect(elim).toContain('const latestCandidateByUser = new Map<');
    expect(elim).toContain('tournamentRead.data !== null');
    expect(elim).toContain('override stop(): Promise<void>');

    const dealing = read('server/src/engine/ServerTableEngineDealing.ts');
    expect(dealing).toContain("this.setLoopPhase('allocate_hand_number')");
    expect(dealing).toContain('clusterHalted: isClusterHaltedSample({ phases: this.gapPhaseMs })');

    const proj = read('server/src/services/supabase/handProjection.ts');
    expect(proj).toContain("runWithEventDbPriority('high', () =>");

    const runout = read('server/src/engine/ServerTableEngineRunout.ts');
    expect(runout).toContain('const isShortDeck = isShortDeckVariant(equityVariant);');
    expect(runout).not.toContain("const isShortDeck = equityVariant === 'short_deck';");

    const journal = read('server/src/services/HorseDecisionJournal.ts');
    expect(journal).toContain("'freelistBytes'");
    expect(journal).toContain('freelistBytes: totalFreelistBytes');

    const placeholders = read('server/standby/standby-placeholders.sql');
    expect(placeholders).toContain('pg_catalog.pg_relation_size(c.oid) > 0');
    expect(placeholders).not.toContain('c.reltuples <> 0');
    expect(placeholders).toContain("'tournament_schedules'");
    expect(placeholders).toContain("'ca_promo_profit_overrides'");
    expect(placeholders).toContain("'ca_promo_integrity_releases'");
  });

  it('uses prefix/suffix server_time_ms splice in TableStateHub, avoids double-stringify on anonymous sendToUser, and uses 2-slot SeatAliasBook cache', () => {
    const hub = read('server/src/transport/TableStateHub.ts');
    expect(hub).toContain('lastSnapshotTimePrefix');
    expect(hub).toContain('lastSnapshotTimeSuffix');
    expect(hub).toContain(
      'return `${room.lastSnapshotTimePrefix}${now}${room.lastSnapshotTimeSuffix}`;'
    );

    const alias = read('server/src/transport/SeatAliasBook.ts');
    expect(alias).toContain('private prevIn: string | null = null;');
    expect(alias).toContain('if (json === this.prevIn)');
  });

  it('exposes mode-split NextHandGap p95 + bounded Prometheus metrics and hardens worker/SQLite memory bounds', () => {
    const gap = read('server/src/engine/NextHandGap.ts');
    expect(gap).toContain('byMode: Record<NextHandGapMode, NextHandGapModeSnapshot>');
    expect(gap).toContain('p95Ms: number | null');

    const instruments = read('server/src/observability/engineInstruments.ts');
    expect(instruments).toContain("'poker_next_hand_gap_ms'");
    expect(instruments).toContain("'poker_next_hand_gap_phase_ms'");
    expect(instruments).toContain("'poker_next_hand_gap_p95_ms'");
    expect(instruments).toContain('export function refreshNextHandGapGauges(');

    const equity = read('server/src/engine/equity/EquityWorkerPool.ts');
    expect(equity).toContain('maxOldGenerationSizeMb: 256');
    expect(equity).toContain('maxWorkerHeapUsedBytes');
    expect(equity).not.toContain('execArgv:');
    expect(equity).toContain('const priorError = this.lastError;');

    const store = read('server/src/services/horseDecisionJournal/store.ts');
    expect(store).toContain('PRAGMA freelist_count');
    expect(store).toContain('freelistBytes:');
  });
});
