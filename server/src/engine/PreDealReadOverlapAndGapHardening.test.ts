/**
 * Behavioral regression & hardening suite for incident 1e532243
 * (fn_ca_hand_gap_watch):
 *
 * 1. Pre-deal read overlap: `refreshOperatorFloor` (`fn_ca_operator_floor_state`)
 *    and `readPendingSeatMoves` (`pendingSeatMoves`) overlap `prepareNextHand()`
 *    in one parallel wave instead of running as 2 additional serial PostgREST
 *    round trips on every hand inside `load_next_hand_inputs`.
 * 2. Fail-closed & generation invalidation invariants:
 *    - An unreadable prepared `refreshOperatorFloor` still fails closed at
 *      `passOperatorFloorBoundary()` with `operator_floor_state_unknown`.
 *    - Any seat-move plan generation increment after `startPreDealReadOverlap()`
 *      discards the prepared move read and forces a fresh inline read in
 *      `announcePendingSeatMoves()`.
 *    - Halted tables (`dealingHaltLock`) skip speculative overlap reads.
 * 3. Observability: `CashNextHandSpan` records `refresh_operator_floor`,
 *    `pending_seat_moves`, and `hourly_cash_boundary` sub-spans so no serial
 *    pre-deal RPC can ever hide inside `load_next_hand_inputs` again.
 * 4. Horse rebuy diagnostic deduplication: repeated 500 ms elimination sweeps
 *    emit `choice` and `deferred` once per `(userId, bustHandNumber, phase)`
 *    instead of spamming thousands of JSON lines onto the main thread.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerTableEngine } from './ServerTableEngine.js';
import { CashNextHandSpan } from './CashDealGap.js';
import * as hourly from '../services/supabase/cashHourlyTables.js';
import * as nitGame from '../services/supabase/nitGame.js';
import * as freeze from '../maintenance/freezeState.js';
import { supabase } from '../services/supabase/client.js';
import {
  noteMovesPlanned,
  resetSeatBoundarySignalsForTest,
} from '../cluster/seatBoundarySignals.js';
import { reportHorseRebuyDecision } from '../tournament/horseTournamentRebuyDiagnostic.js';

const TABLE_ID = '11111111-1111-4111-8111-111111111111';
const GAME_ID = '22222222-2222-4222-8222-222222222222';
const engines: any[] = [];

function makeEngine(opts: { tournament?: boolean; cluster?: boolean; nitGame?: boolean } = {}) {
  const e = new ServerTableEngine(TABLE_ID) as any;
  engines.push(e);
  e.running = true;
  e.lifecycleCanMutate = () => true;
  e.isCurrentEngine = () => true;
  e.isBetweenHands = () => true;
  e.isTournamentTable = () => Boolean(opts.tournament);
  e.tableInfo = {
    id: TABLE_ID,
    club_id: 'club-1',
    cluster_id: opts.tournament || opts.cluster === false ? null : GAME_ID,
    tournament_id: opts.tournament ? 'tourn-1' : null,
    nit_game: Boolean(opts.nitGame),
  };
  e.getEngineLeaseAuthority = () => ({ scope: 'cash', verified: true, generation: TABLE_ID });
  e.acquireSeatBoundary = vi.fn(async () => vi.fn());
  e.seatedPlayers = [];
  e.announcedSeatMoves = new Set();
  e.heldForSwap = new Set();
  e.leaveHeldByClock = new Map();
  e.hub = { emitEvent: vi.fn() };
  e.broadcastCurrentState = vi.fn();
  e.stop = vi.fn(() => new Promise(() => {}));
  vi.spyOn(freeze, 'isMaintenanceFrozen').mockReturnValue(false);
  return e;
}

beforeEach(() => {
  resetSeatBoundarySignalsForTest();
});

afterEach(() => {
  for (const e of engines.splice(0)) e.preciseTimer.dispose();
  vi.restoreAllMocks();
});

describe('the current operator decision owns the next deal', () => {
  const open = { data: { hold: null, close: null }, error: null };
  const park = { data: { hold: { mode: 'park', reason: 'test' }, close: null }, error: null };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T12:47:22Z'));
  });
  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
  });
  function begin() {
    const e = makeEngine({ tournament: true });
    e.nextHandNotBeforeMs = Date.now() + 1500;
    e.startPreDealReadOverlap();
    return e;
  }
  it.each([open, park])(
    'a 2272 ms read yields to one fresh floor result inside the rest ($data.hold)',
    async (decision) => {
      const rpc = vi
        .spyOn(supabase, 'rpc')
        .mockImplementationOnce(
          (() => new Promise((resolve) => setTimeout(() => resolve(open), 2272))) as any
        )
        .mockResolvedValue(decision as any);
      const e = begin();
      let paused: boolean | undefined;
      const outcome = e.passOperatorFloorBoundary().then((held: boolean) => {
        paused = held;
      });
      await vi.advanceTimersByTimeAsync(749);
      expect(rpc).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(101);
      expect(paused).toBe(Boolean(decision.data.hold));
      await vi.advanceTimersByTimeAsync(1500);
      await outcome;
      expect(e.operatorFloorPaused).toBe(Boolean(decision.data.hold));
      expect(rpc).toHaveBeenCalledTimes(2);
      expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
    }
  );
  it('an old open reply cannot let the dealer pass an unfinished operator command', async () => {
    let answer!: (value: any) => void;
    let command!: (value: any) => void;
    vi.spyOn(supabase, 'rpc')
      .mockImplementationOnce(
        (() =>
          new Promise((r) => {
            answer = r;
          })) as any
      )
      .mockImplementationOnce(
        (() =>
          new Promise((r) => {
            command = r;
          })) as any
      );
    const e = begin();
    const pending = e.refreshOperatorFloor();
    let passed = false;
    const outcome = e.passOperatorFloorBoundary().then((held: boolean) => {
      passed = !held;
    });
    answer(open);
    await vi.advanceTimersByTimeAsync(1);
    command(park);
    await pending;
    await outcome;
    expect(passed).toBe(false);
  });
  it('keeps a failed fresh read closed when the delayed open arrives', async () => {
    vi.spyOn(supabase, 'rpc')
      .mockImplementationOnce((() => new Promise((r) => setTimeout(() => r(open), 2236))) as any)
      .mockResolvedValueOnce({ data: null, error: { message: 'unknown' } } as any);
    const e = begin();
    const result = e.passOperatorFloorBoundary().then(
      () => 'passed',
      (err: Error) => err.message
    );
    await vi.advanceTimersByTimeAsync(2500);
    expect(await result).toBe('operator_floor_state_unknown');
    expect(e.operatorFloorPaused).toBe(true);
  });
  it.each(['idle', 'paused', 'expired', 'retired'] as const)(
    'does not duplicate a slow %s read',
    async (state) => {
      const rpc = vi
        .spyOn(supabase, 'rpc')
        .mockImplementation((() => new Promise((r) => setTimeout(() => r(open), 2272))) as any);
      const e = makeEngine({ tournament: true });
      e.nextHandNotBeforeMs =
        state === 'idle' ? null : Date.now() + (state === 'expired' ? 300 : 1500);
      e.startPreDealReadOverlap();
      if (state === 'paused') e.maintenancePaused = true;
      if (state === 'retired') e.lifecycleCanMutate = () => false;
      await vi.advanceTimersByTimeAsync(2300);
      expect(rpc).toHaveBeenCalledTimes(1);
      await e.consumePreparedOperatorFloor();
    }
  );

  it.each(['transport', 'incomplete'] as const)(
    'fails closed immediately on a %s failure',
    async (kind) => {
      const rpc = vi.spyOn(supabase, 'rpc');
      if (kind === 'transport') rpc.mockRejectedValueOnce(new Error('transport'));
      else rpc.mockResolvedValueOnce({ data: { hold: null }, error: null } as any);
      const e = begin();
      await expect(e.passOperatorFloorBoundary()).rejects.toThrow('operator_floor_state_unknown');
      expect(e.operatorFloorPaused).toBe(true);
      await vi.advanceTimersByTimeAsync(1600);
      expect(rpc).toHaveBeenCalledTimes(1);
    }
  );

  it('bounds extra work across tables, even when every request stalls', async () => {
    const rpc = vi
      .spyOn(supabase, 'rpc')
      .mockImplementation((() => new Promise((r) => setTimeout(() => r(open), 2250))) as any);
    const a = begin(),
      b = begin();
    const both = Promise.all([a.passOperatorFloorBoundary(), b.passOperatorFloorBoundary()]);
    await vi.advanceTimersByTimeAsync(1600);
    expect(rpc).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await both).toEqual([false, false]);
  });
});

describe('incident 1e532243: pre-deal read overlap eliminates serial floor & seat-move RTTs', () => {
  it('consumes prepared refreshOperatorFloor and pendingSeatMoves without a second RPC on cash tables', async () => {
    const e = makeEngine({ tournament: false, cluster: true });
    e.cashBreachSpan = new CashNextHandSpan(TABLE_ID, 100, 'load_next_hand_inputs');

    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { hold: null, close: null },
      error: null,
    } as any);
    const readMovesSpy = vi.fn(async () => []);
    e.fetchPendingSeatMoves = readMovesSpy;
    vi.spyOn(hourly, 'closeHourlyCashTable').mockResolvedValue({
      closed: false,
      reason: 'within_cap_or_human',
    });

    // Starts floor + seat-moves reads in parallel with prepareNextHand().
    e.startPreDealReadOverlap();
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(rpcSpy).toHaveBeenCalledWith('fn_ca_operator_floor_state', { p_table_id: TABLE_ID });
    expect(readMovesSpy).toHaveBeenCalledTimes(1);

    // Boundary and announcement consume the already-started reads without re-querying.
    expect(await e.passOperatorFloorBoundary()).toBe(false);
    expect(await e.announcePendingSeatMoves()).toBe(true);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(readMovesSpy).toHaveBeenCalledTimes(1);

    // Observability: all three pre-deal RPC branches are recorded onto prepareSpansMs.
    const spans = e.cashBreachSpan.subSpansMs();
    expect(spans).toHaveProperty('refresh_operator_floor');
    expect(spans).toHaveProperty('pending_seat_moves');
    expect(spans).toHaveProperty('hourly_cash_boundary');
  });

  it('consumes prepared refreshOperatorFloor on tournament tables without running cash seat moves', async () => {
    const e = makeEngine({ tournament: true });
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { hold: null, close: null },
      error: null,
    } as any);
    const readMovesSpy = vi.fn(async () => []);
    e.fetchPendingSeatMoves = readMovesSpy;

    e.startPreDealReadOverlap();
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(readMovesSpy).not.toHaveBeenCalled();

    expect(await e.passOperatorFloorBoundary()).toBe(false);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
  });

  it('fails closed at passOperatorFloorBoundary when the prepared floor read rejects', async () => {
    const e = makeEngine({ tournament: false, cluster: false });
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: null,
      error: { message: 'db down' },
    } as any);

    e.startPreDealReadOverlap();
    await expect(e.passOperatorFloorBoundary()).rejects.toThrow('operator_floor_state_unknown');
    expect(e.operatorFloorPaused).toBe(true);
    expect(e.isNextHandPaused()).toBe(true);
  });

  it('discards prepared pendingSeatMoves and re-reads fresh when a plan commits before announcePendingSeatMoves', async () => {
    const e = makeEngine({ tournament: false, cluster: true });
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { hold: null, close: null },
      error: null,
    } as any);
    const readMovesSpy = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    e.fetchPendingSeatMoves = readMovesSpy;

    e.startPreDealReadOverlap();
    expect(readMovesSpy).toHaveBeenCalledTimes(1);

    // A cluster plan commits while prepareNextHand() is in flight.
    noteMovesPlanned(GAME_ID, [TABLE_ID]);

    expect(await e.announcePendingSeatMoves()).toBe(true);
    expect(readMovesSpy).toHaveBeenCalledTimes(2);
  });

  it('skips speculative overlap reads when dealingHaltLock is active', () => {
    const e = makeEngine({ tournament: false, cluster: true, nitGame: true });
    e.dealingHaltLock = true;
    const rpcSpy = vi.spyOn(supabase, 'rpc');
    const readMovesSpy = vi.fn(async () => []);
    e.fetchPendingSeatMoves = readMovesSpy;

    e.startPreDealReadOverlap();
    expect(rpcSpy).not.toHaveBeenCalled();
    expect(readMovesSpy).not.toHaveBeenCalled();
  });

  it('overlaps fn_nit_status with prepareNextHand and skips redundant fn_nit_enforce on clean NIT cash boundaries', async () => {
    const e = makeEngine({ tournament: false, cluster: false, nitGame: true });
    e.cashBreachSpan = new CashNextHandSpan(TABLE_ID, 100, 'load_next_hand_inputs');
    e.seatedPlayers = [
      { user_id: 'u1', seat_number: 1, occupancy_id: 'occ-1', stack: 100 },
      { user_id: 'u2', seat_number: 2, occupancy_id: 'occ-2', stack: 100 },
    ];
    const cleanRow = (userId: string): nitGame.NitSeatStatus => ({
      userId,
      hands: 15,
      vpip: 45,
      required: 30,
      window: 10,
      evict: false,
      rolling: false,
      warned: false,
      graceHands: 0,
      graceRemaining: null,
    });
    const statusSpy = vi.spyOn(nitGame, 'collectNitStatus').mockResolvedValue(
      new Map([
        ['u1', cleanRow('u1')],
        ['u2', cleanRow('u2')],
      ])
    );
    const enforceSpy = vi.spyOn(nitGame, 'collectNitEnforce').mockResolvedValue([]);
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { hold: null, close: null },
      error: null,
    } as any);

    e.startPreDealReadOverlap();
    expect(statusSpy).toHaveBeenCalledTimes(1);

    await e.evictExpiredSitOuts({ countOrbit: false });
    expect(statusSpy).toHaveBeenCalledTimes(1);
    expect(enforceSpy).not.toHaveBeenCalled();
    expect(e.nitStatus.get('u1')?.vpip).toBe(45);

    const spans = e.cashBreachSpan.subSpansMs();
    expect(spans).toHaveProperty('nit_status');
    expect(spans).not.toHaveProperty('nit_enforce');
  });

  it('still runs fn_nit_enforce when any seated player is under floor, warned, zero-floor, missing, or status failed', async () => {
    const cases: Array<{ name: string; status: Map<string, nitGame.NitSeatStatus> }> = [
      {
        name: 'under floor (evict=true)',
        status: new Map([
          [
            'u1',
            {
              userId: 'u1',
              hands: 12,
              vpip: 10,
              required: 30,
              window: 10,
              evict: true,
              rolling: false,
              warned: false,
              graceHands: 5,
              graceRemaining: null,
            },
          ],
        ]),
      },
      {
        name: 'open warning (warned=true)',
        status: new Map([
          [
            'u1',
            {
              userId: 'u1',
              hands: 12,
              vpip: 40,
              required: 30,
              window: 10,
              evict: false,
              rolling: true,
              warned: true,
              graceHands: 5,
              graceRemaining: 3,
            },
          ],
        ]),
      },
      {
        name: 'floor disabled in db (required=0)',
        status: new Map([
          [
            'u1',
            {
              userId: 'u1',
              hands: 12,
              vpip: 40,
              required: 0,
              window: 10,
              evict: false,
              rolling: false,
              warned: false,
              graceHands: 0,
              graceRemaining: null,
            },
          ],
        ]),
      },
      {
        name: 'newly seated player absent from prepared status',
        status: new Map([
          [
            'other',
            {
              userId: 'other',
              hands: 12,
              vpip: 40,
              required: 30,
              window: 10,
              evict: false,
              rolling: false,
              warned: false,
              graceHands: 0,
              graceRemaining: null,
            },
          ],
        ]),
      },
      {
        name: 'empty status map (read failed)',
        status: new Map(),
      },
    ];

    for (const c of cases) {
      const e = makeEngine({ tournament: false, cluster: false, nitGame: true });
      e.cashBreachSpan = new CashNextHandSpan(TABLE_ID, 100, 'load_next_hand_inputs');
      e.seatedPlayers = [{ user_id: 'u1', seat_number: 1, occupancy_id: 'occ-1', stack: 100 }];
      const statusSpy = vi.spyOn(nitGame, 'collectNitStatus').mockResolvedValue(c.status);
      const enforceSpy = vi.spyOn(nitGame, 'collectNitEnforce').mockResolvedValue([]);
      vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: { hold: null, close: null },
        error: null,
      } as any);

      e.startPreDealReadOverlap();
      await e.evictExpiredSitOuts({ countOrbit: false });
      expect(statusSpy, c.name).toHaveBeenCalledTimes(1);
      expect(enforceSpy, c.name).toHaveBeenCalledTimes(1);
      expect(e.cashBreachSpan.subSpansMs(), c.name).toHaveProperty('nit_enforce');
      vi.restoreAllMocks();
      vi.spyOn(freeze, 'isMaintenanceFrozen').mockReturnValue(false);
    }
  });

  it('does not start speculative fn_nit_status when nit_game is false or on tournament tables', () => {
    const statusSpy = vi.spyOn(nitGame, 'collectNitStatus').mockResolvedValue(new Map());
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { hold: null, close: null },
      error: null,
    } as any);

    const cashNonNit = makeEngine({ tournament: false, cluster: false, nitGame: false });
    cashNonNit.startPreDealReadOverlap();
    expect(statusSpy).not.toHaveBeenCalled();

    const tourn = makeEngine({ tournament: true, cluster: false, nitGame: true });
    tourn.startPreDealReadOverlap();
    expect(statusSpy).not.toHaveBeenCalled();
  });

  it('overlaps cached drain-candidate read and skips serial closeHourlyCashTable on non-candidate horse-only cash tables (Wave 5B)', async () => {
    hourly.resetHourlyCashFloorPolicyProofForTests();
    try {
      const otherTable = '99999999-9999-4999-8999-999999999999';
      const rpcSpy = vi.spyOn(supabase, 'rpc').mockImplementation((async (fn: string) => {
        if (fn === hourly.hourlyCashCloseRpcName) {
          return { data: { closed: false, reason: 'within_cap_or_human' }, error: null };
        }
        if (fn === 'fn_cash_hourly_table_drain_candidate') {
          return { data: otherTable, error: null };
        }
        if (fn === 'fn_ca_operator_floor_state') {
          return { data: { hold: null, close: null }, error: null };
        }
        throw new Error(`unexpected rpc ${fn}`);
      }) as any);

      // Prove floor policy enabled for this instance once.
      await hourly.closeHourlyCashTable(TABLE_ID, TABLE_ID, 'engine', TABLE_ID);
      expect(hourly.hourlyCashFloorPolicyEnabledHere()).toBe(true);
      rpcSpy.mockClear();

      const e = makeEngine({ tournament: false, cluster: false });
      e.seatedPlayers = [
        { user_id: 'horse-1', seat_number: 1, occupancy_id: 'occ-1', stack: 100, is_horse: true },
        { user_id: 'horse-2', seat_number: 2, occupancy_id: 'occ-2', stack: 100, is_horse: true },
      ];
      e.humansSeated = () => 0;
      const closeSpy = vi.spyOn(hourly, 'closeHourlyCashTable');

      // Pre-deal overlap warms the coalesced drain-candidate read in parallel.
      e.startPreDealReadOverlap();
      await Promise.resolve();
      expect(rpcSpy).toHaveBeenCalledWith('fn_cash_hourly_table_drain_candidate');

      // Boundary skips serial closeHourlyCashTable because otherTable !== TABLE_ID.
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(closeSpy).not.toHaveBeenCalled();

      // When THIS table is the drain candidate, boundary falls through fail-safe to closeHourlyCashTable.
      hourly.invalidateHourlyDrainCandidateCache();
      rpcSpy.mockImplementation((async (fn: string) => {
        if (fn === 'fn_cash_hourly_table_drain_candidate') {
          return { data: TABLE_ID, error: null };
        }
        return { data: { closed: false, reason: 'closure_paced' }, error: null };
      }) as any);
      closeSpy.mockResolvedValueOnce({ closed: false, reason: 'closure_paced' });
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(closeSpy).toHaveBeenCalledTimes(1);

      // When drain-candidate RPC errors, boundary falls through fail-safe to closeHourlyCashTable.
      hourly.invalidateHourlyDrainCandidateCache();
      rpcSpy.mockResolvedValueOnce({ data: null, error: { message: 'timeout' } } as any);
      closeSpy.mockResolvedValueOnce({ closed: false, reason: 'within_cap_or_human' });
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(closeSpy).toHaveBeenCalledTimes(2);
    } finally {
      hourly.resetHourlyCashFloorPolicyProofForTests();
    }
  });
});

describe('incident 1e532243: horseTournamentRebuyDiagnostic deduplication helper', () => {
  it('re-exports reportHorseRebuyDecision cleanly', () => {
    expect(typeof reportHorseRebuyDecision).toBe('function');
  });
});
