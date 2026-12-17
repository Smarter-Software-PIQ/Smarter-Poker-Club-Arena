/**
 * THE DESTINATION IS READ ONCE PER MOVE (2026-12-17).
 *
 * A balance move read its destination twice: once in the board its plan was
 * made from, and again at the door (`moveChairAtTheDoor`: the destination's
 * tables, table_seats and tournament_players rows) after the source had
 * parked, while that source could not deal. Production 2026-12-17, event
 * 7558682b, 18:24:15-18:24:21 UTC: six moves into table 6fd6fc8c, each one
 * preceded by its own three-request door read of that single table (110 to
 * 150 ms on the parked source's clock), after the board had been read.
 * Tournament hands after a seat move ran p95 1,422 ms at 09:10 CST.
 *
 * The law: when the plan's board is still the board (same board epoch, no
 * seat landed on that destination since its reads began, and either the
 * entry window is closed or the board was read moments ago), the move door
 * takes its chair from that board and reads nothing. Every other case reads
 * the door exactly as before, and a chair lost at the database door is read
 * fresh exactly once. A destination a durable break holds now waits, as a
 * door read would have made it wait.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const moveRpc = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
vi.mock('./tournamentSeatMoveRpc.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tournamentSeatMoveRpc.js')>();
  return { ...actual, moveTournamentPlayerAtomically: moveRpc };
});
vi.mock('../services/errorReporter.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, reportError };
});

import { TournamentManager, type PlannedFromBoard } from './TournamentManager.js';
import { TournamentSeatMoveRefusedError } from './tournamentSeatMoveRpc.js';
import type { BalancerTable } from '../engine/TableBalancer.js';

const TOURNAMENT_ID = '00000000-0000-4000-8000-0000000000c1';
const SOURCE_ID = '00000000-0000-4000-8000-0000000000c2';
const DESTINATION_ID = '00000000-0000-4000-8000-0000000000c3';
const OTHER_DESTINATION_ID = '00000000-0000-4000-8000-0000000000c8';
const PLAYER = '00000000-0000-4000-8000-0000000000c4';
const SECOND_PLAYER = '00000000-0000-4000-8000-0000000000c9';

function receipt(input: any): any {
  return {
    requestId: input.requestId,
    tournamentId: input.tournamentId,
    userId: input.userId,
    sourceTableId: input.sourceTableId,
    destinationTableId: input.destinationTableId,
    sourceSeatId: '00000000-0000-4000-8000-0000000000c6',
    destinationSeatId: '00000000-0000-4000-8000-0000000000c7',
    sourceSeatNumber: 2,
    destinationSeatNumber: input.destinationSeatNumber,
    stack: 100,
    movedAt: '2026-12-17T18:24:15.000Z',
    replayed: false,
    sourceMode: input.sourceMode,
  };
}

function destination(
  seats: number[],
  reserved: number[] = [],
  tableId = DESTINATION_ID
): BalancerTable {
  return {
    tableId,
    playerCount: seats.length,
    maxSeats: 9,
    buttonSeat: 0,
    reservedSeats: reserved,
    players: seats.map((seat, i) => ({ userId: `p${i}`, stack: 100, seat })),
  };
}

function harness(doorReads: BalancerTable[][], entryClosed = true) {
  const engine = {
    parkForTournamentMove: vi.fn().mockResolvedValue(true),
    releaseTournamentMovePause: vi.fn(),
    executeTournamentMoveAtBoundary: vi.fn(async (_o: string, op: () => Promise<any>) => op()),
    hasReleasedProcessOwnership: vi.fn(() => true),
    hasClaimedTournamentMoveBoundary: vi.fn(() => false),
    presenceForTournamentMove: vi.fn(() => null),
  };
  const gameServer = {
    getTableEngine: vi.fn(() => engine),
    ownsTournamentTableEngine: vi.fn(() => true),
  };
  const manager = new TournamentManager(TOURNAMENT_ID, gameServer as never) as any;
  manager.running = true;
  manager.eliminationSweepSignal = null;
  manager.eliminationSweepDeadlineAt = 0;
  manager.tableEngines = new Map([[SOURCE_ID, engine]]);
  manager.requestUrgentEliminationSweepAfter = vi.fn();
  manager.tournamentEntryWindowClosed = entryClosed;
  const queue = [...doorReads];
  manager.loadBalancerTables = vi.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]));
  const doorReadCount = () =>
    manager.loadBalancerTables.mock.calls.filter(
      (call: unknown[]) => call[1] === 'moveChairAtTheDoor'
    ).length;
  const planned = (tables: BalancerTable[], ageMs = 100): PlannedFromBoard => ({
    tables,
    epoch: manager.balanceBoardEpoch,
    readAtMs: NOW - ageMs,
  });
  return { manager, planned, doorReadCount };
}

const move = (toSeat = 3, toTableId = DESTINATION_ID, playerId = PLAYER) => ({
  playerId,
  fromTableId: SOURCE_ID,
  fromSeat: 2,
  toTableId,
  toSeat,
  reason: 'Balance: source to destination',
  sourceHops: null,
});

const occupied = () =>
  new TournamentSeatMoveRefusedError('tournament move destination seat is occupied');

// The clock is pinned: every age in this law is measured from NOW, and the
// engine's own reads of the clock (board age, landing times, the prepared
// plan's timestamp) see the same instant.
const NOW = Date.UTC(2026, 11, 17, 18, 24, 15, 205);

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  moveRpc.mockReset();
  reportError.mockReset();
  moveRpc.mockImplementation(async (input: any) => receipt(input));
});
afterEach(() => vi.restoreAllMocks());

describe('the destination is read once per move', () => {
  it('takes the planned chair from the plan board and reads nothing at the door', async () => {
    const { manager, planned, doorReadCount } = harness([[destination([1, 2])]]);
    await expect(
      manager.executePlayerMoves([move(3)], planned([destination([1, 2])]))
    ).resolves.toBe(1);
    expect(doorReadCount()).toBe(0);
    expect(manager.loadBalancerTables).not.toHaveBeenCalled();
    expect(moveRpc).toHaveBeenCalledTimes(1);
    expect(moveRpc.mock.calls[0][0].destinationSeatNumber).toBe(3);
  });

  it('a source shedding to two destinations reads neither of them again', async () => {
    const { manager, planned } = harness([[destination([1, 2])]]);
    const board = [destination([1, 2]), destination([1], [], OTHER_DESTINATION_ID)];
    await expect(
      manager.executePlayerMoves(
        [move(3), move(2, OTHER_DESTINATION_ID, SECOND_PLAYER)],
        planned(board)
      )
    ).resolves.toBe(2);
    expect(manager.loadBalancerTables).not.toHaveBeenCalled();
    expect(moveRpc.mock.calls.map((c) => c[0].destinationSeatNumber).sort()).toEqual([2, 3]);
  });

  it('two planned chairs at one destination in one batch are both taken from the board', async () => {
    const { manager, planned } = harness([[destination([1, 2])]]);
    await expect(
      manager.executePlayerMoves(
        [move(3), move(4, DESTINATION_ID, SECOND_PLAYER)],
        planned([destination([1, 2])])
      )
    ).resolves.toBe(2);
    expect(manager.loadBalancerTables).not.toHaveBeenCalled();
    expect(moveRpc.mock.calls.map((c) => c[0].destinationSeatNumber)).toEqual([3, 4]);
  });

  it('while entries are open, a board read moments ago is trusted and an older one is read again once', async () => {
    const fresh = harness([[destination([1, 2])]], false);
    await fresh.manager.executePlayerMoves([move(3)], fresh.planned([destination([1, 2])], 500));
    expect(fresh.doorReadCount()).toBe(0);

    const older = harness([[destination([1, 2, 3])]], false);
    await older.manager.executePlayerMoves([move(3)], older.planned([destination([1, 2])], 3_000));
    expect(older.doorReadCount()).toBe(1);
    // The late registrant who took chair 3 is seen, as before.
    expect(moveRpc.mock.calls.at(-1)![0].destinationSeatNumber).toBe(4);
  });

  it('once entries are closed, the board is trusted as long as the prepared plan is, and no longer', async () => {
    const within = harness([[destination([1, 2])]]);
    await within.manager.executePlayerMoves(
      [move(3)],
      within.planned([destination([1, 2])], 10_000)
    );
    expect(within.doorReadCount()).toBe(0);

    const beyond = harness([[destination([1, 2])]]);
    await beyond.manager.executePlayerMoves(
      [move(3)],
      beyond.planned([destination([1, 2])], 16_000)
    );
    expect(beyond.doorReadCount()).toBe(1);
  });

  it('a board whose epoch has moved (sweep, seat-move batch, new bust) is read again once', async () => {
    const { manager, planned, doorReadCount } = harness([[destination([1, 2])]]);
    const board = planned([destination([1, 2])]);
    manager.balanceBoardEpoch++;
    await manager.executePlayerMoves([move(3)], board);
    expect(doorReadCount()).toBe(1);
  });

  it('a seat that landed on the destination after the board was read sends the door to read it', async () => {
    const { manager, planned, doorReadCount } = harness([[destination([1, 2, 3])]]);
    const board = planned([destination([1, 2])]);
    // A break member (or any certified receipt) lands in chair 3 meanwhile.
    manager.emitTournamentSeatMovedEvent('elsewhere', DESTINATION_ID, 'someone', {
      sourceSeatNumber: 1,
      destinationSeatNumber: 3,
    });
    await manager.executePlayerMoves([move(3)], board);
    expect(doorReadCount()).toBe(1);
    expect(moveRpc.mock.calls[0][0].destinationSeatNumber).toBe(4);
  });

  it('a planned chair the board does not show free is never swapped from the board', async () => {
    const { manager, planned, doorReadCount } = harness([[destination([1, 2, 3])]]);
    await manager.executePlayerMoves([move(3)], planned([destination([1, 2, 3])]));
    expect(doorReadCount()).toBe(1);
    expect(moveRpc.mock.calls[0][0].destinationSeatNumber).toBe(4);
  });

  it('a chair lost at the database door is read fresh exactly once, and that destination stays fresh', async () => {
    const { manager, planned, doorReadCount } = harness([
      [destination([1, 2, 3])],
      [destination([1, 2, 3, 4])],
    ]);
    moveRpc
      .mockImplementationOnce(async () => {
        throw occupied();
      })
      .mockImplementation(async (input: any) => receipt(input));
    await expect(
      manager.executePlayerMoves(
        [move(3), move(5, DESTINATION_ID, SECOND_PLAYER)],
        planned([destination([1, 2])])
      )
    ).resolves.toBe(2);
    // One read after the refusal; the second mover into the same destination
    // then reads fresh too instead of trusting the board the first one lost on.
    expect(doorReadCount()).toBe(2);
    expect(moveRpc.mock.calls.map((c) => c[0].destinationSeatNumber)).toEqual([3, 4, 5]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a destination a durable break holds now waits for the next pass without a read or a request', async () => {
    const { manager, planned } = harness([[destination([1, 2])]]);
    manager.durableTournamentBreaks.set('break-1', {
      break_id: 'break-1',
      source_table_id: 'some-source',
      members: [{ destination_table_id: DESTINATION_ID, winner_request_id: null }],
    });
    await expect(
      manager.executePlayerMoves([move(3)], planned([destination([1, 2])]))
    ).resolves.toBe(0);
    expect(manager.loadBalancerTables).not.toHaveBeenCalled();
    expect(moveRpc).not.toHaveBeenCalled();
    expect(manager.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
  });

  it('a move with no plan board reads the door exactly as before', async () => {
    const { manager, doorReadCount } = harness([[destination([1, 2])]]);
    await manager.executePlayerMoves([move(3)]);
    expect(doorReadCount()).toBe(1);
  });
});

describe('a parked gap source: the board read under the hold is the only destination read', () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const table = (n: number, players: number): BalancerTable => ({
    tableId: id(2000 + n),
    playerCount: players,
    maxSeats: 9,
    players: Array.from({ length: players }, (_, i) => ({
      userId: id(3000 + n * 10 + i),
      stack: 10_000,
      seat: i + 1,
    })),
  });

  function gapManager(board: BalancerTable[], entryClosed: boolean) {
    const m: any = new TournamentManager(id(1), {} as any, id(9), performance.now() + 60_000);
    m.running = true;
    m.lifecycleEpoch.begin();
    m.eliminationSweepDeadlineAt = 0;
    m.eliminationMutationAllowed = () => true;
    m.requestUrgentEliminationSweepAfter = vi.fn();
    m.requestEliminationSweep = vi.fn();
    m.recoverF06OriginalAdmissions = vi.fn(async () => {});
    m.visitTournamentBreakPage = vi.fn(async () => true);
    m.redrivePendingTournamentSeatMoveOutcomes = vi.fn(async () => true);
    m.redrivePendingTournamentSeatMoveOutcomesOwned = vi.fn(async () => true);
    m.tournamentBreakDiscoveryComplete = true;
    m.tournamentEntryWindowClosed = entryClosed;
    m.isFinalTable = true;
    m.isOnBreak = () => false;
    m.gameServer = { ownsTournamentTableEngine: () => true };
    m.broadcast = vi.fn(async () => true);
    const engines = new Map<string, any>();
    for (const t of board)
      engines.set(t.tableId, {
        dealing: true,
        parkForTournamentMove: vi.fn(async () => false),
        releaseTournamentMovePause: vi.fn(),
        awaitsTournamentMoveClaim: vi.fn(() => false),
        hasClaimedTournamentMoveBoundary: vi.fn(() => false),
        isBetweenHands: () => false,
        hasSettlementInFlight: () => false,
        getCurrentButtonSeat: () => 0,
        wakeWaitingForPlayers: vi.fn(),
      });
    m.tableEngines = engines;
    m.waitForHandComplete = vi.fn(async (tableId: string) => !engines.get(tableId)!.dealing);
    m.liveTournamentTableIdsWithPlayers = vi.fn(async () => board.map((t) => t.tableId));
    m.loadBalancerTables = vi.fn(async (ids: string[]) =>
      board
        .filter((t) => ids.includes(t.tableId))
        .map((t) => ({ ...t, players: t.players.map((p) => ({ ...p })) }))
    );
    m.runWithTournamentSeatMoveAuthority = async (fn: () => Promise<number>) => fn();
    m.claimTournamentMoveBoundary = vi.fn(async (move: { fromTableId: string }) => ({
      engine: engines.get(move.fromTableId),
      sourceMode: 'live_source',
    }));
    m.requestTournamentSeatMoveAtBoundary = vi.fn(async (input: any) => ({
      requestId: input.requestId,
      sourceSeatNumber: 1,
      destinationSeatNumber: input.destinationSeatNumber,
    }));
    vi.spyOn(m.committedSeatShow, 'moved').mockImplementation(() => {});
    const park = (tableId: string) => {
      const engine = engines.get(tableId)!;
      engine.dealing = false;
      engine.awaitsTournamentMoveClaim.mockReturnValue(true);
    };
    const settleHand = (t: BalancerTable) =>
      m.onManagedHandSettled(
        t.tableId,
        engines.get(t.tableId),
        t.players.map((p) => ({ user_id: p.userId, stack: p.stack }))
      );
    const readsBy = (label: string) =>
      m.loadBalancerTables.mock.calls.filter((call: unknown[]) => call[1] === label).length;
    return { m, park, settleHand, readsBy };
  }

  const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };

  it.each([
    ['closed', true],
    ['open, inside the moments-ago window', false],
  ] as const)(
    'entries %s: the park sends the move with no destination read of its own',
    async (_label, entryClosed) => {
      const big = table(0, 8);
      const short = table(1, 3);
      const { m, park, settleHand, readsBy } = gapManager([big, short], entryClosed);
      await m.checkTableBalance();
      expect(m.gapBalanceFencedSources.has(big.tableId)).toBe(true);
      m.loadBalancerTables.mockClear();
      settleHand(big);
      await settle();
      expect(readsBy('balancePrepared')).toBe(1);

      park(big.tableId);
      expect(m.claimGapBalanceAtBoundary(big.tableId)).toBe(true);
      await settle();
      expect(m.requestTournamentSeatMoveAtBoundary).toHaveBeenCalledTimes(2);
      expect(readsBy('moveChairAtTheDoor')).toBe(0);
      expect(readsBy('balanceAtBoundary')).toBe(0);
      expect(m.loadBalancerTables).toHaveBeenCalledTimes(1);
      const chairs = m.requestTournamentSeatMoveAtBoundary.mock.calls.map(
        (call: any[]) => call[0].destinationSeatNumber
      );
      expect(new Set(chairs).size).toBe(2);
      for (const chair of chairs) expect(short.players.map((p) => p.seat)).not.toContain(chair);
    }
  );

  it('entries open and the prepared board older than moments ago: the door reads it once', async () => {
    const big = table(0, 8);
    const short = table(1, 3);
    const { m, park, settleHand, readsBy } = gapManager([big, short], false);
    await m.checkTableBalance();
    settleHand(big);
    await settle();
    m.preparedBoundaryPlan.preparedAtMs -= 5_000;
    m.loadBalancerTables.mockClear();
    park(big.tableId);
    m.claimGapBalanceAtBoundary(big.tableId);
    await settle();
    expect(m.requestTournamentSeatMoveAtBoundary).toHaveBeenCalledTimes(2);
    // Two moves into the one short table: each reads the door, as before.
    expect(readsBy('moveChairAtTheDoor')).toBe(2);
  });
});

describe('both balance paths hand the door the board they planned from', () => {
  const src = readFileSync(
    fileURLToPath(new URL('./TournamentManager.ts', import.meta.url)),
    'utf8'
  );
  const body = (signature: string): string => {
    const start = src.indexOf(signature);
    expect(start, signature).toBeGreaterThanOrEqual(0);
    const open = src.indexOf('{\n', start);
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
    }
    throw new Error(`unterminated ${signature}`);
  };

  it('the parked gap source passes its prepared or boundary board', () => {
    const gap = body('private async balanceParkedGapSourcesHighPriority(');
    expect(gap).toMatch(
      /executePlayerMoves\(ready, \{\s*tables,\s*epoch: boardEpoch,\s*readAtMs: boardReadAtMs,?\s*\}\)/
    );
    expect(gap).toContain('boardEpoch = prepared.epoch');
    expect(gap).toContain('boardReadAtMs = prepared.readAtMs');
  });

  it("the sweep's balance stage passes the board its moves were calculated from", () => {
    const sweep = body('private async prepareFreshTableBalance(');
    expect(sweep).toMatch(
      /executePlayerMoves\(safeMoves, \{\s*tables: freshTables,\s*epoch: freshBoardEpoch,\s*readAtMs: freshBoardReadAtMs,?\s*\}\)/
    );
    expect(sweep).toContain('this.tableBalancer.calculateMoves(\n          freshTables,');
  });

  it('every certified landing is recorded for the door', () => {
    const emit = body('protected emitTournamentSeatMovedEvent(');
    expect(emit).toContain('this.seatLandedAt.set(toTableId');
  });
});
