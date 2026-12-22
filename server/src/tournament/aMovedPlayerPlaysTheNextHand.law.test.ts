/**
 * LAW: a moved tournament player plays the next hand, and a table break stays
 * fast (2026-12-22, Nightly 35K 18f7c294 and table 84).
 *
 * Four things made a moved player wait after the parked-table fix, and each is
 * pinned here at the line that caused it:
 *   1. the last look before a deal answered "no change" for every tournament
 *      table, and the pre-warmed roster could be older than the arrival;
 *   2. nothing told a destination that a player was already in transit;
 *   3. a break read its inputs one after another, and only once it had parked;
 *   4. the rebuy step held a table that parked to break for up to a second.
 *
 * Section 5 is the speed test: a break is run against a database whose every
 * answer takes a fixed 200 ms on a simulated clock, and the build fails when
 * it needs more round trips than it does today.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  reportWarning: vi.fn(),
}));
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import { TournamentManager } from './TournamentManager.js';
import { TournamentManagerEliminations } from './TournamentManagerEliminations.js';
import { supabase } from '../services/supabase.js';
import {
  announceSeatArrival,
  expectedSeatArrivals,
  noteSeatArrival,
  resetSeatBoundarySignalsForTest,
  seatArrivalGeneration,
  settleSeatArrival,
} from '../cluster/seatBoundarySignals.js';
import {
  movedPlayerHandsMissedTotal,
  movedPlayerWaitMs,
  movedPlayersWaitingForTest,
  noteHandStartedForMovedPlayers,
  noteTournamentPlayerMoved,
} from '../observability/movedPlayerWait.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const START = Date.UTC(2026, 11, 22, 4, 26, 0);
const TABLE = id(700);

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  resetSeatBoundarySignalsForTest();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function tournamentEngine() {
  const engine = Object.create(ServerTableEngine.prototype) as any;
  engine.tableId = TABLE;
  engine.running = true;
  engine.isTournamentTable = () => true;
  engine.lifecycleCanMutate = () => true;
  engine.isNextHandPaused = () => false;
  engine.setLoopPhase = vi.fn();
  engine.nextHandNotBeforeMs = START + 1_500;
  engine.seatArrivalGenerationAtRoster = seatArrivalGeneration(TABLE);
  engine.tableTimeout = (_name: string, fn: () => void, ms: number) => setTimeout(fn, ms);
  return engine;
}

describe('1. an arrival before the deal is in the deal', () => {
  it('takes the last look, a bounded number of times for one hand', () => {
    const engine = tournamentEngine();
    expect(engine.seatBoundaryChangedUnderRest()).toBe(false);
    for (let look = 0; look < 2; look++) {
      noteSeatArrival(TABLE);
      expect(engine.seatBoundaryChangedUnderRest()).toBe(true);
      engine.captureSeatArrivalGeneration();
    }
    noteSeatArrival(TABLE);
    // The players already seated are never kept waiting by a stream of arrivals.
    expect(engine.seatBoundaryChangedUnderRest()).toBe(false);
    engine.resetTournamentArrivalBudget();
    expect(engine.seatBoundaryChangedUnderRest()).toBe(true);
  });

  it('throws away a pre-warmed roster that an arrival has made old', () => {
    const engine = tournamentEngine();
    engine.maintenancePaused = false;
    engine.terminalCloseoutPaused = false;
    engine.tournamentMovePauseOwners = new Set();
    const roster = Promise.resolve([]);
    const warm = () => ({
      at: Date.now(),
      arrivalGeneration: seatArrivalGeneration(TABLE),
      promise: roster,
    });
    engine.preparedLoadSeats = warm();
    expect(engine.takePreparedLoadSeats()).toBe(roster);
    engine.preparedLoadSeats = warm();
    noteSeatArrival(TABLE);
    expect(engine.takePreparedLoadSeats()).toBeNull();
  });
});

describe('2. a table knows a player is on the way', () => {
  it('waits for the player in transit and no longer', async () => {
    const engine = tournamentEngine();
    announceSeatArrival(TABLE, 'move-1');
    const wait = engine.awaitAnnouncedTournamentArrivals();
    await vi.advanceTimersByTimeAsync(225);
    settleSeatArrival(TABLE, 'move-1', true);
    await wait;
    expect(Date.now() - START).toBe(225);
    expect(seatArrivalGeneration(TABLE)).toBeGreaterThan(0);
  });

  it('is released by a refusal, and never holds a table past its bound', async () => {
    const engine = tournamentEngine();
    announceSeatArrival(TABLE, 'refused');
    const refused = engine.awaitAnnouncedTournamentArrivals();
    settleSeatArrival(TABLE, 'refused', false);
    await refused;
    expect(Date.now()).toBe(START);

    announceSeatArrival(TABLE, 'lost');
    const lost = engine.awaitAnnouncedTournamentArrivals();
    await vi.advanceTimersByTimeAsync(5_000);
    await lost;
    expect(engine.tournamentArrivalWaitUsedMs).toBe(600);
    // The allowance is for the whole hand, not for each time round the loop.
    announceSeatArrival(TABLE, 'another');
    const at = Date.now();
    await engine.awaitAnnouncedTournamentArrivals();
    expect(Date.now()).toBe(at);
  });

  it('costs nothing with nobody in transit, and forgets a mover that died', async () => {
    const engine = tournamentEngine();
    await engine.awaitAnnouncedTournamentArrivals();
    expect(engine.setLoopPhase).not.toHaveBeenCalled();
    announceSeatArrival(TABLE, 'died');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(expectedSeatArrivals(TABLE)).toBe(0);
  });
});

describe('the wait of a moved player is measured from the move to their hand', () => {
  it('counts each hand missed by its reason and then the whole wait', () => {
    const observe = vi.spyOn(movedPlayerWaitMs, 'observe');
    const missed = vi.spyOn(movedPlayerHandsMissedTotal, 'inc');
    noteTournamentPlayerMoved(TABLE, 'p1', START);
    noteTournamentPlayerMoved(TABLE, 'p2', START);
    noteHandStartedForMovedPlayers(TABLE, ['x', 'p2'], ['p1'], START + 1_000);
    expect(missed).toHaveBeenCalledWith(1, { reason: 'held_for_button' });
    noteHandStartedForMovedPlayers(TABLE, ['x', 'p2'], [], START + 40_000);
    expect(missed).toHaveBeenCalledWith(1, { reason: 'missed_deal' });
    noteHandStartedForMovedPlayers(TABLE, ['x', 'p1'], [], START + 80_000);
    expect(observe.mock.calls.map((c) => c[0])).toEqual([1_000, 80_000]);
    expect(movedPlayersWaitingForTest()).toBe(0);
  });
  it('follows a player who is moved on again, and lets go of a table that never deals', () => {
    noteTournamentPlayerMoved(TABLE, 'p1', START);
    noteTournamentPlayerMoved(id(701), 'p1', START + 5);
    expect(movedPlayersWaitingForTest()).toBe(1);
    noteTournamentPlayerMoved(id(702), 'p9', START + 31 * 60_000);
    expect(movedPlayersWaitingForTest()).toBe(1);
  });
});

/* ── 3 and 5: the break itself, on a clock ─────────────────────────────── */
const EVENT = id(1);
const BREAK = id(2);
const SOURCE = id(3);
const RTT_MS = 200;
const PLAYERS = 7;

