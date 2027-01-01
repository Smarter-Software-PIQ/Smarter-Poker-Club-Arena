/**
 * LIGHTNING & CLASSIC CASH AUDIT HARDENING UNIT TESTS (2026-12-13).
 *
 * Covers:
 *   - Engine #1: Classic Cash & Must Move RG_EXCLUDED / RESTRICTED waiver
 *     enforcement via fresh `chipContinuity.evaluate` in `leaveTable`,
 *     `holdLockedLeave`, `releaseLeavesHeldByClock`, and `evictExpiredSitOuts`
 *     (for both humans and Horses — Law 10.5 parity).
 *   - Engine #2 + Client H2: `lightning -> must_move` reversion blind-off
 *     sit-out parity (human + Horse), `dealing_halted_reason` snapshot emission
 *     (`getTableState`, `broadcastCurrentState`, `publishIdleState`),
 *     `applyDealingHaltFromRow` resetting `queuedLeaveProbeDone` & broadcasting,
 *     startup `leave_pending` probe reset on Lightning anchor, `ServerTableEngineTurns`
 *     never auto-sitting-back blinded-off Horses & enforcing physical blind-off
 *     sit-out immediately, and `ServerTableEngineDealing` excluding `leave_pending`
 *     from dealable candidates.
 *   - Sit-out -> Lightning blind-off regression guard: `holdLockedLeave` and
 *     `restoreBlindOffFromSessions` suppress `fn_cash_seat_sitout(..., false)`
 *     via `committedSeatSitOut` so `PLAYER_SAT_BACK` never overwrites `hr_blind_off`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetOccupanciesInDoubt } from '../services/supabase/endedOccupancies.js';

const mocks = vi.hoisted(() => ({
  evaluate: vi.fn(),
  blindOff: vi.fn(),
  cashoutVoluntary: vi.fn(),
  cashoutForced: vi.fn(),
  processLeavePending: vi.fn(),
  requestSeatDeparture: vi.fn(),
  frozen: { v: false },
  rpc: vi.fn(),
}));

vi.mock('../services/supabase/cashSessions.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  evaluateCashSessions: (...a: unknown[]) => mocks.evaluate(...a),
  setCashSessionBlindOff: (...a: unknown[]) => mocks.blindOff(...a),
  atomicCashoutVoluntary: (...a: unknown[]) => mocks.cashoutVoluntary(...a),
  atomicCashoutForced: (...a: unknown[]) => mocks.cashoutForced(...a),
}));
vi.mock('../services/supabase/seats.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  atomicCashout: (...a: unknown[]) => mocks.cashoutForced(...a),
  processLeavePending: (...a: unknown[]) => mocks.processLeavePending(...a),
  requestSeatDeparture: (...a: unknown[]) => mocks.requestSeatDeparture(...a),
}));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    rpc: (...a: unknown[]) => mocks.rpc(...a),
    from: vi.fn(() => {
      const chain: any = {
        select: () => chain,
        update: () => chain,
        eq: () => chain,
        in: () => chain,
        is: () => Promise.resolve({ data: [], error: null }),
        maybeSingle: async () => ({ data: null, error: null }),
        then: (ok: (v: unknown) => unknown) => ok({ data: null, error: null }),
      };
      return chain;
    }),
  },
  maintenanceSupabase: {
    rpc: (...a: unknown[]) => mocks.rpc(...a),
  },
}));
vi.mock('../maintenance/freezeState.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isMaintenanceFrozen: () => mocks.frozen.v,
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (e: unknown) => String(e),
}));
vi.mock('../services/financialPush.js', () => ({ pushFinancialUpdate: vi.fn() }));
vi.mock('../services/playerTimeoutSignal.js', () => ({ signalPlayerTimeout: vi.fn() }));

const { ServerTableEngine } = await import('./ServerTableEngine.js');
const { deadlineScheduler } = await import('./DeadlineScheduler.js');

const TABLE = 'aaaaaaaa-0000-4000-8000-000000000011';
const CLUB = 'cccccccc-0000-4000-8000-000000000011';
const CLUSTER = '70000000-0000-4000-8000-000000000011';
const HUMAN = '11111111-0000-4000-8000-000000000011';
const HORSE = '22222222-0000-4000-8000-000000000011';
const OCC = 'eeeeeeee-0000-4000-8000-000000000011';
const FIXED_NOW = Date.UTC(2026, 11, 13, 10, 0, 0);

function makeRow(
  userId: string,
  over: {
    hands_remaining: number;
    leave_locked: boolean;
    blind_off: boolean;
    stack?: number;
  }
) {
  return {
    user_id: userId,
    baseline: 50,
    stack: over.stack ?? 120,
    stay_remaining_ms: 0,
    stay_running: false,
    stay_last_tick_at: new Date(FIXED_NOW).toISOString(),
    stay_clock_ms: 0,
    leave_locked: over.leave_locked,
    hands_required: 10,
    hands_played: 10 - over.hands_remaining,
    hands_remaining: over.hands_remaining,
    hit_run_completed: over.hands_remaining === 0,
    blind_off: over.blind_off,
  };
}

function makeCashEngine(
  userId: string,
  isHorse: boolean,
  opts: {
    clusterId?: string | null;
    dealingHaltLock?: boolean;
    dealingHaltReason?: string | null;
    clusterLightningEnabled?: boolean;
    isSittingOut?: boolean;
    leavePending?: boolean;
  } = {}
) {
  const e = new ServerTableEngine(TABLE) as any;
  e.tableInfo = {
    id: TABLE,
    club_id: CLUB,
    name: 'Cash 1',
    game_type: 'cash',
    game_variant: 'nlh',
    small_blind: 1,
    big_blind: 2,
    max_players: 6,
    tournament_id: null,
    cluster_id: opts.clusterId ?? null,
    dealing_halted_reason: opts.dealingHaltReason ?? null,
    nit_game: false,
  };
  e.running = true;
  e.dealingHaltLock = opts.dealingHaltLock ?? false;
  e.dealingHaltReason = opts.dealingHaltReason ?? null;
  e.dealingHaltedAt = opts.dealingHaltLock ? '2026-12-13T09:55:00.000Z' : null;
  e.clusterLightningEnabled = opts.clusterLightningEnabled ?? false;
  e.handController = null;
  e.postHandTasksPromise = null;
  e.isCurrentEngine = () => true;
  e.lifecycleCanMutate = () => true;
  e.hub = {
    emitEvent: vi.fn(),
    publish: vi.fn(),
    getCurrentState: vi.fn(() => null),
  };
  e.seatedPlayers = [
    {
      user_id: userId,
      username: isHorse ? 'horse_p' : 'human_p',
      seat_number: 2,
      occupancy_id: OCC,
      stack: 120,
      is_horse: isHorse,
      is_sitting_out: opts.isSittingOut ?? false,
      leave_pending: opts.leavePending ?? false,
    },
  ];
  e.disconnectEngine.registerPlayer(TABLE, userId);
  return e;
}

beforeEach(() => {
  __resetOccupanciesInDoubt();
  vi.useFakeTimers({ now: FIXED_NOW });
  vi.clearAllMocks();
  mocks.frozen.v = false;
  mocks.blindOff.mockResolvedValue(true);
  mocks.cashoutVoluntary.mockResolvedValue({ ok: true, stack: 120 });
  mocks.cashoutForced.mockResolvedValue({ ok: true, stack: 120 });
  mocks.processLeavePending.mockResolvedValue([]);
  mocks.requestSeatDeparture.mockResolvedValue(undefined);
  mocks.rpc.mockResolvedValue({ data: null, error: null });
});

afterEach(() => {
  deadlineScheduler.cancelAll(TABLE);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

for (const [label, userId, isHorse] of [
  ['human', HUMAN, false],
  ['horse', HORSE, true],
] as const) {
  describe(`${label}: Engine #1 — Classic Cash & Must Move RG_EXCLUDED / RESTRICTED waiver enforcement`, () => {
    it('leaveTable refreshes chipContinuity before refusing LEAVE_LOCKED and cashes out immediately when DB waives', async () => {
      const e = makeCashEngine(userId, isHorse, { clusterId: CLUSTER });
      e.chipContinuity.rows.set(
        userId,
        makeRow(userId, { hands_remaining: 7, leave_locked: true, blind_off: false })
      );
      mocks.evaluate.mockResolvedValueOnce([
        makeRow(userId, { hands_remaining: 0, leave_locked: false, blind_off: false }),
      ]);

      const res = await e.leaveTable(userId, { occupancyId: OCC, seatNumber: 2 });
      expect(mocks.evaluate).toHaveBeenCalledTimes(1);
      expect(res.success).toBe(true);
      expect(res.immediate).toBe(true);
      expect(mocks.cashoutVoluntary).toHaveBeenCalledTimes(1);
    });

    it('holdLockedLeave re-evaluates after setCashSessionBlindOff resolves and immediately releases when compliance waived', async () => {
      const e = makeCashEngine(userId, isHorse);
      const detached: Promise<unknown>[] = [];
      const origDetach = e.detachTableWork.bind(e);
      e.detachTableWork = (lbl: string, work: PromiseLike<unknown>) => {
        detached.push(Promise.resolve(work));
        return origDetach(lbl, work);
      };
      e.chipContinuity.rows.set(
        userId,
        makeRow(userId, { hands_remaining: 6, leave_locked: true, blind_off: false })
      );
      // Both the post-setCashSessionBlindOff evaluate AND releaseLeavesHeldByClock's evaluate report waived!
      mocks.evaluate.mockResolvedValue([
        makeRow(userId, { hands_remaining: 0, leave_locked: false, blind_off: false }),
      ]);

      e.holdLockedLeave(userId, 6);
      await Promise.all(detached);

      expect(mocks.blindOff).toHaveBeenCalledWith(TABLE, userId, true);
      expect(mocks.evaluate).toHaveBeenCalled();
      expect(mocks.cashoutVoluntary).toHaveBeenCalledTimes(1);
      expect(e.seatedPlayers).toHaveLength(0);
    });

    it('releaseLeavesHeldByClock evaluates held seats on ALL cash tables (Classic Cash / Must Move) and cashes out when waived', async () => {
      const e = makeCashEngine(userId, isHorse);
      e.leaveHeldByClock.set(userId, OCC);
      e.chipContinuity.rows.set(
        userId,
        makeRow(userId, { hands_remaining: 5, leave_locked: true, blind_off: true })
      );
      mocks.evaluate.mockResolvedValueOnce([
        makeRow(userId, { hands_remaining: 0, leave_locked: false, blind_off: true }),
      ]);

      await e.releaseLeavesHeldByClock();

      expect(mocks.evaluate).toHaveBeenCalledTimes(1);
      expect(mocks.cashoutVoluntary).toHaveBeenCalledTimes(1);
      expect(e.seatedPlayers).toHaveLength(0);
    });

    it('evictExpiredSitOuts always evaluates chipContinuity on Classic Cash before holding blind-off, evicting immediately if waived', async () => {
      const e = makeCashEngine(userId, isHorse, { isSittingOut: true });
      e.chipContinuity.rows.set(
        userId,
        makeRow(userId, { hands_remaining: 8, leave_locked: true, blind_off: false })
      );
      e.disconnectEngine.sitOut(TABLE, userId, 'voluntary');
      e.disconnectEngine.markClientSitOut(TABLE, userId);
      vi.advanceTimersByTime(20 * 60 * 1000);

      mocks.evaluate.mockResolvedValueOnce([
        makeRow(userId, { hands_remaining: 0, leave_locked: false, blind_off: false }),
      ]);

      await e.evictExpiredSitOuts({ sitOutOnly: true });

      expect(mocks.evaluate).toHaveBeenCalledTimes(1);
      expect(mocks.cashoutForced).toHaveBeenCalledTimes(1);
      expect(e.leaveHeldByClock.has(userId)).toBe(false);
    });
  });

  describe(`${label}: Engine #2 + Client H2 — lightning -> must_move reversion blind-off parity & dealing_halted_reason`, () => {
    it('reverted must_move table transitions already-held Lightning blind-off (isSittingOut=false) to sitting out via holdLockedLeave', () => {
      const e = makeCashEngine(userId, isHorse, {
        clusterId: CLUSTER,
        dealingHaltLock: false,
        dealingHaltReason: null,
        clusterLightningEnabled: false,
        isSittingOut: false,
      });
      // Seat was blinded off while Lightning anchor: held in leaveHeldByClock with isSittingOut=false!
      e.leaveHeldByClock.set(userId, OCC);
      e.chipContinuity.rows.set(
        userId,
        makeRow(userId, { hands_remaining: 5, leave_locked: true, blind_off: true })
      );
      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(false);

      e.restoreBlindOffFromSessions();

      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(true);
      expect(e.disconnectEngine.isClientSitOut(TABLE, userId)).toBe(true);
      expect(e.seatedPlayers[0].is_sitting_out).toBe(true);
    });

    it('restoreBlindOffFromSessions skips leave_pending=true and resets queuedLeaveProbeDone once on Lightning anchor', () => {
      const e = makeCashEngine(userId, isHorse, {
        clusterId: CLUSTER,
        dealingHaltLock: true,
        dealingHaltReason: 'lightning',
        clusterLightningEnabled: true,
        leavePending: true,
      });
      e.queuedLeaveProbeDone = true;
      e.chipContinuity.rows.set(
        userId,
        makeRow(userId, { hands_remaining: 5, leave_locked: true, blind_off: true })
      );

      e.restoreBlindOffFromSessions();
      expect(e.leaveHeldByClock.has(userId)).toBe(false);
      expect(e.queuedLeaveProbeDone).toBe(false);

      // Second call for the same occupancy does not churn queuedLeaveProbeDone again.
      e.queuedLeaveProbeDone = true;
      e.restoreBlindOffFromSessions();
      expect(e.queuedLeaveProbeDone).toBe(true);
    });

    it('holdLockedLeave on Lightning anchor suppresses fn_cash_seat_sitout(false) via committedSeatSitOut so hr_blind_off is never wiped', () => {
      const e = makeCashEngine(userId, isHorse, {
        clusterId: CLUSTER,
        dealingHaltLock: true,
        dealingHaltReason: 'lightning',
        clusterLightningEnabled: true,
        isSittingOut: true,
      });
      e.disconnectEngine.sitOut(TABLE, userId, 'voluntary');
      mocks.rpc.mockClear();

      e.holdLockedLeave(userId, 5);

      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(false);
      expect(e.seatedPlayers[0].is_sitting_out).toBe(false);
      const sitOutFalseCalls = mocks.rpc.mock.calls.filter(
        ([fn, args]) => fn === 'fn_cash_seat_sitout' && (args as any)?.p_sitting_out === false
      );
      expect(sitOutFalseCalls).toEqual([]);
    });
  });
}

describe('Engine #2 + Client H2 — dealing_halted_reason snapshots, halt transitions, turns guard & leave_pending deal filter', () => {
  it('applyDealingHaltFromRow resets queuedLeaveProbeDone on BOTH raised and cleared transitions and broadcasts updated snapshot', () => {
    const e = makeCashEngine(HUMAN, false, { clusterId: CLUSTER });
    e.broadcastCurrentState = vi.fn(async () => undefined);

    // Halt raised (false -> true)
    e.queuedLeaveProbeDone = true;
    e.applyDealingHaltFromRow({
      dealing_halted_at: '2026-12-13T10:00:00.000Z',
      dealing_halted_reason: 'lightning',
    });
    expect(e.dealingHaltLock).toBe(true);
    expect(e.dealingHaltReason).toBe('lightning');
    expect(e.queuedLeaveProbeDone).toBe(false);
    expect(e.broadcastCurrentState).toHaveBeenCalledTimes(1);

    // Reason changed while still halted -> broadcasts updated reason
    e.applyDealingHaltFromRow({
      dealing_halted_at: '2026-12-13T10:00:00.000Z',
      dealing_halted_reason: 'must_move',
    });
    expect(e.dealingHaltReason).toBe('must_move');
    expect(e.broadcastCurrentState).toHaveBeenCalledTimes(2);

    // Halt cleared (true -> false) -> resets queuedLeaveProbeDone AND broadcasts null reason
    e.queuedLeaveProbeDone = true;
    e.applyDealingHaltFromRow({
      dealing_halted_at: null,
      dealing_halted_reason: null,
    });
    expect(e.dealingHaltLock).toBe(false);
    expect(e.dealingHaltReason).toBeNull();
    expect(e.queuedLeaveProbeDone).toBe(false);
    expect(e.broadcastCurrentState).toHaveBeenCalledTimes(3);
  });

  it('publishIdleState and ServerTableEngine snapshot builders emit dealing_halted_reason', async () => {
    const e = makeCashEngine(HUMAN, false, {
      clusterId: CLUSTER,
      dealingHaltLock: true,
      dealingHaltReason: 'lightning',
      clusterLightningEnabled: true,
    });

    await e.publishIdleState();
    expect(e.hub.publish).toHaveBeenCalledWith(
      TABLE,
      expect.objectContaining({ dealing_halted_reason: 'lightning' })
    );

    e.hub.publish.mockClear();
    e.dealingHaltLock = false;
    e.dealingHaltReason = null;
    await e.publishIdleState();
    expect(e.hub.publish).toHaveBeenCalledWith(
      TABLE,
      expect.objectContaining({ dealing_halted_reason: null })
    );

    const engineSrc = readFileSync(
      join(process.cwd(), 'src', 'engine', 'ServerTableEngine.ts'),
      'utf8'
    );
    expect(engineSrc.match(/dealing_halted_reason:\s*this\.dealingHaltLock\s*\?/g)?.length).toBe(3);
  });

  it('ServerTableEngineTurns never auto-sits-back a blinded-off Horse and flips physical blinded-off seats to sitting out immediately', () => {
    const turnsSrc = readFileSync(
      join(process.cwd(), 'src', 'engine', 'ServerTableEngineTurns.ts'),
      'utf8'
    );
    expect(turnsSrc).toContain('!this.isBlindedOff(player.user_id)');
    expect(turnsSrc).toContain(
      '!this.isTournamentTable() &&\n      !this.isLightningAnchorNow() &&\n      this.isBlindedOff(player.user_id)'
    );
  });

  it('ServerTableEngineDealing excludes ordinary leave_pending=true seats while still dealing Classic blinded-off leave_pending seats', () => {
    const dealingSrc = readFileSync(
      join(process.cwd(), 'src', 'engine', 'ServerTableEngineDealing.ts'),
      'utf8'
    );
    const idx = dealingSrc.indexOf('const candidates = this.seatedPlayers.filter(');
    expect(idx).toBeGreaterThan(-1);
    const block = dealingSrc.slice(idx, dealingSrc.indexOf(');', idx) + 2);
    expect(block).toContain('p.leave_pending !== true');
    expect(block).toMatch(
      /p\.leave_pending !== true \|\|\s*\(!this\.isTournamentTable\(\) && this\.dealsInWhileSittingOut\(p\.user_id\)\)/
    );
  });

  it('Classic Cash / Must Move refused-at-settlement leave_pending + hr_blind_off seat stays dealable with a playing seat and never deadlocks (Backup soak regression)', () => {
    const activeId = '33333333-0000-4000-8000-000000000033';
    const activeOcc = 'ffffffff-0000-4000-8000-000000000033';
    const ordinaryLeavingId = '44444444-0000-4000-8000-000000000044';
    const ordinaryLeavingOcc = 'ffffffff-0000-4000-8000-000000000044';

    for (const [userId, isHorse] of [
      [HUMAN, false],
      [HORSE, true],
    ] as const) {
      const e = makeCashEngine(userId, isHorse, {
        clusterId: CLUSTER,
        leavePending: true,
        isSittingOut: false,
      });
      e.seatedPlayers.push(
        {
          user_id: activeId,
          username: 'active_player',
          seat_number: 3,
          occupancy_id: activeOcc,
          stack: 100,
          is_horse: true,
          is_sitting_out: false,
          leave_pending: false,
        },
        {
          user_id: ordinaryLeavingId,
          username: 'ordinary_leaver',
          seat_number: 4,
          occupancy_id: ordinaryLeavingOcc,
          stack: 100,
          is_horse: false,
          is_sitting_out: false,
          leave_pending: true,
        }
      );
      e.disconnectEngine.registerPlayer(TABLE, activeId);
      e.disconnectEngine.registerPlayer(TABLE, ordinaryLeavingId);
      e.chipContinuity.rows.set(
        userId,
        makeRow(userId, { hands_remaining: 8, leave_locked: true, blind_off: false })
      );

      // Settlement refuses the mid-hand leave because hands are owed: leave_pending stays true,
      // seat transitions into client-sat-out blind-off.
      e.onLeaveRefusedAtSettlement(userId, 0, OCC);
      expect(e.leaveHeldByClock.get(userId)).toBe(OCC);
      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(true);
      expect(e.disconnectEngine.isClientSitOut(TABLE, userId)).toBe(true);
      expect(e.seatedPlayers[0].is_sitting_out).toBe(true);

      // Active seat + blinded-off leave_pending seat are dealable (2); ordinary leave_pending seat is excluded!
      expect(e.isBlindedOff(userId)).toBe(true);
      expect(e.dealsInWhileSittingOut(userId)).toBe(true);
      expect(e.dealsInWhileSittingOut(ordinaryLeavingId)).toBe(false);
      expect(e.dealableCount()).toBe(2);

      // If the active player leaves, an ordinary leave_pending seat does NOT count as a playing seat.
      e.seatedPlayers = e.seatedPlayers.filter((p: any) => p.user_id !== activeId);
      expect(e.hasPlayingSeat()).toBe(false);
      expect(e.dealsInWhileSittingOut(userId)).toBe(false);
      expect(e.dealableCount()).toBe(0);
    }
  });

  it('restoreBlindOffFromSessions on Classic Cash resets queuedLeaveProbeDone once for leave_pending + hr_blind_off without fighting forced kicks', () => {
    const e = makeCashEngine(HORSE, true, {
      clusterId: CLUSTER,
      leavePending: true,
      isSittingOut: true,
    });
    e.queuedLeaveProbeDone = true;
    e.chipContinuity.rows.set(
      HORSE,
      makeRow(HORSE, { hands_remaining: 6, leave_locked: true, blind_off: true })
    );

    e.restoreBlindOffFromSessions();
    expect(e.leaveHeldByClock.has(HORSE)).toBe(false);
    expect(e.queuedLeaveProbeDone).toBe(false);

    // Second pass for the same occupancy does not re-reset queuedLeaveProbeDone.
    e.queuedLeaveProbeDone = true;
    e.restoreBlindOffFromSessions();
    expect(e.queuedLeaveProbeDone).toBe(true);
  });

  it('sweepQueuedLeaves keeps queuedLeaveProbeDone=false when processLeavePending throws or reports a transient seat failure', async () => {
    const e = makeCashEngine(HUMAN, false, {
      clusterId: CLUSTER,
      dealingHaltLock: true,
      dealingHaltReason: 'lightning',
      clusterLightningEnabled: true,
      leavePending: true,
    });
    e.queuedLeaveProbeDone = false;

    // 1. Thrown read error: queuedLeaveProbeDone must stay false so the next pass retries.
    mocks.processLeavePending.mockRejectedValueOnce(new Error('gateway 502'));
    await expect(e.sweepQueuedLeaves()).rejects.toThrow('gateway 502');
    expect(e.queuedLeaveProbeDone).toBe(false);
    expect(e.shouldSweepQueuedLeaves()).toBe(true);

    // 2. Per-seat transient cashout failure callback: queuedLeaveProbeDone must stay false.
    mocks.processLeavePending.mockImplementationOnce(
      async (
        _tableId: string,
        _clubId: string,
        _onLocked?: unknown,
        _onDeparted?: unknown,
        _diag?: unknown,
        _onLightningDeferred?: unknown,
        _holdSeat?: unknown,
        onSeatFailed?: (uid: string, occ: string) => void
      ) => {
        onSeatFailed?.(HUMAN, OCC);
        return [];
      }
    );
    await e.sweepQueuedLeaves();
    expect(e.queuedLeaveProbeDone).toBe(false);
    expect(e.shouldSweepQueuedLeaves()).toBe(true);

    // 3. Clean sweep (no failure): queuedLeaveProbeDone latches true.
    mocks.processLeavePending.mockResolvedValueOnce([]);
    await e.sweepQueuedLeaves();
    expect(e.queuedLeaveProbeDone).toBe(true);
    expect(e.shouldSweepQueuedLeaves()).toBe(false);
  });

  it('mid-hand forced admin kick on a blinded-off Classic Cash seat clears leaveHeldByClock and excludes it from next deal even if settlement cashout fails transiently', async () => {
    const activeId = '33333333-0000-4000-8000-000000000033';
    const activeOcc = 'ffffffff-0000-4000-8000-000000000033';
    const e = makeCashEngine(HUMAN, false, { clusterId: CLUSTER });
    e.seatedPlayers.push({
      user_id: activeId,
      username: 'active_player',
      seat_number: 3,
      occupancy_id: activeOcc,
      stack: 100,
      is_horse: true,
      is_sitting_out: false,
      leave_pending: false,
    });
    e.disconnectEngine.registerPlayer(TABLE, activeId);
    e.chipContinuity.rows.set(
      HUMAN,
      makeRow(HUMAN, { hands_remaining: 7, leave_locked: true, blind_off: true })
    );
    e.leaveHeldByClock.set(HUMAN, OCC);
    e.disconnectEngine.markClientSitOut(TABLE, HUMAN);
    e.disconnectEngine.sitOut(TABLE, HUMAN, 'voluntary');
    e.seatedPlayers[0].is_sitting_out = true;
    // Before admin kick: blinded-off seat is dealable with active player.
    expect(e.dealsInWhileSittingOut(HUMAN)).toBe(true);
    expect(e.dealableCount()).toBe(2);

    // Mid-hand forced admin kick while HUMAN is in live hand.
    e.handController = {
      getState: () => ({
        players: [
          { user_id: HUMAN, seat: 2, is_folded: false, is_all_in: false },
          { user_id: activeId, seat: 3, is_folded: false, is_all_in: false },
        ],
      }),
      performAction: vi.fn(() => true),
    };
    const res = await e.leaveTable(HUMAN, {
      forced: true,
      occupancyId: OCC,
      seatNumber: 2,
    });
    expect(res).toMatchObject({ success: true, immediate: false });
    expect(mocks.requestSeatDeparture).toHaveBeenCalledWith(HUMAN, TABLE, 2, OCC, 'forced');
    expect(e.leaveHeldByClock.has(HUMAN)).toBe(false);
    expect(e.seatedPlayers[0].leave_pending).toBe(true);
    // Even if processLeavePending fails transiently and the seat remains in seatedPlayers,
    // the admin-kicked seat is NOT blinded off and MUST NOT be dealt into Hand N+1.
    e.handController = null;
    expect(e.isBlindedOff(HUMAN)).toBe(false);
    expect(e.dealsInWhileSittingOut(HUMAN)).toBe(false);
    expect(e.dealableCount()).toBe(1);
  });

  it('releaseLeavesHeldByClock agrees with hasPlayingSeat when the only other seat is an ordinary un-sat-out leave_pending seat (no deal-vs-release deadlock)', async () => {
    const leavingOtherId = '44444444-0000-4000-8000-000000000044';
    const leavingOtherOcc = 'ffffffff-0000-4000-8000-000000000044';
    const e = makeCashEngine(HUMAN, false, {
      clusterId: null,
      leavePending: true,
      isSittingOut: true,
    });
    e.seatedPlayers.push({
      user_id: leavingOtherId,
      username: 'other_leaver',
      seat_number: 4,
      occupancy_id: leavingOtherOcc,
      stack: 100,
      is_horse: false,
      is_sitting_out: false,
      leave_pending: true,
    });
    e.disconnectEngine.registerPlayer(TABLE, leavingOtherId);
    e.chipContinuity.rows.set(
      HUMAN,
      makeRow(HUMAN, { hands_remaining: 7, leave_locked: true, blind_off: true })
    );
    e.onLeaveRefusedAtSettlement(HUMAN, 0, OCC);
    mocks.evaluate.mockResolvedValueOnce([
      makeRow(HUMAN, { hands_remaining: 7, leave_locked: true, blind_off: true }),
    ]);

    expect(e.hasPlayingSeat()).toBe(false);
    expect(e.dealsInWhileSittingOut(HUMAN)).toBe(false);
    await e.releaseLeavesHeldByClock();
    // Because nobodyElse agrees with hasPlayingSeat, the held leave releases cleanly instead of deadlocking.
    expect(mocks.cashoutForced).toHaveBeenCalledWith(
      HUMAN,
      TABLE,
      2,
      expect.objectContaining({ occupancyId: OCC })
    );
    expect(e.leaveHeldByClock.has(HUMAN)).toBe(false);
  });
});
