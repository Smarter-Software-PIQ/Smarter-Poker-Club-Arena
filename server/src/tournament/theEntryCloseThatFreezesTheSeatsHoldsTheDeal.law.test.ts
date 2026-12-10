/**
 * THE POOL THAT FREEZES THE SEATS HOLDS THE DEAL (incident 8a3db051,
 * 2026-12-10).
 *
 * Satellite 24546108 froze 13 seats at its add-on close (00:23:29.47Z) with
 * 12 players left. No bust was coming to hold the qualifier boundary, so the
 * add-on break released the tables and two hands started 0.3 s after the
 * close. Every write that marks a pool final now goes through
 * markPrizePoolFinalized, which, for a cohort satellite, holds the boundary
 * synchronously and asks for the sweep; the sweep settles a field inside its
 * seats with no further hand and releases a field clear of its tickets.
 *
 * Real TournamentManager methods; only the database and dealers are modelled.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({ read: vi.fn(), settle: vi.fn(), report: vi.fn() }));
vi.mock('./satelliteQualifierRpc.js', () => ({
  readSatelliteQualifierState: rpc.read,
  requestSatelliteQualifierReceipt: rpc.settle,
}));
vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
vi.mock('../services/errorReporter.js', () => ({
  reportError: rpc.report,
  reportWarning: vi.fn(),
  describeError: (value: unknown) => String(value),
}));
vi.mock('../services/financialAlerts.js', async (original) => ({
  ...(await original<any>()),
  raiseFinancialAlert: vi.fn(async () => undefined),
}));

import { TournamentManager } from './TournamentManager.js';
import { supabase } from '../services/supabase.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = id(1);
const TABLES = [id(3), id(4)];
// 24546108 at its add-on close: 12 players left for 13 seats.
const QUALIFYING = {
  state: 'qualifying',
  fullTicketCount: 13,
  qualifierIds: Array.from({ length: 12 }, (_, i) => id(100 + i)),
};
const FAR_FROM_TICKETS = {
  state: 'continuing',
  fullTicketCount: 13,
  qualifierIds: Array.from({ length: 30 }, (_, i) => id(200 + i)),
};

function dealer() {
  return {
    isRunning: () => true,
    parkForTerminalCloseout: vi.fn(async () => true),
    isPreparedOriginalHeldAtTerminalCloseout: vi.fn(() => false),
    releaseTerminalCloseoutPause: vi.fn(),
    resumeDealing: vi.fn(),
  };
}

// 24546108's add-on close, pinned so every run reads the same clock.
const NOW = Date.UTC(2026, 11, 10, 0, 23, 29, 467);

function managerAtEntryClose(cache: Record<string, unknown>) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  const m: any = new TournamentManager(EVENT, {} as any, id(9), performance.now() + 60000);
  m.running = true;
  m.isRunning = () => true;
  m.eliminationMutationAllowed = () => true;
  m.requestUrgentEliminationSweepAfter = vi.fn();
  m.declareConsolidationOutstanding = vi.fn();
  m.advanceHandForHandBarrier = vi.fn();
  m.tournamentCache = { id: EVENT, prize_pool_finalized: false, ...cache };
  m.prizePoolFinalized = false;
  // An entry-open read left its watermark: "no seat can be decided yet".
  m.satelliteFieldWatermark = { kind: 'entry_open', readAt: NOW, levelAtRead: 11 };
  m.currentLevel = 11;
  const dealers = TABLES.map(() => dealer());
  TABLES.forEach((tableId, i) => m.tableEngines.set(tableId, dealers[i]));
  m.gameServer.getTableEngine = (tableId: string) => m.tableEngines.get(tableId);
  const query: any = {
    select: () => query,
    eq: () => query,
    in: () => query,
    order: () => query,
    limit: () => query,
    gt: () => query,
    then: (resolve: any, reject: any) =>
      Promise.resolve({ data: TABLES.map((tableId) => ({ id: tableId })), error: null }).then(
        resolve,
        reject
      ),
  };
  vi.spyOn(supabase, 'from').mockReturnValue(query);
  return { m, dealers };
}

const COHORT_SATELLITE = {
  format_contract: 'mtt-v2',
  variant: 'satellite',
  tournament_type: 'MTT',
  satellite_target_id: id(7),
};

afterEach(() => {
  vi.restoreAllMocks();
  rpc.read.mockReset();
  rpc.settle.mockReset();
  rpc.report.mockReset();
});

describe('the entry close that freezes a satellite seats', () => {
  it('fences every dealer and asks for the sweep the moment the pool is final', () => {
    const { m, dealers } = managerAtEntryClose(COHORT_SATELLITE);
    m.markPrizePoolFinalized();
    expect(m.prizePoolFinalized).toBe(true);
    expect(m.satelliteQualifierBoundaryPending).toBe(true);
    expect(m.satelliteFieldWatermark).toBeNull();
    expect(m.requestUrgentEliminationSweepAfter).toHaveBeenCalledWith(0);
    for (const engine of dealers) {
      expect(engine.parkForTerminalCloseout).toHaveBeenCalledWith(0);
      expect(engine.releaseTerminalCloseoutPause).not.toHaveBeenCalled();
    }
  });

  it('settles a field already inside its seats without reopening the deal', async () => {
    const { m, dealers } = managerAtEntryClose(COHORT_SATELLITE);
    m.markPrizePoolFinalized();
    rpc.read.mockResolvedValue(QUALIFYING);
    const receipt = { tournamentId: EVENT, qualifierIds: QUALIFYING.qualifierIds };
    rpc.settle.mockResolvedValueOnce(receipt);
    m.cleanupCommittedSatelliteQualifiers = vi.fn(async () => true);
    expect(await m.checkSatelliteQualifierCompletion()).toBe('complete');
    expect(m.cleanupCommittedSatelliteQualifiers).toHaveBeenCalledWith(receipt);
    for (const engine of dealers)
      expect(engine.releaseTerminalCloseoutPause).not.toHaveBeenCalled();
  });

  it('releases a field the authority proves clear of its tickets on the first read', async () => {
    const { m, dealers } = managerAtEntryClose(COHORT_SATELLITE);
    m.markPrizePoolFinalized();
    rpc.read.mockResolvedValue(FAR_FROM_TICKETS);
    await m.checkSatelliteQualifierCompletion();
    expect(m.satelliteQualifierBoundaryPending).toBe(false);
    expect(rpc.settle).not.toHaveBeenCalled();
    for (const engine of dealers) expect(engine.releaseTerminalCloseoutPause).toHaveBeenCalled();
  });

  it('holds only on the transition to final, and only for a cohort satellite', () => {
    const satellite = managerAtEntryClose(COHORT_SATELLITE).m;
    satellite.markPrizePoolFinalized();
    const generation = satellite.satelliteQualifierBoundaryGeneration;
    satellite.markPrizePoolFinalized();
    expect(satellite.satelliteQualifierBoundaryGeneration).toBe(generation);
    expect(satellite.requestUrgentEliminationSweepAfter).toHaveBeenCalledTimes(1);

    const ordinary = managerAtEntryClose({ format_contract: 'mtt-v2', tournament_type: 'MTT' }).m;
    ordinary.markPrizePoolFinalized();
    expect(ordinary.prizePoolFinalized).toBe(true);
    expect(ordinary.satelliteQualifierBoundaryPending).toBe(false);
    expect(ordinary.requestUrgentEliminationSweepAfter).not.toHaveBeenCalled();
  });

  it('every write that marks the pool final in the manager goes through the one door', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./TournamentManagerBase.ts', import.meta.url)),
      'utf8'
    );
    const writes = source.match(/this\.prizePoolFinalized\s*=\s*true\b/g) ?? [];
    expect(writes).toHaveLength(1);
    const door = source.indexOf('protected markPrizePoolFinalized(): void {');
    expect(door).toBeGreaterThan(-1);
    const doorEnd = source.indexOf('\n  }\n', door);
    expect(source.search(/this\.prizePoolFinalized\s*=\s*true\b/)).toBeGreaterThan(door);
    expect(source.search(/this\.prizePoolFinalized\s*=\s*true\b/)).toBeLessThan(doorEnd);
    // The four finalizing paths: entry-window close, guarantee, add-on close, add-on tail.
    expect(source.match(/this\.markPrizePoolFinalized\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(
      4
    );
    // Nothing else in the engine marks the pool final behind the door's back.
    for (const other of ['./TournamentManagerEliminations.ts', './TournamentManager.ts']) {
      const text = readFileSync(fileURLToPath(new URL(other, import.meta.url)), 'utf8');
      expect(text).not.toMatch(/this\.prizePoolFinalized\s*=\s*true\b/);
    }
  });
});