const breakState = (over: Record<string, unknown> = {}): any => ({
  ok: true,
  reason: null,
  break_id: BREAK,
  tournament_id: EVENT,
  source_table_id: SOURCE,
  lifecycle: '1',
  state: 'park_requested',
  revision: '0',
  custody_id: null,
  custody_generation: null,
  terminal_handoff_required: false,
  members: [],
  ...over,
});

function breakingField(beginAnswers: Array<'ok' | 'refuse'> = ['ok']) {
  const m: any = new TournamentManager(EVENT, {} as any, id(9), performance.now() + 60_000);
  m.running = true;
  m.eliminationSweepDeadlineAt = 0;
  m.eliminationMutationAllowed = () => true;
  m.boundaryPlanLifecycleAllowed = () => true;
  m.requestUrgentEliminationSweepAfter = vi.fn();
  m.gameServer.ownsTournamentTableEngine = () => true;
  m.tableEngines.set(SOURCE, { parkForTournamentMove: vi.fn(async () => true) });
  m.eligibleBreakDestinations = vi.fn(async () => {
    await new Promise((r) => setTimeout(r, RTT_MS));
    return [4, 5, 6].map((n) => ({
      tableId: id(n),
      playerCount: 4,
      maxSeats: 9,
      players: [1, 2, 3, 4].map((seat) => ({ userId: id(n * 100 + seat), seat, stack: 100 })),
    }));
  });
  const live = Array.from({ length: PLAYERS }, (_, i) => i + 1);
  const trips: string[] = [];
  vi.spyOn(supabase, 'from').mockImplementation(((name: string) => {
    const q: any = {};
    for (const method of ['select', 'eq', 'is', 'in']) q[method] = () => q;
    q.then = (resolve: any, reject: any) => {
      trips.push(name);
      const data = live.map((n) => ({
        id: id(8000 + n),
        user_id: id(9000 + n),
        seat_number: n,
        stack: 100,
        chips: 100,
        status: 'playing',
        occupancy_id: id(8500 + n),
      }));
      return new Promise((r) => setTimeout(() => r({ data, error: null }), RTT_MS)).then(
        resolve,
        reject
      );
    };
    return q;
  }) as any);
  const begins: any[] = [];
  vi.spyOn(supabase, 'rpc').mockImplementation((async (name: string, p: any) => {
    trips.push(name);
    await new Promise((r) => setTimeout(r, RTT_MS));
    if (name === 'fn_f06_break_state') return { data: breakState(), error: null };
    begins.push(p.p_members);
    if ((beginAnswers[begins.length - 1] ?? 'ok') === 'refuse')
      return { data: null, error: { code: '22023', message: 'F06_WHOLE_ROSTER_REQUIRED' } };
    return {
      data: breakState({
        state: 'begun',
        members: p.p_members.map((x: any) => ({
          ...x,
          original_destination_table_id: x.destination_table_id,
          original_destination_seat_number: x.destination_seat_number,
          active_request_id: x.request_id,
          winner_request_id: null,
          winning_receipt: null,
          attempt_revision: 1,
        })),
      }),
      error: null,
    };
  }) as any);
  return { m, trips, begins };
}

