import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  EVENT_DB_HEALTHY_RECOVERY_MS,
  EVENT_DB_IDLE_RESET_MS,
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_MIN_IN_FLIGHT,
  EventDatabaseBulkhead,
  runWithEventDbPriority,
} from '../services/supabase/eventDatabaseBulkhead.js';
import {
  TournamentLaneCoordinator,
  tournamentLaneCoordinator,
} from '../services/supabase/tournamentLaneCoordinator.js';
import {
  bindToProcessRoot,
  currentTournamentIdOrNull,
  dataActorHeaders,
  runWithServiceTournamentEventScope,
} from '../services/supabase/dataActorContext.js';
import { isInBackgroundDbLane } from '../services/supabase/backgroundDatabaseBulkhead.js';
import {
  FIRST_DEAL_MICRO_STAGGER_STEP_MS,
  FIRST_DEAL_MAX_WAVES,
  FIRST_DEAL_WAVE_GAP_MS,
  FIRST_DEAL_WAVE_SIZE,
  FirstDealWaves,
} from '../tournament/tableOpenWaves.js';
import {
  emitInProcessTournamentWake,
  registerInProcessTournamentWakeListener,
} from '../tournament/inProcessTournamentWakeBus.js';
import {
  HandContinuationLane,
  type HandContinuationBatch,
} from '../engine/HandContinuationLane.js';
import {
  decodePrivateHandContinuation,
  encodePrivateHandContinuation,
  type PrivateHandContinuation,
} from '../engine/PrivateHandContinuation.js';
import { HandController } from '../engine/HandController.js';
import {
  publishSettledTournamentHand,
  resetSettledTournamentStandingsCoalescerForTests,
  SETTLED_STANDINGS_COALESCE_MS,
} from '../engine/settledTournamentStandings.js';
import { ChannelHub } from '../hub/ChannelHub.js';
import {
  RULE_HOLD_MAX_MS,
  WATCH_GRADED_RULE_HOLD_KINDS,
  type HandCadenceRecord,
} from '../engine/handCadenceSpec.js';
import {
  owedBetweenHandsMs as serverOwedBetweenHandsMs,
  HAND_COMPLETION,
} from '../config/handCompletionSpec.js';
import {
  createLightningFoldSession,
  LIGHTNING_FOLD_POOL_MAX,
  LIGHTNING_FOLD_PRODUCTION_EXPRESS_QUEUE_MAX,
  LIGHTNING_FOLD_PRODUCTION_EXPRESS_WAIT_MS,
  LIGHTNING_FOLD_PRODUCTION_POOL_MAX,
  LIGHTNING_FOLD_SQL,
} from '../services/lightningFoldSession.js';

const SERVER_ROOT = process.cwd();
const REPO_ROOT = join(SERVER_ROOT, '..');
const readRepo = (rel: string) => readFileSync(join(REPO_ROOT, rel), 'utf8');

