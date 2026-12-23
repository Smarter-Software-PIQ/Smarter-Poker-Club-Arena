/**
 * A TABLE BREAK OR POST-COMMIT BARRIER NEVER STRANDS TOURNAMENT HANDS (2026-12-19)
 *
 * Registry: docs/laws.d/server-src-tournament-aTableBreakOrPostCommitNeverStrandsTournamentHands.md
 *
 * Production incident bf089610-e6fa-46d9-9da0-c5e876fc8886 (Nightly 35K 9788cbcb,
 * 2026-12-19T02:30-02:45Z):
 *   1. Tables f9ec5f9c, 37c14f88 (9-player full table) and e78060c0 parked for
 *      gap rebalance while a sweep held isProcessingEliminations = true, then
 *      checkTableBalance() spent 23 s breaking short tables in STEP 1 and exited
 *      without releasing non-breaking parked gap-balance tables because
 *      releaseGapFencesNotIn() unconditionally skipped tables where
 *      gapBalanceClaimedSources.has(id) || engine.awaitsTournamentMoveClaim().
 *      All three sat frozen for 15,001-15,074 ms (TOURNAMENT_MOVE_UNCLAIMED_PARK_MS)
 *      with zero seat move (total inter-hand gap 20.8-23.9 s).
 *   2. Every tournament hand executed two serial PostgREST RPCs on the post-commit
 *      barrier (fn_ca_process_hand_post_commit_obligations -> fn_f06_finish_hand)
 *      plus a third high-priority table_seats stack-refresh query even though
 *      tournament tables never resolve cash table_pending_addons.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../services/supabase/client.js';
import { classifyEventDbPriority } from '../services/supabase/eventDatabaseBulkhead.js';
import * as handProjectionMod from '../services/supabase/handProjection.js';
const { processHandPostCommitObligations } = handProjectionMod;
import { F06HandPermit } from '../services/F06HandPermit.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import { TournamentManager } from './TournamentManager.js';
import type { BalancerTable } from '../engine/TableBalancer.js';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = id(10);
const GENERATION = id(19);

function table(n: number, players: number): BalancerTable {
  return {
    tableId: id(4000 + n),
    playerCount: players,
    maxSeats: 9,
    players: Array.from({ length: players }, (_, i) => ({
      userId: id(5000 + n * 10 + i),
      stack: 10_000,
      seat: i + 1,
    })),
  };
}

function fakeEngine() {
  return {
    dealing: true,
    parkForTournamentMove: vi.fn(async () => false),
    releaseTournamentMovePause: vi.fn(),
    awaitsTournamentMoveClaim: vi.fn(() => false),
    hasClaimedTournamentMoveBoundary: vi.fn(() => false),
    isBetweenHands: () => false,
    hasSettlementInFlight: () => false,
    getCurrentButtonSeat: () => 0,
    wakeWaitingForPlayers: vi.fn(),
  };
}

function buildManager(initialBoard: BalancerTable[]) {
  let currentBoard = initialBoard;
  const m: any = new TournamentManager(EVENT, {} as any, GENERATION, performance.now() + 60_000);
  m.running = true;
  m.lifecycleEpoch.begin();
  m.eliminationSweepDeadlineAt = 0;
  m.eliminationMutationAllowed = () => true;
  m.requestUrgentEliminationSweepAfter = vi.fn();
  m.requestEliminationSweep = vi.fn();
  m.recoverF06OriginalAdmissions = vi.fn(async () => {});
  m.visitTournamentBreakPage = vi.fn(async () => true);
  m.redrivePendingTournamentSeatMoveOutcomes = vi.fn(async () => true);
  m.tournamentBreakDiscoveryComplete = true;
  m.isFinalTable = false;
  m.isOnBreak = () => false;
  m.gameServer = {
    ownsTournamentTableEngine: () => true,
    getTableEngine: (tid: string) => engines.get(tid) ?? null,
  };
  m.broadcast = vi.fn(async () => true);

  const engines = new Map<string, ReturnType<typeof fakeEngine>>();
  for (const t of initialBoard) engines.set(t.tableId, fakeEngine());
  m.tableEngines = engines;
  m.waitForHandComplete = vi.fn(async (tableId: string) => !engines.get(tableId)!.dealing);
  m.liveTournamentTableIdsWithPlayers = vi.fn(async () =>
    currentBoard.filter((t) => t.playerCount > 0).map((t) => t.tableId)
  );
  m.loadBalancerTables = vi.fn(async (ids: string[]) =>
    currentBoard
      .filter((t) => ids.includes(t.tableId))
      .map((t) => ({ ...t, players: t.players.map((p) => ({ ...p })) }))
  );
  m.executePlayerMoves = vi.fn(async (moves: unknown[]) => moves.length);

  const park = (tableId: string) => {
    const engine = engines.get(tableId)!;
    engine.dealing = false;
    engine.awaitsTournamentMoveClaim.mockReturnValue(true);
  };
  const setBoard = (next: BalancerTable[]) => {
    currentBoard = next;
  };
  return { m, engines, park, setBoard };
}

afterEach(() => {
  (handProjectionMod as any).resetCombinedPostCommitF06SupportForTest?.();
  vi.restoreAllMocks();
});

describe('a table break or post-commit barrier never strands tournament hands', () => {
  it('immediately releases non-breaking parked gap-balance tables when STEP 1 enters a table break', async () => {
    const fullA = table(1, 9);
    const medB = table(2, 7);
    const medC = table(3, 7);
    const { m, engines, park, setBoard } = buildManager([fullA, medB, medC]);

    // Initial gap-2 board [9, 7, 7]: fullA is fenced for gap rebalance.
    await m.checkTableBalance();
    expect(m.gapBalanceFencedSources.has(fullA.tableId)).toBe(true);

    // While a sweep holds the manager, fullA settles and parks at its move gate,
    // and busts on medC drop the board to [9, 6, 2] where medC (2 players) can break onto medB (6+2 <= 9)!
    m.isProcessingEliminations = true;
    park(fullA.tableId);
    expect(m.claimGapBalanceAtBoundary(fullA.tableId)).toBe(true);
    setBoard([{ ...fullA }, table(2, 6), table(3, 2)]);

    let fullAReleasedBeforeBreakRecovery = false;
    m.requestTournamentBreakPark = vi.fn(async (sourceTableId: string) => ({
      ok: true,
      break_id: id(9001),
      source_table_id: sourceTableId,
      state: 'park_requested',
      members: [],
    }));
    m.recoverTournamentBreak = vi.fn(async () => {
      // Simulate STEP 1 spending multiple seconds recovering medC's break, or retiring medC and returning 'table-retired'.
      fullAReleasedBeforeBreakRecovery =
        engines.get(fullA.tableId)!.releaseTournamentMovePause.mock.calls.length === 1;
      engines.delete(medC.tableId);
    });

    const progress = await m.checkTableBalance();
    expect(progress).toEqual({ kind: 'table-retired', tableId: medC.tableId });
    expect(fullAReleasedBeforeBreakRecovery).toBe(true);
    expect(engines.get(fullA.tableId)!.releaseTournamentMovePause).toHaveBeenCalledTimes(1);
    expect(m.gapBalanceFencedSources.has(fullA.tableId)).toBe(false);
    expect(m.gapBalanceClaimedSources.has(fullA.tableId)).toBe(false);
  });

  it('still releases non-breaking parked gap-balance tables when STEP 1 aborts early on break-request failure or budget expiry', async () => {
    const fullA = table(1, 9);
    const medB = table(2, 7);
    const medC = table(3, 7);
    const { m, engines, park, setBoard } = buildManager([fullA, medB, medC]);

    await m.checkTableBalance();
    expect(m.gapBalanceFencedSources.has(fullA.tableId)).toBe(true);

    m.isProcessingEliminations = true;
    park(fullA.tableId);
    expect(m.claimGapBalanceAtBoundary(fullA.tableId)).toBe(true);
    setBoard([{ ...fullA }, table(2, 6), table(3, 2)]);

    m.requestTournamentBreakPark = vi.fn(async () => ({
      ok: false,
      reason: 'transient_rpc_timeout',
    }));
    m.eliminationWorkBudgetExpired = vi.fn(() => true);

    const progress = await m.checkTableBalance();
    expect(progress).toBeUndefined();
    expect(engines.get(fullA.tableId)!.releaseTournamentMovePause).toHaveBeenCalledTimes(1);
    expect(m.gapBalanceFencedSources.has(fullA.tableId)).toBe(false);
    expect(m.gapBalanceClaimedSources.has(fullA.tableId)).toBe(false);
  });

  it('collapses post-commit obligations and F06 accepted hand finish into one high-priority RPC with N-1 fallback', async () => {
    expect(
      classifyEventDbPriority('https://db.test/rest/v1/rpc/fn_ca_hand_post_commit_with_f06_receipt')
    ).toBe('high');

    const handId = id(701);
    const tableId = id(4001);
    const permitId = id(801);
    const custodyId = id(802);

    const engine = new ServerTableEngine(tableId) as any;
    try {
      const f06Rpc = vi.fn(async () => ({
        data: {
          ok: true,
          tournament_id: EVENT,
          generation: GENERATION,
          custody_id: custodyId,
          evidence_id: handId,
          permit_id: permitId,
          table_id: tableId,
          lifecycle: '3',
          hand_number: '1000042',
          state: 'accepted',
        },
        error: null,
      }));
      const permit = new F06HandPermit(
        {
          tournament_id: EVENT,
          lease_generation: GENERATION,
          table_id: tableId,
          lifecycle: '3',
          permit_id: permitId,
          hand_number: '1000042',
          custody_id: custodyId,
        },
        f06Rpc,
        () => true
      );
      (permit as any).phase = 'attempted';
      engine.f06CurrentPermit = permit;

      const rpcCalls: string[] = [];
      vi.spyOn(supabase, 'rpc').mockImplementation(((
        fnName: string,
        args: Record<string, unknown>
      ) => {
        rpcCalls.push(fnName);
        const p = Promise.resolve(
          fnName === 'fn_ca_hand_post_commit_with_f06_receipt'
            ? {
                data: {
                  ok: true,
                  hand_id: args.p_hand_id,
                  hand_number: 1000042,
                  pending_addons: 0,
                  f06_receipt: {
                    ok: true,
                    tournament_id: EVENT,
                    generation: GENERATION,
                    custody_id: custodyId,
                    evidence_id: handId,
                    permit_id: permitId,
                    table_id: tableId,
                    lifecycle: '3',
                    hand_number: '1000042',
                    state: 'accepted',
                  },
                },
                error: null,
              }
            : { data: { ok: true, hand_id: handId, hand_number: 1000042 }, error: null }
        );
        return Object.assign(p, { setHeader: () => p });
      }) as any);

      engine.prepareCombinedPostCommitF06Context?.('1000042', handId);
      const outcome = await processHandPostCommitObligations(handId);
      expect(outcome.ok).toBe(true);
      await engine.finishF06AcceptedHand('1000042', handId);

      // Single PostgREST RPC: fn_f06_finish_hand was NOT called separately!
      expect(rpcCalls).toEqual(['fn_ca_hand_post_commit_with_f06_receipt']);
      expect(f06Rpc).not.toHaveBeenCalled();
      expect(engine.f06CurrentPermit).toBeNull();

      // Verify Protocol-2 tournament-manager authority is stamped inside the combined RPC
      // even when invoked from process root, and HAND_COMMIT_RPCS includes the combined RPC.
      const instrumentsSrc = readFileSync(
        new URL('../observability/engineInstruments.ts', import.meta.url),
        'utf8'
      );
      expect(instrumentsSrc).toMatch(
        /const HAND_COMMIT_RPCS = new Set\(\[[\s\S]*?'fn_ca_hand_post_commit_with_f06_receipt'/
      );

      // N-1 fallback: if fn_ca_hand_post_commit_with_f06_receipt is absent (PGRST202),
      // falls back seamlessly to fn_ca_process_hand_post_commit_obligations + fn_f06_finish_hand!
      const handId2 = id(702);
      const permitId2 = id(803);
      const permit2 = new F06HandPermit(
        {
          tournament_id: EVENT,
          lease_generation: GENERATION,
          table_id: tableId,
          lifecycle: '3',
          permit_id: permitId2,
          hand_number: '1000043',
          custody_id: custodyId,
        },
        vi.fn(async () => ({
          data: {
            ok: true,
            tournament_id: EVENT,
            generation: GENERATION,
            custody_id: custodyId,
            evidence_id: handId2,
            permit_id: permitId2,
            table_id: tableId,
            lifecycle: '3',
            hand_number: '1000043',
            state: 'accepted',
          },
          error: null,
        })),
        () => true
      );
      (permit2 as any).phase = 'attempted';
      engine.f06CurrentPermit = permit2;

      rpcCalls.length = 0;
      vi.spyOn(supabase, 'rpc').mockImplementation(((fnName: string) => {
        rpcCalls.push(fnName);
        const p = Promise.resolve(
          fnName === 'fn_ca_hand_post_commit_with_f06_receipt'
            ? {
                data: null,
                error: {
                  code: 'PGRST202',
                  message:
                    'Could not find the function public.fn_ca_hand_post_commit_with_f06_receipt',
                },
              }
            : { data: { ok: true, hand_id: handId2, hand_number: 1000043 }, error: null }
        );
        return Object.assign(p, { setHeader: () => p });
      }) as any);

      engine.prepareCombinedPostCommitF06Context?.('1000043', handId2);
      const outcome2 = await processHandPostCommitObligations(handId2);
      expect(outcome2.ok).toBe(true);
      await engine.finishF06AcceptedHand('1000043', handId2);
      expect(rpcCalls).toEqual([
        'fn_ca_hand_post_commit_with_f06_receipt',
        'fn_ca_process_hand_post_commit_obligations',
      ]);
      expect(engine.f06CurrentPermit).toBeNull();
    } finally {
      engine.preciseTimer.dispose();
    }
  });

  it('skips redundant table_seats post-commit stack refresh queries on tournament tables when no add-ons resolved', () => {
    const settlementSrc = readFileSync(
      new URL('../engine/ServerTableEngineSettlement.ts', import.meta.url),
      'utf8'
    );
    expect(settlementSrc).toContain('!this.isTournamentTable() &&');
    expect(settlementSrc).toContain(
      'const tournamentNeedsNoEnvelopeStackRefresh =\n          this.isTournamentTable() && (resolvedAddOnCount ?? 0) === 0;'
    );
  });

  it('releases a real ServerTableEngine whose gap-balance pause was already claimed (hasClaimedTournamentMoveBoundary === true) during break recovery and single-table consolidation, while protecting break-held sources', async () => {
    const fullA = table(1, 9);
    const medB = table(2, 6);
    const shortC = table(3, 2);
    const { m, setBoard } = buildManager([fullA, medB, shortC]);

    const realA = new ServerTableEngine(fullA.tableId) as any;
    const realC = new ServerTableEngine(shortC.tableId) as any;
    try {
      realA.running = true;
      realA.handForHandResolve = () => {};
      realC.running = true;
      realC.handForHandResolve = () => {};
      m.tableEngines.set(fullA.tableId, realA);
      m.tableEngines.set(shortC.tableId, realC);

      // Simulate fullA already parked at its between-hands gate when fenced for gap rebalance:
      // parkForTournamentMove resolves true and populates claimedTournamentMovePauseOwners!
      const parkedImmediately = await realA.parkForTournamentMove(m.tournamentMoveBoundaryOwner, 0);
      expect(parkedImmediately).toBe(true);
      expect(realA.hasClaimedTournamentMoveBoundary()).toBe(true);
      m.gapBalanceFencedSources.add(fullA.tableId);
      m.gapBalanceClaimedSources.set(fullA.tableId, realA);

      // Meanwhile shortC is break-held (`heldByDurableBreak = true`) and remembered in durableTournamentBreaks:
      await realC.parkForTournamentMove(m.tournamentMoveBoundaryOwner, 0, true);
      m.durableTournamentBreaks.set(id(9050), {
        ok: true,
        break_id: id(9050),
        source_table_id: shortC.tableId,
        state: 'park_requested',
        members: [],
      });
      m.gapBalanceFencedSources.add(shortC.tableId);

      // 1) Multi-pass visitTournamentBreakPage recovery runs BEFORE prepareFreshTableBalance:
      m.isProcessingEliminations = true;
      let realAReleasedBeforeBreakRecover = false;
      delete m.visitTournamentBreakPage;
      let discoveredOnce = false;
      m.discoverTournamentBreaks = vi.fn(async () => {
        if (discoveredOnce) return [];
        discoveredOnce = true;
        return [
          {
            ok: true,
            break_id: id(9050),
            source_table_id: shortC.tableId,
            state: 'park_requested',
            members: [],
          },
        ];
      });
      m.recoverTournamentBreak = vi.fn(async () => {
        realAReleasedBeforeBreakRecover = !realA.hasTournamentMovePauseOwner(
          m.tournamentMoveBoundaryOwner
        );
      });
      setBoard([fullA, table(2, 8)]);
      await m.checkTableBalance();

      expect(realAReleasedBeforeBreakRecover).toBe(true);
      expect(realA.hasClaimedTournamentMoveBoundary()).toBe(false);
      // Break-held shortC was NEVER stripped of its break-held pause!
      expect(realC.hasTournamentMovePauseOwner(m.tournamentMoveBoundaryOwner)).toBe(true);

      // 2) Single-table / final-table consolidation (`liveTableIds.length <= 1`) also releases a parked survivor:
      m.durableTournamentBreaks.clear();
      await realA.parkForTournamentMove(m.tournamentMoveBoundaryOwner, 0);
      m.gapBalanceFencedSources.add(fullA.tableId);
      m.gapBalanceClaimedSources.set(fullA.tableId, realA);
      setBoard([fullA]);
      await m.checkTableBalance();
      expect(realA.hasTournamentMovePauseOwner(m.tournamentMoveBoundaryOwner)).toBe(false);
      expect(m.gapBalanceFencedSources.has(fullA.tableId)).toBe(false);
    } finally {
      realA.preciseTimer.dispose();
      realC.preciseTimer.dispose();
    }
  });
});