async function timed<T>(work: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const at = Date.now();
  let doneAt = 0;
  const running = work().then((result) => {
    doneAt = Date.now();
    return result;
  });
  await vi.advanceTimersByTimeAsync(30_000);
  return { result: await running, ms: doneAt - at };
}

const FUNDED = Array.from({ length: PLAYERS }, () => ({ stack: 100 }));

describe('3 and 5. a break is planned under the hold, and the build fails when it slows down', () => {
  it('begins one round trip after the park when the hold gave it time to plan', async () => {
    const { m, begins } = breakingField();
    m.durableTournamentBreaks.set(BREAK, breakState());
    m.readBreakInputsUnderHold(SOURCE, FUNDED);
    await vi.advanceTimersByTimeAsync(2_000); // the winner is being shown
    const { result, ms } = await timed(() => m.prepareParkedTournamentBreak(breakState()));
    expect((result as any).state).toBe('begun');
    expect(begins[0]).toHaveLength(PLAYERS);
    expect(ms).toBeLessThanOrEqual(1 * RTT_MS);
  });

  it('needs two round trips with no plan: the reads go together', async () => {
    const { m } = breakingField();
    const { result, ms } = await timed(() => m.prepareParkedTournamentBreak(breakState()));
    expect((result as any).state).toBe('begun');
    expect(ms).toBeLessThanOrEqual(2 * RTT_MS);
  });

  it('reads the board again, in the same pass, when the database refuses the early plan', async () => {
    const { m, begins, trips } = breakingField(['refuse', 'ok']);
    m.durableTournamentBreaks.set(BREAK, breakState());
    m.readBreakInputsUnderHold(SOURCE, FUNDED);
    await vi.advanceTimersByTimeAsync(2_000);
    const reads = trips.filter((t) => t === 'table_seats').length;
    const { result } = await timed(() => m.prepareParkedTournamentBreak(breakState()));
    expect((result as any).state).toBe('begun');
    expect(begins).toHaveLength(2);
    expect(trips.filter((t) => t === 'table_seats').length).toBe(reads + 1);
  });

  it.each([
    [
      'somebody busted at the source',
      (m: any) => m.readBreakInputsUnderHold(SOURCE, [{ stack: 0 }]),
    ],
    [
      'a player was seated somewhere since',
      (m: any) => {
        m.readBreakInputsUnderHold(SOURCE, FUNDED);
        m.seatLandedAt.set(id(77), { tableId: id(4), atMs: Date.now() + 1 });
      },
    ],
    [
      'the plan is old',
      (m: any) => {
        m.readBreakInputsUnderHold(SOURCE, FUNDED);
        m.breakInputsUnderHold.get(BREAK).readAtMs -= 60_000;
      },
    ],
  ])('never uses an early plan when %s', (_why, arrange) => {
    const { m } = breakingField();
    m.durableTournamentBreaks.set(BREAK, breakState());
    arrange(m);
    expect(m.takeBreakInputsReadUnderHold(breakState())).toBeNull();
  });

  it('is read at the hand-complete edge itself', () => {
    const { m } = breakingField();
    const engine = m.tableEngines.get(SOURCE);
    m.durableTournamentBreaks.set(BREAK, breakState());
    m.onManagedHandSettled(
      SOURCE,
      engine,
      FUNDED.map((p, i) => ({ ...p, userId: id(9001 + i), user_id: id(9001 + i) })),
      5
    );
    expect(m.breakInputsUnderHold.has(BREAK)).toBe(true);
  });

  it('moves the whole table in one round trip per player, announcing every chair first and the soonest deal first', async () => {
    const { m } = breakingField();
    const ages: Record<string, number | null> = { [id(4)]: 1_000, [id(5)]: null, [id(6)]: 40_000 };
    for (const [tableId, age] of Object.entries(ages))
      m.tableEngines.set(tableId, { getHandAgeMs: () => age });
    m.retainTournamentBreakSource = () => true;
    m.claimTournamentMoveBoundary = vi.fn(async () => ({}));
    m.emitTournamentSeatMovedEvent = vi.fn();
    m.wakeTournamentBreakArrival = vi.fn();
    const order: string[] = [];
    const announcedAtFirstMove: number[] = [];
    m.sendTournamentSeatMoveAtBoundary = vi.fn(async (input: any) => {
      if (order.length === 0)
        announcedAtFirstMove.push(...[4, 5, 6].map((n) => expectedSeatArrivals(id(n))));
      order.push(input.destinationTableId);
      await new Promise((r) => setTimeout(r, RTT_MS));
      const n = Number(input.userId.slice(-4)) - 9000;
      return { sourceSeatId: id(8000 + n), sourceSeatNumber: n };
    });
    const members = Array.from({ length: PLAYERS }, (_, i) => ({
      user_id: id(9001 + i),
      source_seat_id: id(8001 + i),
      source_seat_number: i + 1,
      occupancy_id: id(8501 + i),
      request_id: id(7001 + i),
      active_request_id: id(7001 + i),
      destination_table_id: id(4 + (i % 3)),
      destination_seat_number: 5 + Math.floor(i / 3),
      winner_request_id: null,
    }));
    const { ms } = await timed(() =>
      m.dispatchTournamentBreakMembers(breakState({ state: 'begun', members }))
    );
    expect(ms).toBeLessThanOrEqual(PLAYERS * RTT_MS);
    expect(announcedAtFirstMove).toEqual([3, 2, 2]);
    expect(order).toEqual([5, 5, 6, 6, 4, 4, 4].map(id));
    for (const n of [4, 5, 6]) expect(expectedSeatArrivals(id(n))).toBe(0);
  });
});

