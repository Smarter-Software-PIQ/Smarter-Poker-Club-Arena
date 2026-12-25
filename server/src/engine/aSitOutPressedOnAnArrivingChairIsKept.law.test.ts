/**
 * LAW (2026-12-10, hardened 2026-12-12): A SIT OUT OR I'M BACK PRESSED ON AN
 * ARRIVING CHAIR IS KEPT — AND NEVER REVERSES A NEWER PRESS OR STALLS DEALING.
 *
 * Production 2026-11-30 to 12-10: 211 "Original Seat Required" refusals for
 * 31 players, 112 of them in tournaments a median 15 seconds after a balance
 * move. The engine reads its roster between hands, so a chair that arrived
 * mid-hand was missing from `seatedPlayers` and every Sit Out or I'm Back on
 * it was refused. The press is now bound to the committed occupancy and
 * applied when the roster adopts that exact chair.
 *
 * Hardening pins (Wave Q):
 *  - Adopting a chair and pressing "I'm Back" before OR during
 *    `applyArrivalSitOutIntents()` clears any stale arrival intent and advances
 *    the per-occupancy generation so a stale or transiently failing arrival
 *    intent can never reverse the newer press or re-queue.
 *  - `applyArrivalSitOutIntents()` bounds each pass with `withStepBudget`
 *    (4s), stamps `setLoopPhase('apply_arrival_sitout_intents')` +
 *    `markProgress()`, and caps retries with exponential backoff so one stalled
 *    persist can never freeze dealing or trip the 45s stall watchdog.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const readCommittedSeatOccupancyMock = vi.fn();

vi.mock('../services/supabase.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/supabase.js')>();
  return {
    ...actual,
    readCommittedSeatOccupancy: (...args: unknown[]) => readCommittedSeatOccupancyMock(...args),
  };
});

import { ArrivalSitOutIntents, unadoptedSeatAnswer } from './ArrivalSitOutIntents.js';
import { DisconnectEngine } from './DisconnectEngine.js';
import { PreciseActionTimer } from './PreciseActionTimer.js';
import { ServerTableEngineSeating } from './ServerTableEngineSeating.js';

const FIXED_NOW = Date.UTC(2026, 11, 12, 12, 0, 0);

function makeSeatingHarness(
  opts: {
    tournament?: boolean;
    persist?: (
      tableId: string,
      userId: string,
      occupancyId: string,
      sittingOut: boolean,
      stillCurrent: () => boolean
    ) => Promise<{
      blind_off: boolean;
      hands_remaining: number | null;
      cluster_id: string | null;
    } | null>;
  } = {}
) {
  const disconnectEngine = new DisconnectEngine(new PreciseActionTimer());
  const persistMock = vi.fn(
    opts.persist ??
      (async () => ({
        blind_off: false,
        hands_remaining: null,
        cluster_id: null,
      }))
  );
  const engine = Object.create(ServerTableEngineSeating.prototype) as any;
  engine.tableId = 't-arrival';
  engine.arrivalSitOutIntents = new ArrivalSitOutIntents();
  engine.seatedPlayers = [];
  engine.explicitSitOutRequests = new Map();
  engine.seatSitOutVersions = new WeakMap();
  engine.committedSeatSitOut = new Set();
  engine.pendingSitOut = new Set();
  engine.returnedFromSitOutAtMs = new Map();
  engine.returningFromSitout = new Set();
  engine.dealtInUserIds = new Set();
  engine.handController = null;
  engine.dealingHaltLock = false;
  engine.tableInfo = null;
  Object.defineProperty(engine, 'weeklyHandPause', {
    value: { held: () => false },
    configurable: true,
  });
  engine.disconnectEngine = disconnectEngine;
  engine.seatSitOutPersistence = { persist: persistMock };
  engine.isTournamentTable = () => opts.tournament ?? true;
  engine.withdrawBlindOff = vi.fn();
  engine.owesMissedBlindsOnReturn = () => false;
  engine.broadcastCurrentState = vi.fn();
  engine.chipContinuity = { evaluate: vi.fn(async () => undefined) };
  engine.isContinuityActive = () => true;
  engine.lastProgressAtMs = FIXED_NOW;
  engine.watchdogTrips = 0;
  engine.pendingRecoveryEventClass = null;
  engine.loopPhase = 'idle';
  engine.loopPhaseSinceMs = FIXED_NOW;
  engine.applyingArrivalIntentKey = null;
  return { engine, disconnectEngine, persistMock };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  readCommittedSeatOccupancyMock.mockReset();
});

describe('LAW: an arriving chair keeps its sit-out press (ArrivalSitOutIntents)', () => {
  it('answers by the committed seat, the one-hand rule and the table kind', () => {
    expect(unadoptedSeatAnswer(null, true, true)).toBe('not_seated');
    expect(unadoptedSeatAnswer(null, false, false)).toBe('not_seated');
    expect(unadoptedSeatAnswer('occ-1', true, true)).toBe('queue');
    expect(unadoptedSeatAnswer('occ-1', false, true)).toBe('queue');
    expect(unadoptedSeatAnswer('occ-1', false, false)).toBe('queue');
    expect(unadoptedSeatAnswer('occ-1', true, false)).toBe('hand_required');
  });

  it('applies a kept press once, only to the same occupancy, preserving requestedByClient', () => {
    const intents = new ArrivalSitOutIntents();
    intents.record('u1', 'occ-1', true, 1_000, true);
    intents.record('u2', 'occ-2', false, 1_100, false);
    expect(intents.take([], 2_000)).toEqual([]);
    expect(intents.size).toBe(2);
    expect(
      intents.take(
        [
          { user_id: 'u1', occupancy_id: 'occ-1' },
          { user_id: 'u2', occupancy_id: 'occ-2' },
        ],
        3_000
      )
    ).toEqual([
      {
        userId: 'u1',
        occupancyId: 'occ-1',
        sittingOut: true,
        requestedByClient: true,
        at: 1_000,
        generation: 0,
      },
      {
        userId: 'u2',
        occupancyId: 'occ-2',
        sittingOut: false,
        requestedByClient: false,
        at: 1_100,
        generation: 0,
      },
    ]);
    expect(intents.take([{ user_id: 'u1', occupancy_id: 'occ-1' }], 4_000)).toEqual([]);
  });

  it('never applies a press to another stay of the same player', () => {
    const intents = new ArrivalSitOutIntents();
    intents.record('u1', 'occ-1', false, 1_000);
    expect(intents.take([{ user_id: 'u1', occupancy_id: 'occ-2' }], 2_000)).toEqual([]);
    expect(intents.size).toBe(0);
  });

  it('the newest press wins and an old press expires', () => {
    const intents = new ArrivalSitOutIntents();
    intents.record('u1', 'occ-1', true, 1_000, true);
    intents.record('u1', 'occ-1', false, 1_500, false);
    expect(intents.take([{ user_id: 'u1', occupancy_id: 'occ-1' }], 2_000)).toEqual([
      {
        userId: 'u1',
        occupancyId: 'occ-1',
        sittingOut: false,
        requestedByClient: false,
        at: 1_500,
        generation: 0,
      },
    ]);
    intents.record('u2', 'occ-9', true, 0);
    expect(
      intents.take([{ user_id: 'u2', occupancy_id: 'occ-9' }], ArrivalSitOutIntents.TTL_MS + 1)
    ).toEqual([]);
    expect(intents.size).toBe(0);
  });

  it('clear() removes queued intent and advances occupancy generation so stale requeue returns false', () => {
    const intents = new ArrivalSitOutIntents();
    intents.record('u1', 'occ-1', true, 1_000, true);
    expect(intents.clear('u1', 'occ-1')).toBe(true);
    expect(intents.size).toBe(0);
    expect(intents.generationOf('u1', 'occ-1')).toBe(1);

    // An older taken intent from generation 0 can never be re-queued after clear().
    const stale = {
      userId: 'u1',
      occupancyId: 'occ-1',
      sittingOut: true,
      requestedByClient: true,
      at: 1_000,
      generation: 0,
    };
    expect(intents.requeue(stale, 2_000)).toBe(false);
    expect(intents.size).toBe(0);
  });

  it('caps requeue attempts with exponential backoff and skips intents during backoff', () => {
    const intents = new ArrivalSitOutIntents();
    let now = 10_000;
    intents.record('u1', 'occ-1', true, now, true);
    const roster = [{ user_id: 'u1', occupancy_id: 'occ-1' }];

    let current = intents.take(roster, now)[0]!;
    for (let attempt = 1; attempt <= ArrivalSitOutIntents.MAX_REQUEUE_ATTEMPTS; attempt++) {
      const expectedBackoff = ArrivalSitOutIntents.REQUEUE_BACKOFF_BASE_MS * 2 ** (attempt - 1);
      expect(intents.requeue(current, now)).toBe(true);
      expect(intents.size).toBe(1);
      // Before backoff elapses, take() does not return it and leaves it queued.
      expect(intents.take(roster, now + expectedBackoff - 1)).toEqual([]);
      expect(intents.size).toBe(1);
      // Once backoff elapses, take() returns it for the next retry.
      now += expectedBackoff;
      const taken = intents.take(roster, now);
      expect(taken).toHaveLength(1);
      expect(taken[0]!.attempts).toBe(attempt);
      current = taken[0]!;
    }

    // Past MAX_REQUEUE_ATTEMPTS, requeue refuses and drops the failing intent.
    expect(intents.requeue(current, now)).toBe(false);
    expect(intents.size).toBe(0);
  });

  it('re-queues an unexpired intent unless superseded or expired', () => {
    const intents = new ArrivalSitOutIntents();
    const due = {
      userId: 'u1',
      occupancyId: 'occ-1',
      sittingOut: true,
      requestedByClient: true,
      at: 1_000,
    };
    expect(intents.requeue(due, 2_000)).toBe(true);
    expect(intents.size).toBe(1);
    // Does not overwrite a newer press for the same user.
    intents.record('u1', 'occ-1', false, 2_500, true);
    expect(intents.requeue(due, 3_000)).toBe(false);
    expect(intents.take([{ user_id: 'u1', occupancy_id: 'occ-1' }], 3_500)[0]?.sittingOut).toBe(
      false
    );
    // Expired intents are never re-queued.
    expect(intents.requeue(due, 1_000 + ArrivalSitOutIntents.TTL_MS + 1)).toBe(false);
    expect(intents.size).toBe(0);
  });
});

describe('LAW: ServerTableEngineSeating arrival sit-out ordering, race safety & step budget', () => {
  it('unadopted sitOutAndWait queues committed tournament seat, refuses missing seat or cash first-hand sit-out, and never answers "Original Seat Required"', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    const { engine, disconnectEngine } = makeSeatingHarness({ tournament: true });

    // 1. Missing from DB -> NOT_SEATED (never "Original Seat Required").
    readCommittedSeatOccupancyMock.mockResolvedValueOnce(null);
    const notSeated = await engine.sitOutAndWait('u-gone', true, { requestedByClient: true });
    expect(notSeated).toMatchObject({ success: false, code: 'NOT_SEATED' });
    expect(String(notSeated.error ?? '')).not.toContain('Original Seat Required');

    // 2. Committed tournament seat -> queued and applied once adopted.
    readCommittedSeatOccupancyMock.mockResolvedValueOnce('occ-arriving');
    const queued = await engine.sitOutAndWait('u-arriving', true, { requestedByClient: true });
    expect(queued).toMatchObject({ success: true, queued: true });
    expect(engine.arrivalSitOutIntents.size).toBe(1);

    engine.seatedPlayers = [
      { user_id: 'u-arriving', occupancy_id: 'occ-arriving', seat_number: 2 },
    ];
    await engine.applyArrivalSitOutIntents();
    expect(disconnectEngine.isSittingOut('t-arrival', 'u-arriving')).toBe(true);
    expect(disconnectEngine.isClientSitOut('t-arrival', 'u-arriving')).toBe(true);
    expect(engine.arrivalSitOutIntents.size).toBe(0);

    // 3. Cash table arriving Sit Out -> SITOUT_HAND_REQUIRED.
    const cashHarness = makeSeatingHarness({ tournament: false });
    readCommittedSeatOccupancyMock.mockResolvedValueOnce('occ-cash-1');
    const cashRefused = await cashHarness.engine.sitOutAndWait('u-cash', true, {
      requestedByClient: true,
    });
    expect(cashRefused).toMatchObject({ success: false, code: 'SITOUT_HAND_REQUIRED' });
  });

  it('calling sitOutAndWait(u, false) AFTER adoption but BEFORE applyArrivalSitOutIntents() clears stale arrival intent and stays sittingOut=false', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    const { engine, disconnectEngine, persistMock } = makeSeatingHarness({ tournament: true });

    // Player pressed Sit Out while arriving.
    engine.arrivalSitOutIntents.record('u1', 'occ-1', true, FIXED_NOW, true);
    expect(engine.arrivalSitOutIntents.size).toBe(1);

    // Roster adopts the seat (simulating adoptSeatRoster before adoptMovedPresence settles).
    engine.seatedPlayers = [{ user_id: 'u1', occupancy_id: 'occ-1', seat_number: 1 }];
    disconnectEngine.registerPlayer('t-arrival', 'u1');
    disconnectEngine.sitOut('t-arrival', 'u1', 'voluntary');

    // Player presses "I'm Back" while adoptMovedPresence is awaiting DB.
    const backResult = await engine.sitOutAndWait('u1', false, { requestedByClient: true });
    expect(backResult.success).toBe(true);
    expect(engine.arrivalSitOutIntents.size).toBe(0);
    expect(disconnectEngine.isSittingOut('t-arrival', 'u1')).toBe(false);

    // Now the loop reaches applyArrivalSitOutIntents(): stale intent must NOT reverse "I'm Back".
    await engine.applyArrivalSitOutIntents();
    expect(disconnectEngine.isSittingOut('t-arrival', 'u1')).toBe(false);
    expect(persistMock).toHaveBeenCalledTimes(1);
    expect(persistMock.mock.calls[0]?.[3]).toBe(false);

    // Even a late requeue of the stale generation-0 intent must return false.
    expect(
      engine.arrivalSitOutIntents.requeue(
        {
          userId: 'u1',
          occupancyId: 'occ-1',
          sittingOut: true,
          requestedByClient: true,
          at: FIXED_NOW,
          generation: 0,
        },
        FIXED_NOW + 500
      )
    ).toBe(false);
  });

  it('calling sitOutAndWait(u, false) DURING a transiently failing applyArrivalSitOutIntents() keeps sittingOut=false and prevents requeue', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    let rejectFirstPersist!: (err: Error) => void;
    let callNum = 0;

    const { engine, disconnectEngine, persistMock } = makeSeatingHarness({
      tournament: true,
      persist: async () => {
        callNum++;
        if (callNum === 1) {
          return new Promise((_resolve, reject) => {
            rejectFirstPersist = reject;
          });
        }
        return { blind_off: false, hands_remaining: null, cluster_id: null };
      },
    });
    const requeueSpy = vi.spyOn(engine.arrivalSitOutIntents, 'requeue');

    // 1. Arrival Sit Out queued while arriving; then roster adopts chair.
    engine.arrivalSitOutIntents.record('u1', 'occ-1', true, FIXED_NOW, true);
    engine.seatedPlayers = [{ user_id: 'u1', occupancy_id: 'occ-1', seat_number: 1 }];
    disconnectEngine.registerPlayer('t-arrival', 'u1');

    // 2. applyArrivalSitOutIntents() starts and enters sitOutAndWait('u1', true).
    const applyPromise = engine.applyArrivalSitOutIntents();
    await Promise.resolve();
    await Promise.resolve();
    expect(persistMock).toHaveBeenCalledTimes(1);
    expect(persistMock.mock.calls[0]?.[3]).toBe(true);

    // 3. While the arrival persist is in flight, player presses "I'm Back" (false).
    const backPromise = engine.sitOutAndWait('u1', false, { requestedByClient: true });

    // 4. The in-flight arrival persist transiently fails.
    rejectFirstPersist(new Error('Persist sit-out failed: ECONNRESET'));

    const [, backResult] = await Promise.all([applyPromise, backPromise]);
    expect(backResult.success).toBe(true);
    expect(disconnectEngine.isSittingOut('t-arrival', 'u1')).toBe(false);
    // requeue() was invoked for the failed arrival intent and MUST return false!
    expect(requeueSpy).toHaveBeenCalledTimes(1);
    expect(requeueSpy.mock.results[0]?.value).toBe(false);
    expect(engine.arrivalSitOutIntents.size).toBe(0);

    // 5. A subsequent loop pass does not touch u1.
    await engine.applyArrivalSitOutIntents();
    expect(disconnectEngine.isSittingOut('t-arrival', 'u1')).toBe(false);
    expect(persistMock).toHaveBeenCalledTimes(2);
  });

  it('bounds applyArrivalSitOutIntents() within budget when seatSitOutPersistence.persist stalls, stamping loop phase and progress', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { engine, persistMock } = makeSeatingHarness({
      tournament: true,
      persist: () => new Promise(() => {}), // hangs indefinitely
    });
    const setLoopPhaseSpy = vi.spyOn(engine, 'setLoopPhase');
    const markProgressSpy = vi.spyOn(engine, 'markProgress');

    engine.arrivalSitOutIntents.record('u-stall', 'occ-stall', true, FIXED_NOW, true);
    engine.seatedPlayers = [{ user_id: 'u-stall', occupancy_id: 'occ-stall', seat_number: 3 }];

    let completed = false;
    const pass = engine.applyArrivalSitOutIntents().then(() => {
      completed = true;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(persistMock).toHaveBeenCalledTimes(1);
    expect(setLoopPhaseSpy).toHaveBeenCalledWith('apply_arrival_sitout_intents');
    expect(markProgressSpy).toHaveBeenCalled();
    expect(completed).toBe(false);

    // Advance just past the 4s per-pass budget (far below the 45s stall watchdog).
    await vi.advanceTimersByTimeAsync(4_000);
    await pass;

    expect(completed).toBe(true);
    expect(markProgressSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('awaits all due sitOutAndWait calls, preserves requestedByClient, and re-queues only transient persist failures with backoff', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    const { engine } = makeSeatingHarness({ tournament: true });
    engine.seatedPlayers = [
      { user_id: 'u-client', occupancy_id: 'occ-c' },
      { user_id: 'u-internal', occupancy_id: 'occ-i' },
      { user_id: 'u-transient', occupancy_id: 'occ-t' },
      { user_id: 'u-refused', occupancy_id: 'occ-r' },
    ];
    engine.arrivalSitOutIntents.record('u-client', 'occ-c', true, FIXED_NOW, true);
    engine.arrivalSitOutIntents.record('u-internal', 'occ-i', false, FIXED_NOW, false);
    engine.arrivalSitOutIntents.record('u-transient', 'occ-t', true, FIXED_NOW, true);
    engine.arrivalSitOutIntents.record('u-refused', 'occ-r', true, FIXED_NOW, true);

    let resolveClient!: (v: { success: boolean }) => void;
    const calls: Array<{ userId: string; sittingOut: boolean; proof: unknown }> = [];
    engine.sitOutAndWait = vi.fn((userId: string, sittingOut: boolean, proof: unknown) => {
      calls.push({ userId, sittingOut, proof });
      if (userId === 'u-client') {
        return new Promise((resolve) => {
          resolveClient = resolve;
        });
      }
      if (userId === 'u-transient') {
        return Promise.reject(new Error('Persist sit-out failed: connection reset'));
      }
      if (userId === 'u-refused') {
        return Promise.reject(Object.assign(new Error('refused'), { code: 'P2S01' }));
      }
      return Promise.resolve({ success: true });
    });

    let settled = false;
    const pending = engine.applyArrivalSitOutIntents().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveClient({ success: true });
    await pending;
    expect(settled).toBe(true);

    expect(calls).toEqual([
      { userId: 'u-client', sittingOut: true, proof: { requestedByClient: true } },
      { userId: 'u-internal', sittingOut: false, proof: undefined },
      { userId: 'u-transient', sittingOut: true, proof: { requestedByClient: true } },
      { userId: 'u-refused', sittingOut: true, proof: { requestedByClient: true } },
    ]);
    // Only the transient persist failure with matching unexpired occupancy was re-queued,
    // and waits for its exponential backoff before the next retry pass.
    expect(engine.arrivalSitOutIntents.size).toBe(1);
    expect(engine.arrivalSitOutIntents.take(engine.seatedPlayers, FIXED_NOW)).toEqual([]);
    expect(
      engine.arrivalSitOutIntents.take(
        engine.seatedPlayers,
        FIXED_NOW + ArrivalSitOutIntents.REQUEUE_BACKOFF_BASE_MS
      )
    ).toEqual([
      {
        userId: 'u-transient',
        occupancyId: 'occ-t',
        sittingOut: true,
        requestedByClient: true,
        at: FIXED_NOW,
        generation: 0,
        attempts: 1,
        retryAfter: FIXED_NOW + ArrivalSitOutIntents.REQUEUE_BACKOFF_BASE_MS,
      },
    ]);
  });
});
