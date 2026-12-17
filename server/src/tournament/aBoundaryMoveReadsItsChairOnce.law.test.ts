/**
 * LAW: A BOUNDARY MOVE READS ITS CHAIR ONCE (2026-12-17).
 *
 * A table that moves a player out at its hand boundary is parked until the
 * move commits, and its rest is already running. Production 2026-12-16/17:
 * 1,195 hands dealt by a table that had just moved a player out, 380 of them
 * (32%) more than 250 ms after the owed rest; the park to the next HAND_START
 * ran p50 1.26 s of a 1.5 s rest. The plan prepared under the hold was usable
 * at only 18 of 98 parks, so 4 of 5 parked sources read the board at the
 * boundary and then read the same destination again "at the door", about
 * 90 ms later, before the move was even sent.
 *
 * The law: when the boundary drain read its board itself, that read is the
 * read at the door. The first move into each destination takes its chair from
 * it while it is at most DOOR_BOARD_MAX_AGE_MS old; a prepared plan, an older
 * board, a second move into one destination and a destination a break claimed
 * meanwhile all read at the door exactly as before
 * (aMoveTakesAChairThatIsFreeWhenItLands.law.test.ts). The database door stays
 * the authority: a chair lost in that window is refused, rolled back, and
 * retried on a fresh read with a new request id.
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

import { TournamentManager } from './TournamentManager.js';
import { TournamentSeatMoveRefusedError } from './tournamentSeatMoveRpc.js';
import type { BalancerTable } from '../engine/TableBalancer.js';
import {
  __resetGapBalanceMetricsForTests,
  gapBalancePrometheusLines,
} from '../observability/gapBalanceMetrics.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TOURNAMENT_ID = id(1);
const SOURCE_ID = id(2);
const DESTINATION_ID = id(3);
const SECOND_DESTINATION_ID = id(4);
const PLAYER = id(5);
const SECOND_PLAYER = id(6);
const MAX_AGE = TournamentManager.DOOR_BOARD_MAX_AGE_MS;

function receipt(input: any): any {
  return {
    requestId: input.requestId,
    tournamentId: input.tournamentId,
    userId: input.userId,
    sourceTableId: input.sourceTableId,
    destinationTableId: input.destinationTableId,
    sourceSeatId: id(7),
    destinationSeatId: id(8),
    sourceSeatNumber: 2,
    destinationSeatNumber: input.destinationSeatNumber,
    stack: 100,
    movedAt: '2026-12-17T15:00:00.000Z',
    replayed: false,
    sourceMode: input.sourceMode,
  };
}

function destination(seats: number[], reserved: number[] = [], tableId = DESTINATION_ID) {
  return {
    tableId,
    playerCount: seats.length,
    maxSeats: 9,
    buttonSeat: 0,
    reservedSeats: reserved,
    players: seats.map((seat, i) => ({ userId: `p${i}`, stack: 100, seat })),
  } satisfies BalancerTable;
}

/** The door harness of aMoveTakesAChairThatIsFreeWhenItLands.law.test.ts. */
function door(doorReads: Array<BalancerTable[] | null>) {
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
  const queue = [...doorReads];
  manager.loadBalancerTables = vi.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]));
  return { manager };
}

const move = (toSeat = 3, playerId = PLAYER, toTableId = DESTINATION_ID) => ({
  playerId,
  fromTableId: SOURCE_ID,
  fromSeat: 2,
  toTableId,
  toSeat,
  reason: 'Balance: source to destination',
  sourceHops: null,
});

const freshBoard = (tables: BalancerTable[], ageMs = 0) => ({
  readAtMs: Date.now() - ageMs,
  tables,
});

const sources = () => {
  const out = gapBalancePrometheusLines({ parked: 0, oldestMs: 0 }).join('\n');
  const read = (source: string) =>
    Number(
      new RegExp(
        `poker_tournament_move_door_chair_source_total\\{source="${source}"\\} (\\d+)`
      ).exec(out)?.[1]
    );
  return {
    boundary_board: read('boundary_board'),
    door_read: read('door_read'),
    batch_read: read('batch_read'),
  };
};