describe('4. a table that parks to break is not held by a rebuy', () => {
  const waiting = (m: any, startedAt = Date.now()) =>
    timed(() => m.awaitHorseRebuyPurchaseWithinSweepBudget(new Promise(() => {}), startedAt));

  it('uses the short ceiling for a break that is already parked', async () => {
    const { m } = breakingField();
    m.durableTournamentBreaks.set(BREAK, breakState());
    m.tableEngines.set(SOURCE, { awaitsTournamentMoveClaim: () => true });
    const { result, ms } = await waiting(m);
    expect(result).toBe('timed_out');
    expect(ms).toBe(TournamentManagerEliminations.HORSE_REBUY_SWEEP_WAIT_PARKED_MS);
  });

  it('ends a wait already under way when a table parks behind it', async () => {
    const { m } = breakingField();
    m.durableTournamentBreaks.set(BREAK, breakState());
    let isParked = false;
    m.tableEngines.set(SOURCE, { awaitsTournamentMoveClaim: () => isParked });
    setTimeout(() => {
      isParked = true;
      m.onManagedTableParked();
    }, 500);
    expect((await waiting(m)).ms).toBe(500);
    expect(m.rebuyWaitsToShortenOnPark.size).toBe(0);
  });

  it('keeps the full wait when no table is waiting', async () => {
    const { m } = breakingField();
    expect((await waiting(m)).ms).toBe(TournamentManagerEliminations.HORSE_REBUY_SWEEP_WAIT_MS);
  });
});
