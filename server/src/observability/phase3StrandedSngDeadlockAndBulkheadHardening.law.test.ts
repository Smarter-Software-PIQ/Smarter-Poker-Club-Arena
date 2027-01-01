/**
 * LAW: Phase 3 Tournament Stranded-Seat Prevention & Self-Healing, Cluster Close
 * Self-Deadlock Elimination, Bulkhead Separation, F06 River-Peel Retention, and
 * LAW 8 Handler Durability Hardening (2026-12-29)
 *
 * Covers root causes discovered during the post-13:00 CST live production audit:
 *  1. CA-P3-RC1a: Tournament `ServerTableEngine` identifies as a tournament table
 *     from construction (`engineLeaseScope === 'tournament'`) before `tableInfo`
 *     loads, preventing startup `POST /leave-occupancy` races from invoking
 *     `atomicCashout` and stranding SNG entrants (`3d18c3e7`).
 *  2. CA-P3-RC1b: `TournamentManager.absorbSeatlessPlayers()` wires
 *     `planSeatlessReseats` + `assignTournamentPlayerSeatAtomically` to
 *     deterministically re-seat stranded `status = 'playing'` entrants (`chips > 0`)
 *     on resume and periodic orphan sweeps.
 *  3. CA-P3-RC2: `stopIfClusterTableClosed()` never deadlocks against its own
 *     `dealingLoopPromise` for 20s (`idle_cluster_closed exceeded 20s`).
 *  4. CA-P3-RC5: Boot `requestUrgentEliminationSweepAfter` before scheduler
 *     registration latches `pendingBootBustSweep`, paces rebuy-window retries,
 *     and gates `table_stacks_still_refused` alerts on closed entry/rebuy pools.
 *  5. CA-P3-RC6: `LightningHandBackend.loadHostRules` caches host table rules
 *     (30s TTL + single-flight + transient retry/stale fallback) and
 *     `HandProjection` avoids N-way `commit_wake_failed` duplicate fan-out.
 *  6. CA-P3-RC7: Interactive `OpponentHudStore` / `PlayerHudFormatStore` reads
 *     route outside the 4-slot `backgroundDatabaseBulkhead` onto `serviceReadBulkhead`,
 *     skip background retry/catch-up promises in `warmSeatsAndAwait`, and warm
 *     both single and batch tournament seat moves.
 *  7. CA-P3-RC8: F06 river runouts await 5th-card retention before sleeping
 *     `ALL_IN_RIVER_REVEAL_MS`, `getTableState()` observes `riverPresentation`,
 *     and `LightningHandHost` stamps `river_deadline_ms: 0` on 5-card runouts.
 *  8. CA-P3-RC9 & CA-P3-RC10: Foreground `awaitInFlightChipContinuity` claims
 *     unstarted tasks without waiting behind `backgroundDatabaseBulkhead`,
 *     wrapped start/F06 errors preserve `{ cause }` (`isStartReadOutage` walks
 *     `.cause`), `handleDiscard` / `handlePreaction` enforce LAW 8
 *     `awaitActionPersistence()`, and `'deal_error_backoff'` is tracked in
 *     `NEXT_HAND_GAP_TRACKED_PHASES` & `NEXT_HAND_CADENCE_TRACKED_STAGES`.
 */
import { readFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import { ServerTableEngineBase } from '../engine/ServerTableEngineBase.js';
import { handleDiscard } from '../handlers/discard.js';
import { handlePreaction } from '../handlers/preaction.js';
import * as authMod from '../http/auth.js';
import { createSupabaseLightningHandBackend } from '../lightning/LightningHandBackend.js';
import {
  NEXT_HAND_CADENCE_TRACKED_STAGES,
  NEXT_HAND_GAP_TRACKED_PHASES,
} from './engineInstruments.js';
import { F06HandPermit } from '../services/F06HandPermit.js';
import { OpponentHudStore, supabaseHudDeps } from '../services/OpponentHudStore.js';
import {
  currentBackgroundDbLaneSource,
  runInBackgroundDbLane,
} from '../services/supabase/backgroundDatabaseBulkhead.js';
import * as seatsMod from '../services/supabase/seats.js';
import { supabase } from '../services/supabase/client.js';
import * as tablesMod from '../services/supabase/tables.js';
import { TournamentManager } from '../tournament/TournamentManager.js';
import * as seatAssignMod from '../tournament/tournamentSeatAssignmentRpc.js';
import type { GameServer } from '../GameServer.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const readRepo = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

const flushMicrotasks = async (turns = 10): Promise<void> => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

describe('LAW: Phase 3 stranded SNG prevention/self-healing, cluster-close deadlock fix, bulkhead separation, and LAW 8 durability (2026-12-29)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 29, 20, 0, 0) });
    vi.spyOn(Math, 'random').mockReturnValue(0.25);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1a. Tournament ServerTableEngine identifies as a tournament table before tableInfo loads and refuses startup atomicCashout races (3d18c3e7)', async () => {
    const cashoutSpy = vi.spyOn(seatsMod, 'atomicCashout').mockResolvedValue(undefined as any);
    const engine = new ServerTableEngine('6cd1f886-07b9-42bb-9704-b9c87e4d78d9', {
      scope: 'tournament',
      verified: false,
      generation: null,
      tournamentId: '3d18c3e7-7a34-454b-a843-0288562f9fdd',
      proofDeadlineMonotonicMs: null,
    });

    // Simulate startup window right after admitManagedTableEngine() before loadTable() resolves tableInfo.
    expect((engine as any).tableInfo).toBeNull();
    expect((engine as any).isTournamentTable()).toBe(true);

    const leaveRes = await engine.leaveTable('e55f038b-a62b-432a-857e-91ae61d42217', {
      seatNumber: 1,
      occupancyId: '4fa8910c-121d-4c48-aa05-f082547204a0',
    });
    expect(cashoutSpy).not.toHaveBeenCalled();
    expect(leaveRes).toMatchObject({ success: false, code: 'STALE_OCCUPANCY' });
  });

  it('1b. TournamentManager.absorbSeatlessPlayers re-seats stranded playing entrants (chips > 0, no live seat) via assignTournamentPlayerSeatAtomically and wakes waiting dealer', async () => {
    const assignSpy = vi
      .spyOn(seatAssignMod, 'assignTournamentPlayerSeatAtomically')
      .mockResolvedValue({
        tournamentId: '3d18c3e7-7a34-454b-a843-0288562f9fdd',
        userId: 'e55f038b-a62b-432a-857e-91ae61d42217',
        tableId: '6cd1f886-07b9-42bb-9704-b9c87e4d78d9',
        seatId: '55f133f8-f443-40e5-99d6-4ba2374d409a',
        seatNumber: 1,
        stack: 300,
        currentPlayers: 2,
        assignedAt: '2026-12-29T20:00:00.000Z',
        replayed: false,
      });

    vi.spyOn(supabase, 'from').mockImplementation(((relation: string) => {
      const q: Record<string, unknown> = {};
      for (const name of ['select', 'eq', 'in', 'is', 'gt', 'order', 'limit']) q[name] = () => q;
      q.then = (onFulfilled: (v: unknown) => unknown) => {
        if (relation === 'tables') {
          return Promise.resolve({
            data: [
              {
                id: '6cd1f886-07b9-42bb-9704-b9c87e4d78d9',
                status: 'waiting',
                is_deleted: false,
                max_players: 2,
              },
            ],
            error: null,
          }).then(onFulfilled);
        }
        if (relation === 'table_seats') {
          return Promise.resolve({
            data: [
              {
                id: '8329bb82-63cf-411e-834f-22670d364095',
                table_id: '6cd1f886-07b9-42bb-9704-b9c87e4d78d9',
                user_id: '4b2d172a-b413-4ae5-9965-32aeefa0e849',
                seat_number: 2,
                stack: 300,
              },
            ],
            error: null,
          }).then(onFulfilled);
        }
        if (relation === 'tournament_players') {
          return Promise.resolve({
            data: [
              {
                id: 'b5a782e8-7e17-4768-a4a2-88a3aa1e6a34',
                user_id: 'e55f038b-a62b-432a-857e-91ae61d42217',
                chips: 300,
                table_id: '6cd1f886-07b9-42bb-9704-b9c87e4d78d9',
                seat_number: 1,
                eliminated_at: null,
                rebuy_prompt_until: null,
              },
              {
                id: '0b729606-3db9-4a6c-9615-7ae4babb6d4b',
                user_id: '4b2d172a-b413-4ae5-9965-32aeefa0e849',
                chips: 300,
                table_id: '6cd1f886-07b9-42bb-9704-b9c87e4d78d9',
                seat_number: 2,
                eliminated_at: null,
                rebuy_prompt_until: null,
              },
            ],
            error: null,
          }).then(onFulfilled);
        }
        return Promise.resolve({ data: [], error: null }).then(onFulfilled);
      };
      return q;
    }) as any);

    const mgr = new TournamentManager(
      '3d18c3e7-7a34-454b-a843-0288562f9fdd',
      { ownsTournamentTableEngine: () => true } as unknown as GameServer,
      'dbfe4782-89c6-487b-b45a-6ab8541e7f71',
      performance.now() + 60_000
    );
    (mgr as any).lifecycleEpoch.begin();
    (mgr as any).running = true;
    const wakeSpy = vi.fn();
    (mgr as any).tableEngines.set('6cd1f886-07b9-42bb-9704-b9c87e4d78d9', {
      wakeWaitingForPlayers: wakeSpy,
      getTableInfo: () => ({ game_variant: 'plo4' }),
    });

    expect(typeof (mgr as any).absorbSeatlessPlayers).toBe('function');
    const reseated = await (mgr as any).absorbSeatlessPlayers();
    expect(reseated).toBe(1);
    expect(assignSpy).toHaveBeenCalledWith({
      tournamentId: '3d18c3e7-7a34-454b-a843-0288562f9fdd',
      userId: 'e55f038b-a62b-432a-857e-91ae61d42217',
      tableId: '6cd1f886-07b9-42bb-9704-b9c87e4d78d9',
      seatNumber: 1,
    });
    expect(wakeSpy).toHaveBeenCalledOnce();
  });

  it('2. stopIfClusterTableClosed resolves immediately when called inside dealingLoopPromise instead of self-deadlocking for 20s', async () => {
    vi.spyOn(supabase, 'from').mockImplementation((() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { lifecycle: 'closed', status: 'closed' },
            error: null,
          }),
        }),
      }),
    })) as any);

    const engine = new ServerTableEngine('11111111-2222-4333-8444-555555555555');
    (engine as any).tableInfo = {
      id: '11111111-2222-4333-8444-555555555555',
      cluster_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      game_type: 'cash',
    };
    (engine as any).running = true;
    (engine as any).seatedPlayers = [];
    (engine as any).lastClusterClosedCheckAt = 0;

    let loopCompleted = false;
    const simulatedLoop = (async () => {
      await (engine as any).stopIfClusterTableClosed();
      loopCompleted = true;
    })();
    (engine as any).dealingLoopPromise = simulatedLoop;

    await flushMicrotasks(20);
    expect(loopCompleted).toBe(true);
    expect((engine as any).running).toBe(false);
    await simulatedLoop;
  });

  it('3. Boot requestUrgentEliminationSweepAfter latches pendingBootBustSweep until registerEliminationScheduler and paces rebuy-window recovery delays', () => {
    const mgr = new TournamentManager(
      'a49ab02b-9e03-4011-88e5-cc368ee97ef4',
      {} as GameServer,
      'dbfe4782-89c6-487b-b45a-6ab8541e7f71',
      performance.now() + 60_000
    );
    (mgr as any).lifecycleEpoch.begin();
    (mgr as any).running = true;

    // Before startEliminationChecker registers the scheduler, urgent wake latches pendingBootBustSweep.
    (mgr as any).requestUrgentEliminationSweepAfter(0);
    expect((mgr as any).pendingBootBustSweep).toBe(true);

    // Pacing window from a 20s remaining rebuy_prompt_until suppresses premature 250ms retry spam.
    const promptIso = new Date(Date.now() + 20_000).toISOString();
    (mgr as any).noteTableEliminationPendingWindow('31c0d1b1-035e-40b5-93ed-20dcf8f7b3b5', [
      { rebuy_prompt_until: promptIso },
    ]);
    expect(
      (mgr as any).shouldSuppressPendingEliminationAdmissionReport(
        '31c0d1b1-035e-40b5-93ed-20dcf8f7b3b5',
        new Error('f06_movement_admission_unproven [55000]: F06_MOVEMENT_ELIMINATION_UNPROVEN')
      )
    ).toBe(true);

    const turnsSrc = readRepo('server/src/engine/ServerTableEngineTurns.ts');
    expect(turnsSrc).toContain('const closedRosterAndChipPool =');
    expect(turnsSrc).toContain(
      'noteTableStacksInField(joined.outcome, this.tableId, closedRosterAndChipPool)'
    );
  });

  it('4. LightningHandBackend.loadHostRules caches host table rules across consecutive hands, coalesces concurrent loads, and falls back on transient refresh timeouts', async () => {
    const fakeRules = {
      id: 'cccccccc-1111-4222-8333-444444444444',
      club_id: 'fade0000-0000-0000-0000-000000000001',
      game_variant: 'nlh',
      small_blind: 1,
      big_blind: 2,
      max_players: 6,
      club_rake_defaults: { default_rake_percent: 5, rake_cap: 3 },
    } as any;
    const loadSpy = vi.spyOn(tablesMod, 'loadTable').mockResolvedValue(fakeRules);

    const backend = createSupabaseLightningHandBackend();
    const [r1, r2] = await Promise.all([
      backend.loadHostRules(fakeRules.id),
      backend.loadHostRules(fakeRules.id),
    ]);
    const r3 = await backend.loadHostRules(fakeRules.id);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(r1.id).toBe(fakeRules.id);
    expect(r2.id).toBe(fakeRules.id);
    expect(r3.id).toBe(fakeRules.id);

    // Advance past 30s TTL (still within 5m stale grace) and simulate transient supabase_timeout: serves cached rules instead of abandoning deal!
    await vi.advanceTimersByTimeAsync(31_000);
    loadSpy.mockRejectedValue(
      new Error('Failed to load kill settings for table: Error: supabase_timeout')
    );
    const fallbackRules = await backend.loadHostRules(fakeRules.id);
    expect(fallbackRules.id).toBe(fakeRules.id);
  });

  it('5. Interactive OpponentHudStore reads execute outside BackgroundDatabaseBulkhead while background loads stay in BackgroundDatabaseBulkhead and do not stall warmSeatsAndAwait', async () => {
    const observedBgSources: Array<string | null> = [];
    const deps = supabaseHudDeps({
      rpc: () => ({
        abortSignal: async () => {
          observedBgSources.push(currentBackgroundDbLaneSource());
          return { data: [], error: null, status: 200 };
        },
      }),
    });

    // Direct / pre-deal read executes outside BackgroundDatabaseBulkhead (on serviceReadBulkhead).
    await deps.read(['11111111-1111-4111-8111-111111111111'], 'nlh', new AbortController().signal);
    // Background maintenance read preserves its background lane source.
    await runInBackgroundDbLane('opponent_hud_store', () =>
      deps.read(['11111111-1111-4111-8111-111111111111'], 'nlh', new AbortController().signal)
    );
    expect(observedBgSources).toEqual([null, 'opponent_hud_store']);

    // Background retry load hanging for 2,000ms must NOT stall warmSeatsAndAwait for 150ms!
    let releaseSlowRetry!: () => void;
    let callNum = 0;
    const store = new OpponentHudStore({
      now: () => Date.now(),
      read: async () => {
        callNum++;
        if (callNum === 1) throw new Error('initial transient failure');
        await new Promise<void>((r) => {
          releaseSlowRetry = r;
        });
        return [];
      },
      upsert: async () => [],
      recent: async () => [],
    });
    store.setPlayerHudReason(true);
    const uid = '22222222-2222-4222-8222-222222222222';
    store.warm([uid], 'nlh', 'sit');
    await flushMicrotasks();
    // Advance 500ms to fire retryFailed background load, which stays in-flight.
    await vi.advanceTimersByTimeAsync(500);
    await flushMicrotasks();
    expect(callNum).toBeGreaterThanOrEqual(2);

    const startMs = Date.now();
    const res = await store.warmSeatsAndAwait([uid], 'nlh', false, 150, 'hand');
    expect(Date.now() - startMs).toBe(0);
    expect(res.timedOut).toBe(false);
    releaseSlowRetry();
    await flushMicrotasks();
  });

  it('6. River presentation: getTableState() observes recovered 5-card river with river_deadline_ms=0, F06 runouts await 5th-card retention, and LightningHandHost sets river_deadline_ms=0', () => {
    const engine = Object.create(ServerTableEngine.prototype) as any;
    engine.tableId = '33333333-4444-4555-8666-777777777777';
    engine.tableInfo = {
      id: engine.tableId,
      max_players: 6,
      game_variant: 'nlh',
      is_anonymous: false,
    };
    engine.handCount = 42;
    engine.runoutRevealActive = true;
    engine.handPreparedUnderTheRest = false;
    engine.pendingOriginalContinuation = null;
    engine.handContinuation = null;
    engine.currentHandDealerSeat = 1;
    engine.currentHandWinnerIds = [];
    engine.playerTurnStartTime = 0;
    engine.playerTurnDuration = 15;
    engine.dealingHaltLock = false;
    engine.showHandCards = null;
    engine.seatedPlayers = [];
    engine.disconnectEngine = { isSittingOut: () => false };
    engine.timeBankEngine = { getRemainingSeconds: () => 30, getUsesRemaining: () => 2 };
    engine.chipContinuity = { seatFields: () => ({}) };
    engine.postedBlindSeatsForLabels = () => ({ smallBlindSeat: 1, bigBlindSeat: 2 });
    engine.activeHandVariant = () => 'nlh';
    engine.bombPotSnapshotFields = () => ({});
    engine.killPotSnapshotFields = () => ({});
    engine.anteSnapshotFields = () => ({});
    engine.handBlindSnapshotFields = () => ({});
    engine.tournamentHudSnapshotFields = () => ({});
    engine.bettingStructureFields = () => ({});
    engine.publishedActionContext = () => null;
    engine.pineappleDiscardSnapshotFields = () => ({
      discard_deadline_ms: null,
      discard_deadlines: {},
      discard_duration_ms: 0,
    });
    engine.isSeatPublishedDisconnected = () => false;
    engine.seatIdentity = () => ({
      username: 'Hero',
      avatar_url: '',
      equipped_frame: '',
      equipped_aura: '',
    });
    engine.seatBountyFields = () => ({});
    engine.continuityStack = (_u: string, s: number) => s;
    engine.rosterStackByUserMap = () => new Map();
    engine.isMuckedAtShowdown = () => false;
    engine.includeOccupiedSeats = (s: unknown) => s;
    engine.handController = {
      computeLivePots: () => [{ amount: 100, eligiblePlayers: ['u1', 'u2'] }],
      getState: () => ({
        stage: 'river',
        pot: 100,
        pots: [{ amount: 100, eligiblePlayers: ['u1', 'u2'] }],
        communityCards: ['Ah', 'Kh', 'Qh', 'Jh', 'Th'],
        currentBet: 0,
        minRaise: 2,
        dealerSeat: 1,
        activePlayerSeat: -1,
        players: [],
      }),
    };

    // HTTP resync on a recovered 5-card river hand (no earlier street seen) must stamp river_deadline_ms: 0!
    const state = engine.getTableState('u1');
    expect(state.river_deadline_ms).toBe(0);

    const runoutSrc = readRepo('server/src/engine/ServerTableEngineRunout.ts');
    expect(runoutSrc).toContain('cards === 5 && this.handContinuation?.isUnretained?.()');
    const lightningHostSrc = readRepo('server/src/lightning/LightningHandHost.ts');
    expect(lightningHostSrc).toContain('river_deadline_ms: 0');
  });

  it('7. awaitInFlightChipContinuity claims unstarted tasks directly, wrapped F06/start errors preserve { cause } (isStartReadOutage walks .cause), LAW 8 discard/preaction await persistence, and deal_error_backoff is tracked', async () => {
    // 7a. Recursive .cause walk in isStartReadOutage + F06HandPermit { cause } preservation
    const pgTimeout = Object.assign(new Error('canceling statement due to statement timeout'), {
      code: '57014',
    });
    const wrapped = new Error('f06_allocation_unproven', { cause: pgTimeout });
    expect((ServerTableEngineBase as any).isStartReadOutage(wrapped)).toBe(true);
    expect((ServerTableEngineBase as any).isTransientDbError(wrapped)).toBe(true);

    const permit = new F06HandPermit(
      {
        tournament_id: '3d18c3e7-7a34-454b-a843-0288562f9fdd',
        lease_generation: 'dbfe4782-89c6-487b-b45a-6ab8541e7f71',
        table_id: '6cd1f886-07b9-42bb-9704-b9c87e4d78d9',
        lifecycle: '1',
        permit_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        hand_number: '100',
        custody_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      },
      async () => ({ data: null, error: pgTimeout }),
      () => true,
      () => true
    );
    let caughtPermitErr: unknown = null;
    try {
      await permit.reserve();
    } catch (e) {
      caughtPermitErr = e;
    }
    expect((caughtPermitErr as Error)?.message).toBe('f06_permit_unproven');
    expect((caughtPermitErr as { cause?: unknown })?.cause).toBe(pgTimeout);

    // 7b. Foreground awaitInFlightChipContinuity claims unstarted task without waiting on stuck background promise
    const proto = Object.create(ServerTableEngine.prototype) as any;
    const evaluated: unknown[] = [];
    proto.chipContinuity = {
      evaluate: async (entries: unknown[]) => {
        evaluated.push(entries);
      },
    };
    proto.pendingChipContinuityTask = {
      entries: [{ user_id: 'u1', stack: 200, active: true }],
      claimed: false,
    };
    proto.chipContinuityInFlight = null;
    await proto.awaitInFlightChipContinuity();
    expect(evaluated).toHaveLength(1);
    expect(proto.pendingChipContinuityTask).toBeNull();

    // 7c. LAW 8 F06 durability on handleDiscard & handlePreaction (returns 503 ACTION_OUTCOME_PENDING on failed persistence)
    vi.spyOn(authMod, 'authenticateRequest').mockResolvedValue({ userId: 'u-human-1' } as any);

    const runHttp = async (
      handler: (req: IncomingMessage, res: ServerResponse, deps: any) => Promise<void>,
      url: string,
      payload: Record<string, unknown>,
      fakeEngine: Record<string, unknown>
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const sock = new Socket();
      const req = new IncomingMessage(sock);
      req.method = 'POST';
      req.url = url;
      req.headers = { 'content-type': 'application/json', authorization: 'Bearer test' };
      const res = new ServerResponse(req);
      let rawBody = '';
      const origEnd = res.end.bind(res);
      res.end = ((chunk?: any, ...rest: any[]) => {
        if (chunk) rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        return origEnd(chunk, ...rest);
      }) as any;
      const done = handler(req, res, {
        gameServer: { getTableEngine: () => fakeEngine },
      });
      req.push(JSON.stringify(payload));
      req.push(null);
      await done;
      return { status: res.statusCode, body: JSON.parse(rawBody) };
    };

    const discardOut = await runHttp(
      handleDiscard,
      '/discard',
      { tableId: '6cd1f886-07b9-42bb-9704-b9c87e4d78d9', cardIndex: 1 },
      {
        submitDiscard: () => ({ success: true }),
        awaitActionPersistence: async () => {
          throw new Error('f06_persist_timeout');
        },
      }
    );
    expect(discardOut.status).toBe(503);
    expect(discardOut.body.code).toBe('ACTION_OUTCOME_PENDING');

    const preactionOut = await runHttp(
      handlePreaction,
      '/preaction',
      { tableId: '6cd1f886-07b9-42bb-9704-b9c87e4d78d9', action: 'auto_check_fold' },
      {
        setPreAction: () => ({
          success: true,
          armedToCall: 0,
          immediateActionExecuted: true,
        }),
        awaitActionPersistence: async () => {
          throw new Error('f06_persist_timeout');
        },
      }
    );
    expect(preactionOut.status).toBe(503);
    expect(preactionOut.body.code).toBe('ACTION_OUTCOME_PENDING');

    // 7d. deal_error_backoff tracked in NextHandGap and NextHandCadence sets
    expect(NEXT_HAND_GAP_TRACKED_PHASES.has('deal_error_backoff')).toBe(true);
    expect(NEXT_HAND_CADENCE_TRACKED_STAGES.has('deal_error_backoff')).toBe(true);
  });
});