beforeEach(() => {
  moveRpc.mockReset();
  reportError.mockReset();
  __resetGapBalanceMetricsForTests();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the boundary drain's own board is the read at the door", () => {
  it('sends the move on the board just read, with no second read', async () => {
    const { manager } = door([[destination([1, 2, 3, 4])]]);
    moveRpc.mockImplementation(async (input: any) => receipt(input));
    await expect(
      manager.executePlayerMoves([move(3)], freshBoard([destination([1, 2])]))
    ).resolves.toBe(1);
    expect(manager.loadBalancerTables).not.toHaveBeenCalled();
    expect(moveRpc).toHaveBeenCalledTimes(1);
    expect(moveRpc.mock.calls[0][0].destinationSeatNumber).toBe(3);
    expect(sources()).toEqual({ boundary_board: 1, door_read: 0, batch_read: 0 });
  });

  it('never sends a chair the board shows taken or roster-held', async () => {
    const { manager } = door([[destination([1, 2])]]);
    moveRpc.mockImplementation(async (input: any) => receipt(input));
    await expect(
      manager.executePlayerMoves([move(3)], freshBoard([destination([1, 2, 3], [4])]))
    ).resolves.toBe(1);
    expect(manager.loadBalancerTables).not.toHaveBeenCalled();
    expect(moveRpc.mock.calls[0][0].destinationSeatNumber).toBe(5);
  });

  it('reads at the door when no board was read at this boundary (a prepared plan, a sweep)', async () => {
    const { manager } = door([[destination([1, 2])]]);
    moveRpc.mockImplementation(async (input: any) => receipt(input));
    await expect(manager.executePlayerMoves([move(3)])).resolves.toBe(1);
    expect(manager.loadBalancerTables).toHaveBeenCalledTimes(1);
    expect(manager.loadBalancerTables.mock.calls[0][1]).toBe('moveChairAtTheDoor');
    expect(sources()).toEqual({ boundary_board: 0, door_read: 1, batch_read: 0 });
  });

  it.each([MAX_AGE + 1, 5_000, -60_000])(
    'reads at the door when the board is not fresh (age %i ms)',
    async (ageMs) => {
      // The door shows seat 3 taken since the old board: the fresh read wins.
      const { manager } = door([[destination([1, 2, 3])]]);
      moveRpc.mockImplementation(async (input: any) => receipt(input));
      await expect(
        manager.executePlayerMoves([move(3)], freshBoard([destination([1, 2])], ageMs))
      ).resolves.toBe(1);
      expect(manager.loadBalancerTables).toHaveBeenCalledTimes(1);
      expect(moveRpc.mock.calls[0][0].destinationSeatNumber).toBe(4);
    }
  );

  it('a board exactly at the age limit still stands in for the door read', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    const { manager } = door([[destination([1, 2, 3])]]);
    moveRpc.mockImplementation(async (input: any) => receipt(input));
    await expect(
      manager.executePlayerMoves([move(3)], freshBoard([destination([1, 2])], MAX_AGE))
    ).resolves.toBe(1);
    expect(manager.loadBalancerTables).not.toHaveBeenCalled();
  });

  it('reads at the door when the board does not hold the destination', async () => {
    const { manager } = door([[destination([1, 2])]]);
    moveRpc.mockImplementation(async (input: any) => receipt(input));
    await expect(
      manager.executePlayerMoves(
        [move(3)],
        freshBoard([destination([1, 2], [], SECOND_DESTINATION_ID)])
      )
    ).resolves.toBe(1);
    expect(manager.loadBalancerTables).toHaveBeenCalledTimes(1);
  });

  it.each(['destination', 'source'])(
    'reads at the door when a break claimed the destination as its %s after the board was read',
    async (role) => {
      const { manager } = door([[destination([1, 2])]]);
      manager.durableTournamentBreaks = new Map([
        [
          'break',
          {
            break_id: 'break',
            source_table_id: role === 'source' ? DESTINATION_ID : id(90),
            members:
              role === 'destination'
                ? [{ destination_table_id: DESTINATION_ID, winner_request_id: null }]
                : [],
          },
        ],
      ]);
      moveRpc.mockImplementation(async (input: any) => receipt(input));
      await manager.executePlayerMoves([move(3)], freshBoard([destination([1, 2])]));
      expect(manager.loadBalancerTables).toHaveBeenCalledTimes(1);
      expect(manager.loadBalancerTables.mock.calls[0][1]).toBe('moveChairAtTheDoor');
    }
  );

  it('the second move into one destination reads at the door, after the first has landed', async () => {
    const { manager } = door([[destination([1, 2, 3])]]);
    const order: string[] = [];
    manager.loadBalancerTables.mockImplementation(async () => {
      order.push('door_read');
      return [destination([1, 2, 3])];
    });
    moveRpc.mockImplementation(async (input: any) => {
      order.push(`move:${input.destinationSeatNumber}`);
      return receipt(input);
    });
    await expect(
      manager.executePlayerMoves(
        [move(3, PLAYER), move(4, SECOND_PLAYER)],
        freshBoard([destination([1, 2])])
      )
    ).resolves.toBe(2);
    expect(order).toEqual(['move:3', 'door_read', 'move:4']);
    expect(sources()).toEqual({ boundary_board: 1, door_read: 1, batch_read: 0 });
  });

  it('two destinations on one fresh board need no door read at all', async () => {
    const { manager } = door([[destination([1, 2])]]);
    moveRpc.mockImplementation(async (input: any) => receipt(input));
    await expect(
      manager.executePlayerMoves(
        [move(3, PLAYER), move(5, SECOND_PLAYER, SECOND_DESTINATION_ID)],
        freshBoard([destination([1, 2]), destination([1, 2], [], SECOND_DESTINATION_ID)])
      )
    ).resolves.toBe(2);
    expect(manager.loadBalancerTables).not.toHaveBeenCalled();
    expect(moveRpc.mock.calls.map((c) => c[0].destinationSeatNumber).sort()).toEqual([3, 5]);
    expect(sources()).toEqual({ boundary_board: 2, door_read: 0, batch_read: 0 });
  });

  it('a chair lost after the board read is refused, then retried on a fresh read with a new request id', async () => {
    const { manager } = door([[destination([1, 2, 3])]]);
    moveRpc
      .mockImplementationOnce(async () => {
        throw new TournamentSeatMoveRefusedError('tournament move destination seat is occupied');
      })
      .mockImplementation(async (input: any) => receipt(input));
    await expect(
      manager.executePlayerMoves([move(3)], freshBoard([destination([1, 2])]))
    ).resolves.toBe(1);
    expect(moveRpc).toHaveBeenCalledTimes(2);
    const [first, second] = moveRpc.mock.calls.map((c) => c[0]);
    expect(first.destinationSeatNumber).toBe(3);
    expect(second.destinationSeatNumber).toBe(4);
    expect(second.requestId).not.toBe(first.requestId);
    expect(manager.loadBalancerTables).toHaveBeenCalledTimes(1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a full destination on the fresh board waits for the next pass without a request', async () => {
    const { manager } = door([[destination([1, 2])]]);
    const full = { ...destination([1, 2, 3, 4, 5, 6]), maxSeats: 6 };
    await expect(manager.executePlayerMoves([move(3)], freshBoard([full]))).resolves.toBe(0);
    expect(moveRpc).not.toHaveBeenCalled();
    expect(manager.loadBalancerTables).not.toHaveBeenCalled();
    expect(manager.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
  });
});

describe('only a board read at this boundary is handed to the door', () => {
  const GENERATION = id(9);
  function table(n: number, players: number): BalancerTable {
    return {
      tableId: id(2000 + n),
      playerCount: players,
      maxSeats: 9,
      players: Array.from({ length: players }, (_, i) => ({
        userId: id(3000 + n * 10 + i),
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
  /** The drain harness of aBoundaryMoveIsPlannedUnderTheHold.law.test.ts. */
  function drain(board: BalancerTable[]) {
    const m: any = new TournamentManager(
      TOURNAMENT_ID,
      {} as any,
      GENERATION,
      performance.now() + 60_000
    );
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
    m.isFinalTable = true;
    m.isOnBreak = () => false;
    m.gameServer = { ownsTournamentTableEngine: () => true };
    m.broadcast = vi.fn(async () => true);
    const engines = new Map<string, ReturnType<typeof fakeEngine>>();
    for (const t of board) engines.set(t.tableId, fakeEngine());
    m.tableEngines = engines;
    m.waitForHandComplete = vi.fn(async (tableId: string) => !engines.get(tableId)!.dealing);
    m.liveTournamentTableIdsWithPlayers = vi.fn(async () =>
      board.filter((t) => t.playerCount > 0).map((t) => t.tableId)
    );
    m.loadBalancerTables = vi.fn(async (ids: string[]) =>
      board
        .filter((t) => ids.includes(t.tableId))
        .map((t) => ({ ...t, players: t.players.map((p) => ({ ...p })) }))
    );
    m.executePlayerMoves = vi.fn(async (moves: unknown[]) => moves.length);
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
    return { m, park, settleHand };
  }
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };

  it('a drain that read the board itself hands that exact board, untouched by the plan', async () => {
    const big = table(0, 8);
    const short = table(1, 3);
    const { m, park, settleHand } = drain([big, short]);
    await m.checkTableBalance();
    settleHand(big);
    await settle();
    // The prepared plan is void: the park reads the board fresh.
    m.balanceBoardEpoch++;
    park(big.tableId);
    const before = Date.now();
    await m.balanceParkedGapSources();
    expect(m.executePlayerMoves).toHaveBeenCalledTimes(1);
    const [moves, boundaryBoard] = m.executePlayerMoves.mock.calls[0];
    expect(moves.length).toBeGreaterThan(0);
    expect(boundaryBoard.readAtMs).toBeGreaterThanOrEqual(before);
    expect(boundaryBoard.readAtMs).toBeLessThanOrEqual(Date.now());
    // As read: 8 and 3, not the 6 and 5 the plan moves toward.
    const counts = Object.fromEntries(
      boundaryBoard.tables.map((t: BalancerTable) => [t.tableId, t.players.length])
    );
    expect(counts).toEqual({ [big.tableId]: 8, [short.tableId]: 3 });
    for (const planned of moves) {
      const dest = boundaryBoard.tables.find((t: BalancerTable) => t.tableId === planned.toTableId);
      expect(dest.players.map((p: { seat: number }) => p.seat)).not.toContain(planned.toSeat);
    }
  });

  it('a drain that used the plan prepared under the hold hands no board: the door reads', async () => {
    const big = table(0, 8);
    const short = table(1, 3);
    const { m, park, settleHand } = drain([big, short]);
    await m.checkTableBalance();
    settleHand(big);
    await settle();
    park(big.tableId);
    await m.balanceParkedGapSources();
    expect(m.executePlayerMoves).toHaveBeenCalledTimes(1);
    expect(m.executePlayerMoves.mock.calls[0][1]).toBeUndefined();
  });
});

describe('the limits are pinned', () => {
  const MANAGER = readFileSync(
    fileURLToPath(new URL('./TournamentManager.ts', import.meta.url)),
    'utf8'
  );
  it('the board may stand in for the door read for at most 150 ms', () => {
    expect(TournamentManager.DOOR_BOARD_MAX_AGE_MS).toBeGreaterThan(0);
    expect(TournamentManager.DOOR_BOARD_MAX_AGE_MS).toBeLessThanOrEqual(150);
  });
  it('the board is passed from exactly one place: the boundary drain', () => {
    expect(MANAGER.match(/this\.executePlayerMoves\(ready, boundaryBoard\)/g)).toHaveLength(1);
    expect(MANAGER.match(/this\.executePlayerMoves\([^)]*,[^)]*\)/g)).toHaveLength(1);
    // The time is taken when the fresh read answers, never for a prepared plan.
    const fresh = MANAGER.indexOf(
      "await this.loadBalancerTables(liveTableIds, 'balanceAtBoundary')"
    );
    const stamp = MANAGER.indexOf('boardReadAtMs = Date.now();', fresh);
    expect(fresh).toBeGreaterThan(-1);
    expect(stamp).toBeGreaterThan(fresh);
    expect(stamp - fresh).toBeLessThan(120);
    expect(MANAGER.match(/boardReadAtMs = Date\.now\(\);/g)).toHaveLength(1);
  });
  it('a door-labelled read still never takes a prefetched board', () => {
    expect(MANAGER).toContain("'moveChairAtTheDoor',\n    'breakReplacement',");
  });
});
