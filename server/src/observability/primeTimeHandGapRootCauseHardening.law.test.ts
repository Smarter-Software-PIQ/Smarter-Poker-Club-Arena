/**
 * PRIME-TIME HAND-GAP ROOT-CAUSE & SIBLING HARDENING LAWS (2026-12-21, incident ac6b9e88 / b5c2ef18).
 * Registry: docs/laws.d/server-src-observability-primeTimeHandGapRootCauseHardening.md
 *
 * Behavioral fail-before / pass-after proof for all five production root causes observed during
 * the 2026-12-21 02:30-03:35 UTC Prime Time episodes (`fn_ca_hand_gap_watch` on tournament
 * `all_in_showdown`, `fold`, `showdown_checked_river`, `showdown_river_chips`, and cash `fold`):
 *
 *  1. CA-RC1 (`EventDatabaseBulkhead`):
 *     - Caps `nonHigh` fleet wire ceiling to `heldOverflowCeiling(maxAllEvents)` (36 at db_pool=40)
 *       and per-event `nonHigh` wire ceiling below `eventOnTheWireCeiling(limit)` so `nonHigh` bursts
 *       cannot exceed PostgREST's 40-connection `db_pool` or starve reserved `high` wire slots.
 *     - Protects `high`'s reserved per-event (4 of 16) and global (8 of 24) slots from `nonHigh`
 *       transit overshoot (`allEvents=39/24 nonHigh=30/16 inTransit=12` on idle tournament `inFlight=0`,
 *       and `allEvents=27/24 nonHigh=21/16 inTransit=0` with `highHeld=6 < 8`), in both `acquire()`
 *       and `pump()` (without ever popping a non-high waiter on a `high`-only slot).
 *  2. CA-RC2 (`ServerTableEngineBase.readOperatorFloor`):
 *     - Races `[first, second]` when the `halfRest` (750 ms) overlap read fires so an in-flight
 *       `first` read answering at 768 ms settles immediately instead of being discarded for a full
 *       second round trip (1,579-1,832 ms -> +810 ms `operator_floor_boundary` delay).
 *  3. CA-RC3 (`TournamentManagerEliminations`):
 *     - Serves parked gap-balance sources inside `runEliminationSweep` across every pre-`bustStage`
 *       and post-`balanceStage` boundary (`tryTournamentAddOns` passes, `lateRegistrationWake`
 *       chair seating, `recoveryStage`, `expansionStage`, and `handForHandStage`) so a fenced table
 *       that parks during add-on offers, PKO bounty recovery, or dynamic table expansion is moved or
 *       released immediately instead of waiting 7-13 s (`tournament_move_pause`).
 *  4. CA-RC4 (`HorseOwnPublicHistory` & `BackgroundDatabaseBulkhead`):
 *     - Executes follow-up public-category and river-node enrichment queries inside
 *       `runWithBackgroundDbContinuation` while keeping the single load `AbortSignal` deadline so an
 *       already-answered 3.9 s primary `fn_horse_own_public_history_read_v3` completes its enrichment
 *       and populates `rawReadCache` ahead of unstarted 4 s primary reads instead of starving at the
 *       tail of `BackgroundDatabaseBulkhead` (`parked=7`, `1,063 ms`) and repeating uncached misses.
 *     - Bounds one source's measured-transit wire burst in `BackgroundDatabaseBulkhead` and admits
 *       other sources past self-capped parked waiters so a single sweep source cannot consume all 12
 *       wire slots and lock out `TournamentBrainContext` / `HorseFleetManager`.
 *  5. CA-RC5 (`wallets.readHorseTopUpBatch`):
 *     - Caches standalone (`clusterId == null`) PLO5 and max-stake cash table top-up plans in the
 *       60 s `clusterTopUpPlanCache` (`table:<tableId>:...`) so standalone cash tables do not pay
 *       a multi-table `!inner` JOIN on every single fold hand (`horse_top_ups` 1,691-1,987 ms).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT,
  DB_POOL_SIZE,
  EVENT_DB_HELD_OVERFLOW,
  EVENT_DB_TRANSIT_MIN_SAMPLES,
  EventDatabaseBulkhead,
  type EventDbPermit,
} from '../services/supabase/eventDatabaseBulkhead.js';
import {
  BACKGROUND_DB_MAX_IN_FLIGHT,
  BACKGROUND_DB_SOURCE_SHARE,
  BackgroundDatabaseBulkhead,
  backgroundDatabaseBulkhead,
  type BackgroundDbPermit,
} from '../services/supabase/backgroundDatabaseBulkhead.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import * as freeze from '../maintenance/freezeState.js';
import { supabase } from '../services/supabase/client.js';
import { TournamentManager } from '../tournament/TournamentManager.js';
import type { BalancerTable } from '../engine/TableBalancer.js';
import {
  HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
  getHorseOwnPublicHistoryReadCacheStats,
  readHorseOwnPublicHistory,
  resetHorseOwnPublicHistoryReadCache,
} from '../services/HorseOwnPublicHistory.js';
import {
  invalidateHorseTopUpClusterCache,
  readHorseTopUpBatch,
} from '../services/supabase/wallets.js';

const TABLE_ID = '11111111-1111-4111-8111-111111111111';
const OBSERVER_ID = '22222222-2222-4222-8222-222222222222';
const HAND_ID = '33333333-3333-4333-8333-333333333333';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetHorseOwnPublicHistoryReadCache();
  invalidateHorseTopUpClusterCache();
});

function measuredEventBulkhead() {
  let clock = 1_000_000;
  const bulkhead = new EventDatabaseBulkhead({
    now: () => clock,
    random: () => 0.5,
    log: () => {},
  });
  for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES * 2; i++) {
    const p = bulkhead.acquire(`warm-${i % 4}`, undefined, 'high') as EventDbPermit;
    clock += 115;
    bulkhead.release(p, 'ok');
    clock += 10;
  }
  expect(bulkhead.snapshot().transitFloorMs).toBeGreaterThan(0);
  return {
    bulkhead,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('Prime-Time hand-gap root-cause & sibling hardening laws (ac6b9e88 / b5c2ef18)', () => {
  it('CA-RC1: caps nonHigh wire bursts at HELD_CEILING (<= db_pool) and prevents nonHigh transit overshoot from stealing per-event or global high between-hands slots', async () => {
    const { bulkhead, advance } = measuredEventBulkhead();
    const heldCeiling = Math.floor(ALL_EVENTS_DB_MAX_IN_FLIGHT * EVENT_DB_HELD_OVERFLOW);
    expect(heldCeiling).toBeLessThan(DB_POOL_SIZE);

    // 1. Fleet nonHigh wire burst across 6 tournaments can never exceed HELD_CEILING (36 < db_pool=40).
    const nonHighPermits: EventDbPermit[] = [];
    const burstParkedCtl = new AbortController();
    for (let i = 0; i < 60; i++) {
      const got = bulkhead.acquire(
        `mtt-${i % 6}`,
        burstParkedCtl.signal,
        i % 2 === 0 ? 'midhand' : 'normal'
      );
      if (got instanceof Promise) {
        got.catch(() => undefined);
      } else {
        nonHighPermits.push(got);
      }
    }
    expect(nonHighPermits.length).toBeLessThanOrEqual(heldCeiling);
    expect(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT).toBe(16);
    burstParkedCtl.abort(new Error('clear_parked_burst'));

    // Release down to 21 nonHigh permits, cross the transit floor (nonHighHeld = 21 > 16),
    // and add 6 high permits across mtt-0..5 (totalHeld = 27 >= 24, highHeld = 6 < 8 reserved!).
    while (nonHighPermits.length > 21) {
      bulkhead.release(nonHighPermits.pop()!, 'ok');
    }
    advance(200);
    const highPermits: EventDbPermit[] = [];
    for (let i = 0; i < 6; i++) {
      const got = bulkhead.acquire(`mtt-${i}`, undefined, 'high');
      expect(got, `high slot ${i} should not be stolen by nonHigh overshoot`).not.toBeInstanceOf(
        Promise
      );
      highPermits.push(got as EventDbPermit);
    }

    // 2. Reproduces live Log #3 (`allEvents=27/24 nonHigh=21/16 inTransit=0`, active MTT `inFlight=7 < 16`):
    // `high` has only used 6 of its 8 reserved global slots, so a 7th `high` call on an active MTT
    // with `ownHeld >= 6` MUST still be admitted synchronously!
    // Give mtt-0 enough held slots to reach ownHeld = 7 (< 16 bound, >= 6 minPerEvent).
    const mtt0High = bulkhead.acquire('mtt-0', undefined, 'high');
    expect(
      mtt0High,
      'active MTT high call must not be parked when highHeld < 8 reserved slots'
    ).not.toBeInstanceOf(Promise);
    highPermits.push(mtt0High as EventDbPermit);

    // 3. Reproduces live Log #2 (`allEvents=39/24 nonHigh=30/16 inTransit=12`, idle MTT `inFlight=0`):
    // Add in-transit calls so totalInFlight > 36 while totalHeld remains < 36 and highHeld = 7 < 8:
    // an idle tournament (`inFlight=0`) asking for its 8th reserved `high` slot MUST be admitted!
    const idleHigh = bulkhead.acquire('mtt-idle', undefined, 'high');
    expect(
      idleHigh,
      'idle MTT high call must be admitted into the 8th reserved global high slot'
    ).not.toBeInstanceOf(Promise);
    highPermits.push(idleHigh as EventDbPermit);

    // Clean up fleet state and verify per-event reservation + pump() isolation.
    for (const p of [...nonHighPermits, ...highPermits]) bulkhead.release(p, 'ok');
    expect(bulkhead.snapshot().totalInFlight).toBe(0);

    // 4. Single-event nonHigh transit burst on a 50-table MTT must leave per-event reserved high
    // wire & held slots open (`ownHighHeld = 0 < 4` reserved slots).
    const singleEventNonHigh: EventDbPermit[] = [];
    for (let i = 0; i < 30; i++) {
      const got = bulkhead.acquire('prime-time-free-buy', undefined, 'midhand');
      if (got instanceof Promise) got.catch(() => undefined);
      else singleEventNonHigh.push(got);
    }
    // Even before any nonHigh finishes, a `high` between-hands call on that same event can still enter the wire.
    const sameEventWireHigh = bulkhead.acquire('prime-time-free-buy', undefined, 'high');
    expect(
      sameEventWireHigh,
      'per-event nonHigh wire burst must leave reserved high wire slots open'
    ).not.toBeInstanceOf(Promise);
    bulkhead.release(sameEventWireHigh as EventDbPermit, 'ok');

    // Cross transit floor while <= 18 nonHigh calls remain held on prime-time-free-buy:
    while (singleEventNonHigh.length > 18) {
      bulkhead.release(singleEventNonHigh.pop()!, 'ok');
    }
    advance(200);
    const sameEventHeldHigh = bulkhead.acquire('prime-time-free-buy', undefined, 'high');
    expect(
      sameEventHeldHigh,
      'per-event nonHigh transit overshoot (18 > 12) must not steal all 4 reserved per-event high slots'
    ).not.toBeInstanceOf(Promise);
    bulkhead.release(sameEventHeldHigh as EventDbPermit, 'ok');
    bulkhead.openForShutdown();
  });

  it('CA-RC2: readOperatorFloor races [first, second] after halfRest instead of discarding a first read that answers 18 ms later', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T03:03:01Z'));
    vi.spyOn(freeze, 'isMaintenanceFrozen').mockReturnValue(false);

    const e = new ServerTableEngine(TABLE_ID) as any;
    try {
      e.running = true;
      e.lifecycleCanMutate = () => true;
      e.isCurrentEngine = () => true;
      e.isBetweenHands = () => true;
      e.isTournamentTable = () => true;
      e.tableInfo = { id: TABLE_ID, club_id: 'club-1', tournament_id: 'tourn-1', cluster_id: null };
      e.hub = { emitEvent: vi.fn() };
      e.nextHandNotBeforeMs = Date.now() + 1_500;

      // Live trace 7dd4c0a2: `first` answers valid open at 768 ms (18 ms after halfRest=750 ms),
      // while `second` (launched at 750 ms) does not finish until 1,579 ms (+829 ms RTT).
      const open = { data: { hold: null, close: null }, error: null };
      const rpc = vi
        .spyOn(supabase, 'rpc')
        .mockImplementationOnce(
          (() => new Promise((resolve) => setTimeout(() => resolve(open), 768))) as any
        )
        .mockImplementationOnce(
          (() => new Promise((resolve) => setTimeout(() => resolve(open), 829))) as any
        );

      e.startPreDealReadOverlap();
      let settledAtOffsetMs: number | null = null;
      const startedAt = Date.now();
      const boundary = e.passOperatorFloorBoundary().then((paused: boolean) => {
        settledAtOffsetMs = Date.now() - startedAt;
        return paused;
      });

      await vi.advanceTimersByTimeAsync(780);
      expect(rpc).toHaveBeenCalledTimes(2);
      expect(
        settledAtOffsetMs,
        'operator floor boundary must settle as soon as first answers at 768 ms, not wait until 1,579 ms'
      ).toBe(768);
      expect(await boundary).toBe(false);
      await vi.advanceTimersByTimeAsync(900);
    } finally {
      e.preciseTimer.dispose();
    }
  });

  it('CA-RC3: TournamentManagerEliminations serves parked gap-balance sources across pre-bustStage (add-on passes, late-reg seating, recoveryStage) and post-balanceStage (expansionStage, handForHandStage) boundaries', async () => {
    vi.spyOn(freeze, 'isMaintenanceFrozen').mockReturnValue(false);
    const tid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const board: BalancerTable[] = [0, 1].map((n) => ({
      tableId: tid(100 + n),
      playerCount: 7, // Balanced 7/7 board!
      maxSeats: 9,
      players: Array.from({ length: 7 }, (_, i) => ({
        userId: tid(1000 + n * 10 + i),
        stack: 10_000,
        seat: i + 1,
      })),
    }));

    vi.spyOn(supabase, 'from').mockImplementation(((relation: string) => {
      const q: Record<string, unknown> = {};
      for (const name of ['select', 'eq', 'in', 'is', 'order', 'gt', 'limit', 'not', 'lte']) {
        q[name] = () => q;
      }
      q.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve(
          relation === 'tournament_manager_wakes'
            ? { data: [], error: null }
            : { data: [], count: 14, error: null }
        ).then(resolve);
      return q;
    }) as never);

    const m: any = new TournamentManager(tid(1), {} as any, tid(9), performance.now() + 60_000);
    m.running = true;
    m.lifecycleEpoch.begin();
    m.eliminationMutationAllowed = () => true;
    m.recoverF06OriginalAdmissions = vi.fn(async () => {});
    m.visitTournamentBreakPage = vi.fn(async () => true);
    m.redrivePendingTournamentSeatMoveOutcomes = vi.fn(async () => true);
    m.tournamentBreakDiscoveryComplete = true;
    m.isFinalTable = false;
    m.isOnBreak = () => false;
    m.gameServer = { ownsTournamentTableEngine: () => true };
    m.broadcast = vi.fn(async () => true);
    m.requestUrgentEliminationSweepAfter = vi.fn();
    m.requestEliminationSweep = vi.fn();
    m.resumeCommittedTerminalCleanup = vi.fn(async () => false);
    m.tournamentCache = {
      variant: 'nlh',
      tournament_type: 'MTT',
      payout_structure: [{ place: 1, percentage: 100 }],
    };

    const makeFakeTable = () => ({
      dealing: false,
      parkForTournamentMove: vi.fn(async () => false),
      releaseTournamentMovePause: vi.fn(),
      awaitsTournamentMoveClaim: vi.fn(() => false),
      hasClaimedTournamentMoveBoundary: vi.fn(() => false),
      hasActiveOrForeignTournamentMoveClaim: vi.fn(() => false),
      isBetweenHands: () => true,
      hasSettlementInFlight: () => false,
      getCurrentButtonSeat: () => 0,
      getHandCount: () => 42,
      wakeWaitingForPlayers: vi.fn(),
    });
    const engines = new Map<string, ReturnType<typeof makeFakeTable>>();
    for (const t of board) engines.set(t.tableId, makeFakeTable());
    m.tableEngines = engines;
    m.liveTournamentTableIdsWithPlayers = vi.fn(async () => board.map((t) => t.tableId));
    m.loadBalancerTables = vi.fn(async () =>
      board.map((t) => ({ ...t, players: t.players.map((p) => ({ ...p })) }))
    );

    const sourceId = board[0]!.tableId;
    const sourceEngine = engines.get(sourceId)!;
    const parkSource = () => {
      m.gapBalanceFencedSources.add(sourceId);
      sourceEngine.awaitsTournamentMoveClaim.mockReturnValue(true);
      sourceEngine.releaseTournamentMovePause.mockClear();
    };

    // 1. Pre-bustStage (`recoveryStage` / add-on offer loop): a table already parked when the sweep
    // starts is released BEFORE `refreshChipCapInputs` / `recoverPendingBountyObligations` run!
    let releasedBeforeRecovery = false;
    m.refreshChipCapInputs = vi.fn(async () => {
      releasedBeforeRecovery = sourceEngine.releaseTournamentMovePause.mock.calls.length === 1;
    });
    m.recoverPendingBountyObligations = vi.fn(async () => false); // stops in recoveryStage to isolate stage 0!
    parkSource();
    m.eliminationSweepCursor.reset();
    await m.runEliminationSweep(new AbortController().signal);
    expect(
      releasedBeforeRecovery,
      'parked gap-balance source must be served at the top of recoveryStage before slow recovery RPCs run'
    ).toBe(true);

    // 2. Post-balanceStage (`expansionStage` & `handForHandStage`): a table that parks right as
    // `expansionStage` begins is released BEFORE `checkDynamicTableExpansion` and `handForHandStage`!
    let releasedBeforeExpansion = false;
    let releasedBeforeHandForHand = false;
    m.checkDynamicTableExpansion = vi.fn(async () => {
      releasedBeforeExpansion = sourceEngine.releaseTournamentMovePause.mock.calls.length === 1;
      // Simulate another fenced source parking during checkDynamicTableExpansion before handForHandStage!
      parkSource();
      return true;
    });
    const origFrom = supabase.from;
    vi.spyOn(supabase, 'from').mockImplementation(((relation: string) => {
      if (relation === 'tournament_players') {
        releasedBeforeHandForHand = sourceEngine.releaseTournamentMovePause.mock.calls.length === 1;
      }
      return (origFrom as any).call(supabase, relation);
    }) as never);

    parkSource();
    m.eliminationSweepCursor.reset();
    m.eliminationSweepCursor.advanceTo(6);
    await m.runEliminationSweep(new AbortController().signal);
    expect(
      releasedBeforeExpansion,
      'parked gap-balance source must be served at the top of expansionStage before dynamic table creation'
    ).toBe(true);
    expect(
      releasedBeforeHandForHand,
      'parked gap-balance source must be served at the top of handForHandStage before playing-count queries'
    ).toBe(true);
  });

  it('CA-RC4: HorseOwnPublicHistory prioritises follow-up category enrichment ahead of queued primary reads under the shared 5s AbortSignal and BackgroundDatabaseBulkhead bounds single-source wire bursts', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T03:08:00Z'));
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(new Error('TimeoutError')), ms);
      (t as { unref?: () => void }).unref?.();
      return ctl.signal;
    });

    // Simulate production `[BackgroundDbBulkhead] horse_own_public_history ran out its deadline parked after 1063ms: inFlight=4/4 parked=7`:
    // Route mocked supabase.rpc and supabase.from through a dedicated 4-slot BackgroundDatabaseBulkhead
    // (transitHeadroom: 1 so all 4 slots are held) where 3 slow primary reads hold 3 slots and 7 more
    // unstarted 4s primary reads queue up while our observer's primary read runs for 3,900 ms!
    const testBg = new BackgroundDatabaseBulkhead({
      maxInFlight: 4,
      transitHeadroom: 1,
      log: () => {},
    });
    const heldSlots: BackgroundDbPermit[] = [
      testBg.acquire('horse_own_public_history') as BackgroundDbPermit,
      testBg.acquire('horse_own_public_history') as BackgroundDbPermit,
      testBg.acquire('horse_own_public_history') as BackgroundDbPermit,
    ];
    const parkedWaiters: Array<Promise<BackgroundDbPermit>> = [];

    vi.spyOn(supabase, 'rpc').mockImplementation(((fnName: string, _args: any) => {
      let sig: AbortSignal | undefined;
      const builder: any = {
        abortSignal(s: AbortSignal) {
          sig = s;
          return builder;
        },
        then(onFulfilled: any, onRejected: any) {
          const p = (async () => {
            const got = testBg.acquire('horse_own_public_history', sig);
            const permit = got instanceof Promise ? await got : got;
            try {
              // While our primary read is on the wire, 7 new unstarted primary reads park behind the 4 held slots!
              if (fnName === 'fn_horse_own_public_history_read_v3' && parkedWaiters.length === 0) {
                for (let i = 0; i < 7; i++) {
                  const w = testBg.acquire(
                    'horse_own_public_history',
                    undefined,
                    false
                  ) as Promise<BackgroundDbPermit>;
                  w.catch(() => undefined);
                  parkedWaiters.push(w);
                }
              }
              const delay = fnName === 'fn_horse_own_public_history_read_v3' ? 3_900 : 50;
              await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => {
                  if (sig?.aborted) reject(sig.reason ?? new Error('aborted'));
                  else resolve();
                }, delay);
                sig?.addEventListener(
                  'abort',
                  () => {
                    clearTimeout(timer);
                    reject(sig?.reason ?? new Error('aborted'));
                  },
                  { once: true }
                );
              });
              if (fnName === 'fn_horse_own_public_history_read_v3') {
                return {
                  data: {
                    definitionMd5: HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
                    window: {
                      version: 1,
                      source: 'original_dealt_public_v1',
                      context: {
                        version: 1,
                        observerId: OBSERVER_ID,
                        variant: 'nlh',
                        format: 'mtt',
                        dealtCount: 9,
                      },
                      capped: false,
                      hands: [
                        {
                          handId: HAND_ID,
                          tableId: TABLE_ID,
                          handNumber: 63019041,
                          observerId: OBSERVER_ID,
                          observerSeat: 1,
                          position: 'BTN',
                          playersDealt: 9,
                          variant: 'nlh',
                          format: 'mtt',
                          playedAtMs: 100,
                          bigBlind: 200,
                          actions: [],
                          results: null,
                        },
                      ],
                    },
                  },
                  error: null,
                };
              }
              return { data: null, error: null };
            } finally {
              testBg.release(permit, true);
            }
          })();
          return p.then(onFulfilled, onRejected);
        },
      };
      return builder;
    }) as any);

    vi.spyOn(supabase, 'from').mockImplementation(((_table: string) => {
      let sig: AbortSignal | undefined;
      const builder: any = {
        select: () => builder,
        in: () => builder,
        limit: () => builder,
        abortSignal(s: AbortSignal) {
          sig = s;
          return builder;
        },
        then(onFulfilled: any, onRejected: any) {
          const p = (async () => {
            // Acquires via default `continuation = isBackgroundDbContinuation()` (true inside Call 2!):
            const got = testBg.acquire('horse_own_public_history', sig);
            // Free 1 held slot 100 ms after Call 2 parks (at t=4,000 ms, 1,000 ms before 5s deadline!):
            // Without continuation priority, Call 2 sits behind all 7 unstarted primary reads and aborts at 5,000 ms!
            setTimeout(() => {
              const freed = heldSlots.pop();
              if (freed) testBg.release(freed, true);
            }, 100);
            const permit = got instanceof Promise ? await got : got;
            try {
              await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => {
                  if (sig?.aborted) reject(sig.reason ?? new Error('aborted'));
                  else resolve();
                }, 40);
                sig?.addEventListener(
                  'abort',
                  () => {
                    clearTimeout(timer);
                    reject(sig?.reason ?? new Error('aborted'));
                  },
                  { once: true }
                );
              });
              return {
                data: [
                  {
                    id: HAND_ID,
                    game_variant: 'nlh',
                    showdown: false,
                    community_cards2: null,
                    community_cards3: null,
                    rit_boards: null,
                    public_memory_domain: null,
                  },
                ],
                error: null,
              };
            } finally {
              testBg.release(permit, true);
            }
          })();
          return p.then(onFulfilled, onRejected);
        },
      };
      return builder;
    }) as any);

    expect(backgroundDatabaseBulkhead).toBeInstanceOf(BackgroundDatabaseBulkhead);
    const pending = readHorseOwnPublicHistory({
      version: 1,
      observerId: OBSERVER_ID,
      variant: 'nlh',
      format: 'mtt',
      dealtCount: 9,
    });
    await vi.advanceTimersByTimeAsync(4_500);
    const loaded = await pending;
    testBg.openForShutdown();
    expect(loaded).not.toBeNull();
    expect(
      getHorseOwnPublicHistoryReadCacheStats().entries,
      'Call 2 continuation must jump ahead of 7 unstarted primary reads and populate rawReadCache before the shared 5s deadline'
    ).toBe(1);

    // BackgroundDatabaseBulkhead single-source wire cap under measured transit:
    let bgClock = 1_000;
    const bg = new BackgroundDatabaseBulkhead({ now: () => bgClock, log: () => {} });
    for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES * 2; i++) {
      const p = bg.acquire(`warm-${i % 2}`) as BackgroundDbPermit;
      bgClock += 110;
      bg.release(p, true);
      bgClock += 5;
    }
    expect(bg.snapshot().transitFloorMs).toBeGreaterThan(0);

    const historyWire: BackgroundDbPermit[] = [];
    for (let i = 0; i < 12; i++) {
      const got = bg.acquire('horse_own_public_history');
      if (got instanceof Promise) got.catch(() => undefined);
      else historyWire.push(got);
    }
    expect(historyWire.length).toBeLessThanOrEqual(
      BACKGROUND_DB_MAX_IN_FLIGHT * 3 - BACKGROUND_DB_SOURCE_SHARE
    );
    // Another critical background source (TournamentBrainContext) still enters the wire without parking!
    const tbc = bg.acquire('TournamentBrainContext');
    expect(
      tbc,
      'TournamentBrainContext must not be locked out of all 12 wire slots by horse_own_public_history'
    ).not.toBeInstanceOf(Promise);
    bg.openForShutdown();
  });

  it('CA-RC5: caches standalone (non-cluster) cash table horse top-up plans for 60 s instead of repeating multi-table !inner JOINs every hand', async () => {
    vi.spyOn(freeze, 'isMaintenanceFrozen').mockReturnValue(false);
    const selectColumns: string[] = [];
    const rows = [0, 1, 2].map((i) => ({
      id: `seat-${i}`,
      table_id: 'standalone-max-table',
      user_id: `horse-${i}`,
      club_id: 'club-1',
      stack: 400, // Full maxBuyIn stack -> 0 eligible top-ups needed!
      auto_rebuy: true, // Already synced to 100% max-cash share!
      is_sitting_out: false,
      leave_pending: false,
      profile: { is_horse: true },
      table: {
        cluster_id: null,
        game_variant: 'nlh',
        small_blind: 1,
        big_blind: 2,
        tournament_id: null,
        is_deleted: false,
        arena: { asset: 'chips' },
        cluster: null,
      },
    }));

    vi.spyOn(supabase, 'from').mockImplementation(((tableName: string) => {
      let pendingIds: string[] = [];
      const builder: any = {
        select(cols: string) {
          if (tableName === 'table_seats' && cols !== 'id') selectColumns.push(cols);
          if (cols === 'id') {
            return Promise.resolve({
              data: rows.filter((r) => pendingIds.includes(r.id)).map((r) => ({ id: r.id })),
              error: null,
            });
          }
          return builder;
        },
        update(patch: { auto_rebuy: boolean }) {
          return {
            eq: () => ({
              in: (_col: string, ids: string[]) => {
                pendingIds = ids;
                for (const r of rows) if (ids.includes(r.id)) r.auto_rebuy = patch.auto_rebuy;
                return builder;
              },
            }),
          };
        },
        is: () => builder,
        eq: () => builder,
        in: () => builder,
        gt: () => builder,
        order: () => builder,
        limit: async () => ({ data: rows, error: null }),
      };
      return builder;
    }) as any);

    // Hand 1 (cache miss): validates standalone table eligibility via tables!inner JOIN.
    const first = await readHorseTopUpBatch('standalone-max-table', () => true, 400, null, true);
    expect(first?.size).toBe(3);
    expect(selectColumns).toHaveLength(1);
    expect(selectColumns[0]).toContain('table:tables!table_seats_table_id_fkey!inner');

    // Hand 2 (15 s later, within 60 s TTL): hits cached plan and runs lightweight single-table read (no 4-table JOIN!).
    const second = await readHorseTopUpBatch('standalone-max-table', () => true, 400, null, true);
    expect(second?.size).toBe(3);
    expect(selectColumns).toHaveLength(2);
    expect(selectColumns[1]).not.toContain('table:tables!table_seats_table_id_fkey!inner');
  });
});