afterEach(() => {
  resetSettledTournamentStandingsCoalescerForTests();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Phase 6 Prime-Time (8:00-10:00 PM CST) 200-Table Hardening Laws', () => {
  it('Item #17/#1/#6/#11/#13/#4: runs deterministic 200-table (90 + 55 + 55) Prime-Time overlap simulation with Priority-0 preemption, 679-horse Priority-2 burst capping, sqrt(activeTables) fairness, and dynamic high borrowing', async () => {
    let clockMs = 1_000_000;
    const coordinator = new TournamentLaneCoordinator({ now: () => clockMs });
    const bulkhead = new EventDatabaseBulkhead({
      now: () => clockMs,
      random: () => 0.5,
      log: () => undefined,
    });

    const EVENTS = [
      { id: '11111111-1111-4111-8111-111111111190', tables: 90 },
      { id: '22222222-2222-4222-8222-222222222255', tables: 55 },
      { id: '33333333-3333-4333-8333-333333333355', tables: 55 },
    ] as const;
    for (const ev of EVENTS) {
      bulkhead.setEventActiveTables(ev.id, ev.tables);
    }
    expect(EVENTS.reduce((sum, e) => sum + e.tables, 0)).toBe(200);

    // 1. FirstDealWaves: 200 tables across 90 + 55 + 55 receive 50 ms micro-stagger slots
    // while keeping the first slot (k === 0) at exact startMs (0 ms offset).
    const waves = new FirstDealWaves(
      FIRST_DEAL_WAVE_SIZE,
      FIRST_DEAL_WAVE_GAP_MS,
      FIRST_DEAL_MAX_WAVES,
      FIRST_DEAL_MICRO_STAGGER_STEP_MS
    );
    const bookedStartMs = 1_766_500_800_000;
    const singleWaves = new FirstDealWaves();
    expect(singleWaves.assign(bookedStartMs, ['solo-table']).get('solo-table')).toBe(bookedStartMs);
    expect(singleWaves.microStaggerFor(bookedStartMs, 'solo-table')).toBe(0);

    const all200Ids = EVENTS.flatMap((ev) =>
      Array.from({ length: ev.tables }, (_, idx) => `${ev.id}:table-${idx}`)
    );
    const assigned = waves.assign(bookedStartMs, all200Ids, bookedStartMs - 5_000);
    expect(assigned.size).toBe(200);
    const wave0Offsets = [...assigned.values()]
      .map((at) => at - bookedStartMs)
      .filter((offset) => offset < FIRST_DEAL_WAVE_GAP_MS)
      .sort((a, b) => a - b);
    expect(wave0Offsets).toHaveLength(25);
    expect(wave0Offsets[0]).toBe(0);
    expect(wave0Offsets[1]).toBe(FIRST_DEAL_MICRO_STAGGER_STEP_MS);
    expect(wave0Offsets[24]).toBe(24 * FIRST_DEAL_MICRO_STAGGER_STEP_MS);

    // 2. Dynamic high headroom borrowing for 90-table Nightly 35K (> 16 maxPerEvent):
    // When healthy and sibling load leaves >= 6 global slots free, Nightly 35K can borrow
    // up to +6 extra held high slots (16 + 6 = 22), while stopping at 18 global held so
    // sibling tournaments ALWAYS keep >= EVENT_DB_MIN_IN_FLIGHT (6) held slots!
    const nightlyId = EVENTS[0].id;
    const heldHighPermits = [];
    for (let i = 0; i < 22; i++) {
      const res = bulkhead.acquire(nightlyId, undefined, 'high', 'general');
      if (res instanceof Promise) break;
      heldHighPermits.push(res);
    }
    // 24 maxAllEvents - 6 minPerEvent = 18 global held cap before borrowing yields to sibling floor:
    expect(heldHighPermits.length).toBe(ALL_EVENTS_DB_MAX_IN_FLIGHT - EVENT_DB_MIN_IN_FLIGHT);
    expect(heldHighPermits.length).toBe(18);
    expect(heldHighPermits.length).toBeGreaterThan(EVENT_DB_MAX_IN_FLIGHT);

    // Sibling 55-table event STILL immediately acquires its full 6-slot floor synchronously!
    const siblingPermits = [];
    for (let i = 0; i < EVENT_DB_MIN_IN_FLIGHT; i++) {
      const p = bulkhead.acquire(EVENTS[1].id, undefined, 'high', 'general');
      expect(p instanceof Promise).toBe(false);
      if (!(p instanceof Promise)) siblingPermits.push(p);
    }
    expect(siblingPermits).toHaveLength(EVENT_DB_MIN_IN_FLIGHT);
    for (const p of [...heldHighPermits, ...siblingPermits]) {
      bulkhead.release(p, 'ok');
    }

    // 3. sqrt(activeTables) weighted fairness in pump():
    // Compare a 90-table event vs a 5-table event when global slots saturate.
    const smallEventId = '44444444-4444-4444-8444-444444444405';
    bulkhead.setEventActiveTables(smallEventId, 5);
    const pinGlobal = [];
    // Give nightly 3 in-flight and smallEvent 1 in-flight (both non-idle):
    // raw: 3 vs 1, but weighted: 3 / sqrt(90) = 0.316 < 1 / sqrt(5) = 0.447 -> nightly wins next slot!
    for (let i = 0; i < 3; i++) {
      const p = bulkhead.acquire(nightlyId, undefined, 'high', 'general');
      if (!(p instanceof Promise)) pinGlobal.push(p);
    }
    {
      const p = bulkhead.acquire(smallEventId, undefined, 'high', 'general');
      if (!(p instanceof Promise)) pinGlobal.push(p);
    }
    while (pinGlobal.length < ALL_EVENTS_DB_MAX_IN_FLIGHT) {
      const fillerEvent = pinGlobal.length % 2 === 0 ? EVENTS[1].id : EVENTS[2].id;
      const p = bulkhead.acquire(fillerEvent, undefined, 'high', 'general');
      if (p instanceof Promise) break;
      pinGlobal.push(p);
    }
    const dispatchOrder: string[] = [];
    clockMs += 1;
    const wSmall = Promise.resolve(
      bulkhead.acquire(smallEventId, undefined, 'high', 'general')
    ).then((p) => {
      dispatchOrder.push('small-5');
      return p;
    });
    clockMs += 1;
    const wNightly = Promise.resolve(
      bulkhead.acquire(nightlyId, undefined, 'high', 'general')
    ).then((p) => {
      dispatchOrder.push('nightly-90');
      return p;
    });
    // Release one filler slot: nightly-90 (3/sqrt(90)=0.316) beats small-5 (1/sqrt(5)=0.447) despite arriving 1ms later!
    bulkhead.release(pinGlobal.pop()!, 'ok');
    const firstGranted = await wNightly;
    expect(dispatchOrder[0]).toBe('nightly-90');
    bulkhead.release(pinGlobal.pop()!, 'ok');
    const secondGranted = await wSmall;
    expect(dispatchOrder).toEqual(['nightly-90', 'small-5']);
    bulkhead.release(firstGranted, 'ok');
    bulkhead.release(secondGranted, 'ok');
    for (const p of pinGlobal) bulkhead.release(p, 'ok');

    // 4. 679-Horse Priority-2 burst + Priority-1 knockouts + Priority-0 seat moves across 200 tables:
    let maxConcurrentP2PerEvent = 0;
    let dbCallsExecuted = 0;
    const activeP2ByEvent = new Map<string, number>();
    // Priority 0 is judged by what ran in front of it, never by a clock: a busy
    // runner took 58 ms over a 50 ms bound on 2026-12-24 and failed a release
    // candidate with nothing wrong in it.
    const lowerPriorityStarts = (eventId: string) =>
      executionTrace.filter((step) => step.eventId === eventId && step.priority > 0).length;
    const lowerStartsAheadOfP0: number[] = [];
    const executionTrace: Array<{ priority: 0 | 1 | 2; eventId: string }> = [];

    const pendingWork: Promise<unknown>[] = [];
    const abortControllers: AbortController[] = [];

    // Enqueue 679 Priority-2 Horse operations distributed across the 3 Prime-Time tournaments
    for (let h = 0; h < 679; h++) {
      const ev = EVENTS[h % EVENTS.length]!;
      const ctl = new AbortController();
      if (h >= 120) abortControllers.push(ctl); // 559 queued horses will abort mid-queue (simulating break deadline)
      pendingWork.push(
        coordinator
          .run(
            ev.id,
            2,
            async () => {
              dbCallsExecuted++;
              const cur = (activeP2ByEvent.get(ev.id) ?? 0) + 1;
              activeP2ByEvent.set(ev.id, cur);
              if (cur > maxConcurrentP2PerEvent) maxConcurrentP2PerEvent = cur;
              executionTrace.push({ priority: 2, eventId: ev.id });
              const permit = await bulkhead.acquire(ev.id, undefined, 'normal', 'serialized_rebuy');
              await new Promise<void>((r) => setImmediate(r));
              activeP2ByEvent.set(ev.id, Math.max(0, (activeP2ByEvent.get(ev.id) ?? 1) - 1));
              bulkhead.release(permit, h % 9 === 0 ? 'congested' : 'ok');
            },
            { signal: ctl.signal }
          )
          .catch(() => 'aborted')
      );
    }

    // While 676 horses are queued in memory, inject 18 Priority-1 knockouts and 12 Priority-0 seat moves/table breaks
    // plus 60 concurrent `high` hand settlements across all 200 tables!
    for (let m = 0; m < 12; m++) {
      const ev = EVENTS[m % EVENTS.length]!;
      const startedBefore = lowerPriorityStarts(ev.id);
      pendingWork.push(
        coordinator.run(ev.id, 0, async () => {
          lowerStartsAheadOfP0.push(lowerPriorityStarts(ev.id) - startedBefore);
          executionTrace.push({ priority: 0, eventId: ev.id });
          const permit = await bulkhead.acquire(ev.id, undefined, 'high', 'serialized_rebuy');
          await new Promise<void>((r) => setImmediate(r));
          bulkhead.release(permit, 'ok');
        })
      );
    }
    for (let k = 0; k < 18; k++) {
      const ev = EVENTS[k % EVENTS.length]!;
      pendingWork.push(
        coordinator.run(ev.id, 1, async () => {
          executionTrace.push({ priority: 1, eventId: ev.id });
          const permit = await bulkhead.acquire(ev.id, undefined, 'normal', 'serialized_rebuy');
          await new Promise<void>((r) => setImmediate(r));
          bulkhead.release(permit, 'ok');
        })
      );
    }
    for (let s = 0; s < 60; s++) {
      const ev = EVENTS[s % EVENTS.length]!;
      pendingWork.push(
        runWithEventDbPriority('high', async () => {
          const permit = await bulkhead.acquire(ev.id, undefined, 'high', 'general');
          await new Promise<void>((r) => setImmediate(r));
          bulkhead.release(permit, 'ok');
        })
      );
    }

    // Abort the tail 559 queued horses while queued in memory: 0 DB calls dispatched for them!
    for (const ctl of abortControllers) ctl.abort(new Error('addon_window_closed'));

    await Promise.all(pendingWork);

    expect(maxConcurrentP2PerEvent).toBe(1);
    expect(lowerStartsAheadOfP0).toHaveLength(12);
    // The lane runs one job at a time, so only the job it had already granted
    // may go first. With the priority ignored this is 46.
    expect(Math.max(...lowerStartsAheadOfP0)).toBeLessThanOrEqual(1);
    expect(bulkhead.snapshot().parkTimeoutsTotal).toBe(0);
    // Serialized_rebuy 'congested' outcomes NEVER halved any event's hand-path limit below 16!
    for (const ev of bulkhead.snapshot().events) {
      expect(ev.limit).toBe(EVENT_DB_MAX_IN_FLIGHT);
    }
    expect(coordinator.snapshot().abortedWhileQueuedTotal).toBe(abortControllers.length);
    expect(dbCallsExecuted).toBe(120);
    // Auto-eviction once all lanes finish:
    expect(coordinator.snapshot().activeTournaments).toBe(0);
  });

  it('Items #11 & #13: recovers bulkhead bounds in 5s AIMD steps and shields high hand settlements from normal slowness and nonHighCooling', () => {
    expect(EVENT_DB_HEALTHY_RECOVERY_MS).toBe(5_000);
    expect(EVENT_DB_IDLE_RESET_MS).toBe(30_000);

    let nowMs = 10_000;
    const bulkhead = new EventDatabaseBulkhead({
      now: () => nowMs,
      random: () => 0.5,
      log: () => undefined,
    });
    const tid = '55555555-5555-4555-8555-555555555555';

    // 2 slow normal sweeps halve state.limit 16 -> 8, then 1s later 2 congested normal calls halve 8 -> 6 + nonHighCooling:
    for (let i = 0; i < 2; i++) {
      const p = bulkhead.acquire(tid, undefined, 'normal', 'general') as any;
      p.admittedAt = nowMs - 2_000; // out for the slow mark on the bulkhead's own clock
      bulkhead.release(p, 'slow');
    }
    expect(bulkhead.snapshot().events[0]?.limit).toBe(8);
    nowMs += 1_100;
    for (let i = 0; i < 2; i++) {
      const p = bulkhead.acquire(tid, undefined, 'normal', 'general') as any;
      bulkhead.release(p, 'congested');
    }
    expect(bulkhead.snapshot().events[0]?.limit).toBe(6);
    expect(bulkhead.snapshot().events[0]?.cooling).toBe(2);

    // Fill all 4 remaining non-high slots at limit=6 (4 inFlight + 2 nonHighCooling = 6 -> normal blocked!):
    const normalHeld = [];
    for (let i = 0; i < 2; i++) {
      const p = bulkhead.acquire(tid, undefined, 'normal', 'general');
      expect(p instanceof Promise).toBe(false);
      if (!(p instanceof Promise)) normalHeld.push(p);
    }
    const blockedNormal = bulkhead.acquire(tid, undefined, 'normal', 'general');
    expect(blockedNormal instanceof Promise).toBe(true);

    // Despite normal being 100% blocked + cooling, healthy `high` between-hands calls STILL acquire immediately!
    const highPermits = [];
    for (let i = 0; i < 4; i++) {
      const hp = bulkhead.acquire(tid, undefined, 'high', 'general');
      expect(hp instanceof Promise).toBe(false);
      if (!(hp instanceof Promise)) highPermits.push(hp);
    }
    for (const hp of highPermits) bulkhead.release(hp, 'ok');
    for (const np of normalHeld) bulkhead.release(np, 'ok');

    // Clear cooling timers and verify 5s AIMD step recovery (+2 per 5,000 ms):
    bulkhead.openForShutdown();
    const bulkhead2 = new EventDatabaseBulkhead({
      now: () => nowMs,
      random: () => 0.5,
      log: () => undefined,
    });
    const p1 = bulkhead2.acquire(tid, undefined, 'normal', 'general') as any;
    const p2 = bulkhead2.acquire(tid, undefined, 'normal', 'general') as any;
    p1.admittedAt = nowMs - 2_000;
    p2.admittedAt = nowMs - 2_000;
    bulkhead2.release(p1, 'slow');
    bulkhead2.release(p2, 'slow');
    expect(bulkhead2.snapshot().events[0]?.limit).toBe(8);
    nowMs += 5_000;
    expect(bulkhead2.snapshot().events[0]?.limit).toBe(10);
    nowMs += 10_000;
    expect(bulkhead2.snapshot().events[0]?.limit).toBe(14);
    nowMs += 5_000;
    // Reaching 16 with 0 in-flight auto-evicts the recovered idle entry!
    expect(bulkhead2.snapshot().events).toHaveLength(0);
  });

  it('Items #1 & #6: runWithServiceTournamentEventScope sets currentTournamentIdOrNull for bulkhead governance while preserving service data-actor headers', () => {
    const tid = '66666666-6666-4666-8666-666666666666';
    expect(currentTournamentIdOrNull()).toBeNull();
    runWithServiceTournamentEventScope(tid, () => {
      expect(currentTournamentIdOrNull()).toBe(tid);
      const headers = dataActorHeaders();
      expect(headers.get('x-smarter-data-actor')).toBe('service');
      expect(headers.get('x-smarter-data-protocol')).toBe('1');
      expect(headers.has('x-smarter-tournament-lease-generation')).toBe(false);
      const rooted = bindToProcessRoot(() => currentTournamentIdOrNull());
      expect(rooted()).toBeNull();
    });

    const seatMoveSrc = readRepo('server/src/tournament/tournamentSeatMoveRpc.ts');
    const tableBreakSrc = readRepo('server/src/tournament/tournamentTableBreakRpc.ts');
    const recurringSrc = readRepo('server/src/services/TournamentRecurringService.ts');
    expect(seatMoveSrc).toContain('tournamentLaneCoordinator.run(');
    expect(tableBreakSrc).toContain('tournamentLaneCoordinator.run(this.tournamentId, 0');
    expect(recurringSrc).toContain('tournamentLaneCoordinator.run(');
    expect(recurringSrc).toContain('runWithServiceTournamentEventScope(tournamentId');
    expect(tournamentLaneCoordinator).toBeInstanceOf(TournamentLaneCoordinator);
  });

  it('Item #5: memoizes unmutated HandController.serializeRecoveryState, single-passes UTF-8 in encodePrivateHandContinuation, and coalesces standings + club presence bursts', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 2, 30, 0) });

    // 1. HandController.serializeRecoveryState memoization + immediate mutation invalidation
    const hc = new HandController(
      {
        tableId: '77777777-7777-4777-8777-777777777777',
        handNumber: 1,
        gameVariant: 'nlh',
        smallBlind: 50,
        bigBlind: 100,
        rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
      },
      [
        {
          user_id: 'p1',
          username: 'P1',
          seat: 1,
          stack: 5000,
          bet: 0,
          totalInvested: 0,
          cards: [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
        },
        {
          user_id: 'p2',
          username: 'P2',
          seat: 2,
          stack: 5000,
          bet: 0,
          totalInvested: 0,
          cards: [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
        },
      ] as any,
      1
    );
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const s0 = hc.serializeRecoveryState();
    const callsAfterFirst = stringifySpy.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThanOrEqual(1);
    const s0Cached = hc.serializeRecoveryState();
    expect(s0Cached).toBe(s0);
    // O(1) cache hit: zero JSON.stringify calls on repeated unmutated serializeRecoveryState()!
    expect(stringifySpy.mock.calls.length).toBe(callsAfterFirst);

    hc.start();
    const s1 = hc.serializeRecoveryState();
    expect(s1).not.toBe(s0);
    const actorSeat = hc.getState().currentPlayerSeat;
    expect(hc.performAction(actorSeat, 'call')).toBe(true);
    const s2 = hc.serializeRecoveryState();
    expect(s2).not.toBe(s1);
    stringifySpy.mockRestore();

    // 2. Single-pass UTF-8 encodePrivateHandContinuation parity
    const envelope: PrivateHandContinuation = {
      version: 1,
      original: {
        tournament_id: '11111111-1111-4111-8111-111111111111',
        lease_generation: '22222222-2222-4222-8222-222222222222',
        table_id: '33333333-3333-4333-8333-333333333333',
        lifecycle: '1',
        permit_id: '44444444-4444-4444-8444-444444444444',
        hand_number: '1',
        custody_id: '55555555-5555-4555-8555-555555555555',
      },
      seats: [
        {
          user_id: 'u1',
          seat_id: 's1',
          seat_joined_at: '2026-12-23T00:00:00Z',
          stack_before: 5000,
        },
        {
          user_id: 'u2',
          seat_id: 's2',
          seat_joined_at: '2026-12-23T00:00:00Z',
          stack_before: 5000,
        },
      ],
      batch: { version: 1, sequence: 1, controller: s2, events: [], engine: { note: '♠♥♦♣' } },
    };
    const encoded = encodePrivateHandContinuation(envelope);
    expect(encoded.sha256).toBe(createHash('sha256').update(encoded.payload, 'utf8').digest('hex'));
    expect(decodePrivateHandContinuation(encoded.payload, encoded.sha256).batch.controller).toBe(
      s2
    );

    // 3. Settled tournament standings leading + 250ms trailing coalescing
    const hub = new ChannelHub();
    const sentTournament: string[] = [];
    hub.addConnection('viewer-1', {
      readyState: 1,
      send: (frame: string) => sentTournament.push(frame),
    } as any);
    hub.joinTournament('viewer-1', 'tourney-burst');

    publishSettledTournamentHand('tourney-burst', 't-1', 101, hub);
    publishSettledTournamentHand('tourney-burst', 't-2', 102, hub);
    publishSettledTournamentHand('tourney-burst', 't-3', 103, hub);
    // Leading edge emitted immediately once; t-2 and t-3 coalesced:
    expect(sentTournament).toHaveLength(1);
    expect(JSON.parse(sentTournament[0]!).event.payload).toEqual({
      tableId: 't-1',
      handNumber: 101,
    });

    vi.advanceTimersByTime(SETTLED_STANDINGS_COALESCE_MS);
    expect(sentTournament).toHaveLength(2);
    expect(JSON.parse(sentTournament[1]!).event.payload).toEqual({
      tableId: 't-3',
      handNumber: 103,
    });

    // 4. ChannelHub.updatePresence: 0 serializations when 0 open sockets, leading + 250ms trailing when watched
    for (let i = 0; i < 50; i++) {
      hub.updatePresence(`horse-${i}`, 'unwatched-club', 'at_table', `tbl-${i}`);
    }
    const sentClub: string[] = [];
    hub.addConnection('club-watcher', {
      readyState: 1,
      send: (frame: string) => sentClub.push(frame),
    } as any);
    hub.joinClub('club-watcher', 'watched-club');
    sentClub.length = 0;

    hub.updatePresence('horse-a', 'watched-club', 'at_table', 'tbl-1');
    hub.updatePresence('horse-b', 'watched-club', 'at_table', 'tbl-2');
    hub.updatePresence('horse-c', 'watched-club', 'at_table', 'tbl-3');
    expect(sentClub).toHaveLength(1);
    vi.advanceTimersByTime(ChannelHub.PRESENCE_COALESCE_MS);
    expect(sentClub).toHaveLength(2);
    expect(JSON.parse(sentClub[1]!).changed.userId).toBe('horse-c');
    hub.close();
  });

  it('Item #9: HandContinuationLane flushes seq 1 and HAND_COMPLETE/SHOWDOWN in 0ms on microtask while coalescing sub-25ms mid-hand bursts', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 2, 35, 0) });
    const persisted: HandContinuationBatch[] = [];
    const dispatched: string[] = [];
    let stateRev = 0;
    const lane = new HandContinuationLane(
      0,
      () => JSON.stringify({ rev: ++stateRev }),
      () => ({ fields: {} }),
      async (batch) => {
        persisted.push(structuredClone(batch));
      },
      async (ev) => {
        dispatched.push(ev.type);
      },
      () => true,
      (err) => {
        throw err;
      },
      undefined,
      undefined,
      undefined,
      {
        midHandCoalesceMs: 18,
        shouldCoalesceMidHand: () => true,
      }
    );

    // 1. Opening sequence = 1 (`HAND_START`) flushes on microtask WITHOUT advancing timers!
    lane.enqueue({ type: 'HAND_START' } as any);
    await Promise.resolve();
    await Promise.resolve();
    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.sequence).toBe(1);

    // 2. Back-to-back sub-25ms mid-hand events within < 25ms of seq 1 coalesce into ONE seq 2 batch!
    lane.checkpoint();
    lane.enqueue({ type: 'PLAYER_ACTION', action: 'call' } as any);
    await Promise.resolve();
    expect(persisted).toHaveLength(1); // still coalescing inside 18ms window

    await vi.advanceTimersByTimeAsync(18);
    expect(persisted).toHaveLength(2);
    expect(persisted[1]!.sequence).toBe(2);
    expect(persisted[1]!.events).toHaveLength(1);

    // 3. When HAND_COMPLETE arrives while a mid-hand coalesce timer is armed, it cancels the timer
    // and flushes on microtask in 0ms without waiting 18ms!
    lane.enqueue({ type: 'PLAYER_ACTION', action: 'fold' } as any);
    lane.enqueue({ type: 'HAND_COMPLETE' } as any);
    await Promise.resolve();
    await Promise.resolve();
    expect(persisted).toHaveLength(3);
    expect(persisted[2]!.events.map((e) => e.type)).toEqual(['PLAYER_ACTION', 'HAND_COMPLETE']);
    await lane.join();
    expect(dispatched).toContain('HAND_COMPLETE');
  });

  it('Items #10, #12, #14, #15, #18, #19, & #20: enforces background telemetry routing, Prefer: return=minimal, jittered abortable retries, wake bus, cadence rule_hold stamping, and Lightning 7-socket + 80ms express lane', async () => {
    // 1. Item #19: server handCompletionSpec & ruleHoldMs clamping (0..60,000ms)
    // (client/server byte parity is enforced by tests/unit/handCompletionLaw.test.ts)
    const serverSpecSrc = readRepo('server/src/config/handCompletionSpec.ts');
    expect(serverSpecSrc).toContain('ruleHoldMs?: number');
    expect(RULE_HOLD_MAX_MS).toBe(60000);
    expect(WATCH_GRADED_RULE_HOLD_KINDS).toEqual([
      'addon_break',
      'scheduled_break',
      'hand_for_hand',
      'final_table_redraw',
    ]);
    const baseOwed = serverOwedBetweenHandsMs({ wentToShowdown: false });
    expect(baseOwed).toBeGreaterThan(HAND_COMPLETION.POT_PUSH_MS);
    expect(serverOwedBetweenHandsMs({ wentToShowdown: false, ruleHoldMs: 42_000 })).toBe(
      baseOwed + 42_000
    );
    expect(serverOwedBetweenHandsMs({ wentToShowdown: false, ruleHoldMs: 95_000 })).toBe(
      baseOwed + 60_000
    );
    const sampleCadence: HandCadenceRecord = {
      hold_ms: 1850,
      rest_ms: 1500,
      rebuy_pause_ms: 0,
      rule_hold_kind: 'addon_break',
      rule_hold_ms: 58_400,
    };
    expect(sampleCadence.rule_hold_kind).toBe('addon_break');

    // 2. Item #12: In-process wake bus delivers 0ms wake synchronously
    const wakes: Array<[string, string]> = [];
    const unsubWake = registerInProcessTournamentWakeListener((tid, reason) =>
      wakes.push([tid, reason])
    );
    emitInProcessTournamentWake('88888888-8888-4888-8888-888888888888', 'rebuy');
    unsubWake();
    expect(wakes).toEqual([['88888888-8888-4888-8888-888888888888', 'rebuy']]);

    // 3. Item #10 & #18: Background DB lane routing in handHistory + Horse telemetry writers, bbj, HorseTableTalk, and early bust callback in Settlement
    const handHistorySrc = readRepo('server/src/services/supabase/handHistory.ts');
    expect(handHistorySrc).toContain("runInBackgroundDbLane('hand_facts'");
    expect(handHistorySrc).toContain("runInBackgroundDbLane('horse_hand_reviews'");
    expect(readRepo('server/src/services/HorseHandReceipts.ts')).toContain(
      "runInBackgroundDbLane('horse_hand_receipts'"
    );
    expect(readRepo('server/src/services/HorseHandReceiptDecisions.ts')).toContain(
      "runInBackgroundDbLane('horse_hand_receipt_pointers'"
    );
    expect(readRepo('server/src/services/HorseDecisionRecords.ts')).toContain(
      "runInBackgroundDbLane('horse_decision_records'"
    );
    expect(readRepo('server/src/services/HorseTrialReceipts.ts')).toContain(
      "runInBackgroundDbLane('horse_trial_receipts'"
    );
    const bbjSrc = readRepo('server/src/services/supabase/bbj.ts');
    const recordBbjObservedInBg: boolean[] = [];
    const origFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const urlStr = input instanceof Request ? input.url : String(input);
        const headers = new Headers(input instanceof Request ? input.headers : undefined);
        new Headers(init?.headers).forEach((v, k) => headers.set(k, v));
        if (urlStr.includes('/rest/v1/bbj_near_misses')) {
          recordBbjObservedInBg.push(isInBackgroundDbLane());
          expect(headers.get('Prefer')).toContain('return=minimal');
        }
        return new Response('[]', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      })
    );
    const { recordBBJNearMiss } = await import('../services/supabase/bbj.js');
    await recordBBJNearMiss({
      tableId: '99999999-9999-4999-8999-999999999999',
      clubId: null,
      handNumber: 7,
      variant: 'nlh',
      bigBlind: 2,
      potSize: 100,
      playersDealt: 6,
      reason: 'test_near_miss',
    });
    expect(bbjSrc).toContain("runInBackgroundDbLane('bbj_near_miss'");
    expect(recordBbjObservedInBg).toEqual([true]);

    // Item #15: client.ts abortable retry sleep wakes immediately on AbortSignal abort
    let retryCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        retryCalls++;
        return new Response(JSON.stringify({ code: 'PGRST002', message: 'schema cache' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      })
    );
    const { supabase } = await import('../services/supabase/client.js');
    const abortCtl = new AbortController();
    const pendingQuery = Promise.resolve(
      supabase.from('tables').select('id').limit(1).abortSignal(abortCtl.signal)
    );
    await vi.waitFor(() => expect(retryCalls).toBe(1));
    abortCtl.abort(new Error('caller_cancelled_during_retry'));
    const abortedReply = await pendingQuery;
    expect(retryCalls).toBe(1);
    expect(abortedReply.error).toBeTruthy();
    if (origFetch) vi.stubGlobal('fetch', origFetch);

    // Item #18 & #14 source wiring proofs:
    const settlementSrc = readRepo('server/src/engine/ServerTableEngineSettlement.ts');
    expect(settlementSrc).toContain('let notifiedHandCompleteAtCommit = false;');
    expect(settlementSrc).toContain('this.handCompleteCallback(this.tableId, earlyFinalStacks');
    expect(settlementSrc).toContain(
      'if (!notifiedHandCompleteAtCommit && this.lifecycleCanMutate()'
    );
    expect(settlementSrc).toContain('canDeferChipContinuityToBackground');
    expect(readRepo('server/src/tournament/TournamentManagerEliminations.ts')).toContain(
      'openedRebuyDecisionCache'
    );
    expect(readRepo('server/src/tournament/TournamentManager.ts')).toContain(
      'capacityExpansionObservedCleanPostClose'
    );
    expect(readRepo('server/src/services/TournamentRecurringService.ts')).toContain(
      'horseTournamentBankrollCache'
    );

    // 4. Item #20: Fast-Fold Lightning 7-socket production pool + 80ms FIFO express micro-queue + keepalive deferral
    expect(LIGHTNING_FOLD_POOL_MAX).toBe(4);
    expect(LIGHTNING_FOLD_PRODUCTION_POOL_MAX).toBe(7);
    expect(LIGHTNING_FOLD_PRODUCTION_EXPRESS_QUEUE_MAX).toBe(14);
    expect(LIGHTNING_FOLD_PRODUCTION_EXPRESS_WAIT_MS).toBe(80);
    expect(readRepo('server/src/lightning/LightningHandHost.ts')).toContain(
      '(this.pendingFolds.size > 0 || this.inFlightFastFolds > 0)'
    );

    let holdGateResolve!: () => void;
    const holdGate = new Promise<void>((r) => {
      holdGateResolve = r;
    });
    let connectCount = 0;
    let inFlightFoldQueries = 0;
    const expressSession = createLightningFoldSession({
      poolMax: 7,
      expressQueueMax: 14,
      expressWaitMs: 80,
      timeoutMs: 1_000,
      log: () => undefined,
      readUrl: async () =>
        'postgresql://engine_lightning_fold:secret@db.example.test:5432/postgres',
      openPool: () => ({
        connect: async () => {
          connectCount++;
          return {
            query: async (sql: string) => {
              if (sql.startsWith('SELECT current_user')) return { rows: [{ ok: true }] };
              if (sql === LIGHTNING_FOLD_SQL) {
                inFlightFoldQueries++;
                await holdGate;
                return { rows: [{ result: { ok: true } }] };
              }
              if (sql === 'COMMIT') return { rows: [], command: 'COMMIT' };
              return { rows: [] };
            },
            release: () => undefined,
          };
        },
        end: async () => undefined,
        on: () => undefined,
      }),
    });
    expect(await expressSession.start()).toBe(true);
    expect(connectCount).toBe(7); // prewarmed 7 sockets (< CONNECTION LIMIT 8)

    const foldArgs = {
      p_hand_id: '027ab7d1-b13c-4a9d-a7c3-4616f3d39e29',
      p_player_id: '121f80d2-5290-42e5-a32b-4d3a702e2772',
      p_request_id: 'b13cc1cf-8efc-4147-a262-cb2c640bf701',
      p_fold_type: 'fast' as const,
      p_committed: 0,
    };
    // Launch 10 concurrent folds across 7 sockets: folds 8..10 wait in the 80ms express micro-queue
    // and get handed freed sockets directly in 0ms instead of refusing and spilling onto PostgREST!
    const concurrentFolds = Array.from({ length: 10 }, (_, idx) =>
      expressSession.call({
        ...foldArgs,
        p_request_id: `b13cc1cf-8efc-4147-a262-${String(idx).padStart(12, '0')}`,
      })
    );
    for (let tick = 0; tick < 16 && inFlightFoldQueries < 7; tick++) {
      await Promise.resolve();
    }
    expect(inFlightFoldQueries).toBe(7);
    holdGateResolve();
    const foldResults = await Promise.all(concurrentFolds);
    expect(foldResults.every((r) => r !== null && r.error === null)).toBe(true);
    expect(expressSession.toPrometheus()).toContain(
      'poker_lightning_fold_session_admission_refused_total 0'
    );
    expect(expressSession.toPrometheus()).toContain(
      'poker_lightning_fold_session_committed_total 10'
    );
    await expressSession.stop();
  });
});
