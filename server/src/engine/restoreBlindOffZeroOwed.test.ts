/**
 * RESTORE BLIND-OFF WITH ZERO OWED HANDS ON NON-LIGHTNING TABLES (2026-12-13).
 *
 * When a cash table is NOT currently a Lightning anchor — e.g. right after
 * `lightning -> must_move` reversion, `frozen -> must_move` unfreeze, or a
 * classic-cash engine restart after the final owed hand — a seated player whose
 * durable session still carries `blind_off = true` with 0 hands owed must have
 * their departure hold (`leaveHeldByClock`) restored so
 * `releaseLeavesHeldByClock()` completes the cash-out cleanly instead of
 * abandoning them at the table.
 *
 * Stale-occupancy pruning (`occ-1 -> occ-2`) stays intact so a re-bought seat
 * never inherits a prior occupancy's departure hold.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cashoutVoluntary: vi.fn(),
  blindOff: vi.fn(),
  frozen: { v: false },
}));

vi.mock('../services/supabase/cashSessions.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  atomicCashoutVoluntary: (...a: unknown[]) => mocks.cashoutVoluntary(...a),
  setCashSessionBlindOff: (...a: unknown[]) => mocks.blindOff(...a),
}));
vi.mock('../maintenance/freezeState.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isMaintenanceFrozen: () => mocks.frozen.v,
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), describeError: String }));

const { ServerTableEngine } = await import('./ServerTableEngine.js');
const { deadlineScheduler } = await import('./DeadlineScheduler.js');

const TABLE = 'dddddddd-1111-4222-8333-444444444455';
const CLUSTER = 'cccccccc-1111-4222-8333-444444444466';
const HUMAN = 'aaaaaaaa-1111-4222-8333-444444444466';
const HORSE = 'bbbbbbbb-1111-4222-8333-444444444466';
const OCC1 = '00000001-0000-4000-8000-000000000066';
const OCC2 = '00000002-0000-4000-8000-000000000066';
const FIXED_NOW = Date.UTC(2026, 11, 13, 6, 0, 0);

function makeTable(
  userId: string,
  horse: boolean,
  opts: {
    clusterId?: string | null;
    dealingHaltReason?: string | null;
    dealingHaltLock?: boolean;
    clusterLightningEnabled?: boolean;
    occupancyId?: string;
    stack?: number;
  } = {}
) {
  const e = new ServerTableEngine(TABLE) as any;
  e.tableInfo = {
    id: TABLE,
    club_id: 'club-1',
    game_type: 'cash',
    tournament_id: null,
    cluster_id: opts.clusterId ?? null,
    dealing_halted_reason: opts.dealingHaltReason ?? null,
    nit_game: false,
  };
  e.dealingHaltLock = opts.dealingHaltLock ?? false;
  e.dealingHaltReason = opts.dealingHaltReason ?? null;
  e.clusterLightningEnabled = opts.clusterLightningEnabled ?? false;
  e.handController = null;
  e.postHandTasksPromise = null;
  e.seatedPlayers = [
    {
      user_id: userId,
      username: horse ? 'horse' : 'human',
      seat_number: 2,
      occupancy_id: opts.occupancyId ?? OCC1,
      stack: opts.stack ?? 180,
      is_horse: horse,
      is_sitting_out: false,
    },
  ];
  e.disconnectEngine.registerPlayer(TABLE, userId);
  e.hub = { emitEvent: vi.fn(), publish: vi.fn() };
  e.broadcastCurrentState = vi.fn(async () => undefined);
  e.lifecycleCanMutate = () => true;
  return e;
}

function setSessionRow(
  e: any,
  userId: string,
  over: {
    blind_off: boolean;
    hands_required: number;
    hands_played: number;
    hands_remaining: number;
    leave_locked: boolean;
    stack?: number;
  }
) {
  e.chipContinuity.rows.set(userId, {
    user_id: userId,
    baseline: 100,
    stack: over.stack ?? 180,
    stay_remaining_ms: 0,
    stay_running: false,
    stay_last_tick_at: new Date(FIXED_NOW).toISOString(),
    stay_clock_ms: 0,
    leave_locked: over.leave_locked,
    hands_required: over.hands_required,
    hands_played: over.hands_played,
    hands_remaining: over.hands_remaining,
    hit_run_completed: over.hands_remaining === 0,
    blind_off: over.blind_off,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: FIXED_NOW });
  vi.clearAllMocks();
  mocks.frozen.v = false;
  mocks.blindOff.mockResolvedValue(true);
  mocks.cashoutVoluntary.mockResolvedValue({ ok: true, stack: 180 });
});

afterEach(() => {
  deadlineScheduler.cancelAll(TABLE);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

for (const [label, userId, horse] of [
  ['human', HUMAN, false],
  ['horse', HORSE, true],
] as const) {
  describe(`${label}: non-Lightning restoreBlindOffFromSessions with 0 hands owed`, () => {
    it.each([
      [
        'post-reversion (lightning -> must_move)',
        {
          clusterId: CLUSTER,
          dealingHaltReason: null,
          dealingHaltLock: false,
          clusterLightningEnabled: false,
        },
      ],
      [
        'post-unfreeze (frozen -> must_move)',
        {
          clusterId: CLUSTER,
          dealingHaltReason: 'must_move',
          dealingHaltLock: false,
          clusterLightningEnabled: false,
        },
      ],
      [
        'classic-cash restart after final owed hand',
        {
          clusterId: null,
          dealingHaltReason: null,
          dealingHaltLock: false,
          clusterLightningEnabled: false,
        },
      ],
    ])(
      '%s restores leaveHeldByClock and cashes out cleanly via releaseLeavesHeldByClock',
      async (_scenario, tableOpts) => {
        const e = makeTable(userId, horse, tableOpts);
        expect(e.isLightningAnchorNow()).toBe(false);
        setSessionRow(e, userId, {
          blind_off: true,
          hands_required: 10,
          hands_played: 10,
          hands_remaining: 0,
          leave_locked: false,
        });

        e.restoreBlindOffFromSessions();

        expect(e.leaveHeldByClock.get(userId)).toBe(OCC1);
        expect(e.chipContinuity.row(userId)?.blind_off).toBe(true);
        // Zero hands owed must NOT re-emit holdLockedLeave / setCashSessionBlindOff.
        expect(mocks.blindOff).not.toHaveBeenCalled();

        await e.releaseLeavesHeldByClock();

        expect(mocks.cashoutVoluntary).toHaveBeenCalledTimes(1);
        expect(mocks.cashoutVoluntary).toHaveBeenCalledWith(userId, TABLE, 2, OCC1);
        expect(e.leaveHeldByClock.has(userId)).toBe(false);
        expect(e.seatedPlayers).toHaveLength(0);
        expect(e.hub.emitEvent).toHaveBeenCalledWith(
          TABLE,
          expect.objectContaining({ type: 'seat_left', user_id: userId, seat: 2 })
        );
      }
    );

    it('classic cash with hands still owed (>0) continues to call holdLockedLeave', () => {
      const e = makeTable(userId, horse);
      setSessionRow(e, userId, {
        blind_off: true,
        hands_required: 10,
        hands_played: 6,
        hands_remaining: 4,
        leave_locked: true,
      });

      e.restoreBlindOffFromSessions();

      expect(e.leaveHeldByClock.get(userId)).toBe(OCC1);
      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(true);
      expect(mocks.blindOff).toHaveBeenCalledWith(TABLE, userId, true);
    });

    it('stale occupancy hold from occ-1 is pruned on occ-2 and never cashes out occ-2', async () => {
      const e = makeTable(userId, horse, { occupancyId: OCC2, stack: 100 });
      e.leaveHeldByClock.set(userId, OCC1);
      setSessionRow(e, userId, {
        blind_off: false,
        hands_required: 0,
        hands_played: 0,
        hands_remaining: 0,
        leave_locked: false,
        stack: 100,
      });

      e.restoreBlindOffFromSessions();

      expect(e.leaveHeldByClock.has(userId)).toBe(false);
      await e.releaseLeavesHeldByClock();
      expect(mocks.cashoutVoluntary).not.toHaveBeenCalled();
      expect(e.seatedPlayers).toHaveLength(1);
      expect(e.seatedPlayers[0].occupancy_id).toBe(OCC2);
    });
  });
}
