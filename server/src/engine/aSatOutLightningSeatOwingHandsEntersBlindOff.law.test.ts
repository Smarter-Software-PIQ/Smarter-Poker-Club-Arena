/**
 * A SAT-OUT LIGHTNING SEAT OWING HIT-AND-RUN HANDS ENTERS BLIND-OFF CLEANLY (2026-12-12).
 *
 * When a Lightning anchor seat sits out before owing Hit-and-Run hands (e.g.
 * mid-hand sit-out then wins the hand, or sat out before conversion) and hits
 * the 5-minute sit-out clock:
 *   - `standUpExpiredLightningSitOuts` -> `evictExpiredSitOuts` refreshes
 *     continuity and evaluates `leaveLock` against `handCountStack` (the DB
 *     stack, not the stale anchor roster stack);
 *   - `holdLockedLeave` clears in-memory sit-out (`DisconnectEngine.sitBack`
 *     and `seat.is_sitting_out = false`) on a Lightning anchor alongside
 *     `setCashSessionBlindOff(tableId, userId, true)` (whose DB side clears
 *     `table_seats.is_sitting_out = false` and re-enters the pool);
 *   - `restoreBlindOffFromSessions` also reconciles any Lightning anchor seat
 *     that already has `blind_off = true` while still marked sitting out (for
 *     instance after the disconnect reaper transitions a sat-out session to
 *     `hr_blind_off = true`), so the seat can never deadlock between
 *     `isBlindedOff` (skipped by sit-out eviction) and `SITTING_OUT` (refused
 *     by the matcher).
 *   - Classic (non-Lightning) cash tables keep their sit-out-while-blinding-off
 *     behavior unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  mode: vi.fn(),
  rows: vi.fn(),
  cashout: vi.fn(),
  evaluate: vi.fn(),
  blindOff: vi.fn(),
  frozen: { v: false },
}));

vi.mock('../services/supabase/lightningAnchor.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lightningClusterModeOf: (...a: unknown[]) => mocks.mode(...a),
  lightningSeatsSittingOut: (...a: unknown[]) => mocks.rows(...a),
}));
vi.mock('../services/supabase.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  atomicCashout: (...a: unknown[]) => mocks.cashout(...a),
}));
vi.mock('../services/supabase/cashSessions.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  evaluateCashSessions: (...a: unknown[]) => mocks.evaluate(...a),
  setCashSessionBlindOff: (...a: unknown[]) => mocks.blindOff(...a),
}));
vi.mock('../maintenance/freezeState.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isMaintenanceFrozen: () => mocks.frozen.v,
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), describeError: String }));

const { ServerTableEngine } = await import('./ServerTableEngine.js');
const { DisconnectEngine } = await import('./DisconnectEngine.js');
const { deadlineScheduler } = await import('./DeadlineScheduler.js');

const TABLE = 'eeeeeeee-1111-4222-8333-444444444455';
const CLUSTER = 'cccccccc-1111-4222-8333-444444444455';
const HUMAN = 'aaaaaaaa-1111-4222-8333-444444444455';
const HORSE = 'bbbbbbbb-1111-4222-8333-444444444455';
const HALT = '2026-12-12T10:00:00.000Z';

function makeAnchor(
  userId: string,
  horse: boolean,
  opts: { lightning?: boolean; rosterStack?: number } = {}
) {
  const lightning = opts.lightning ?? true;
  const e = new ServerTableEngine(TABLE) as any;
  e.tableInfo = {
    id: TABLE,
    game_type: 'cash',
    tournament_id: null,
    cluster_id: lightning ? CLUSTER : null,
    dealing_halted_reason: lightning ? 'lightning' : null,
    nit_game: false,
  };
  e.dealingHaltedAt = lightning ? HALT : null;
  e.dealingHaltObservedFor = lightning ? HALT : null;
  e.dealingHaltLock = lightning;
  e.dealingHaltReason = lightning ? 'lightning' : null;
  e.clusterLightningEnabled = lightning;
  e.handController = null;
  e.seatedPlayers = [
    {
      user_id: userId,
      username: horse ? 'horse' : 'human',
      seat_number: 1,
      occupancy_id: '00000001-0000-4000-8000-000000000055',
      stack: opts.rosterStack ?? 100,
      is_horse: horse,
      is_sitting_out: true,
    },
  ];
  e.disconnectEngine.registerPlayer(TABLE, userId);
  e.disconnectEngine.sitOut(
    TABLE,
    userId,
    'voluntary',
    Date.now() - (DisconnectEngine.SITOUT_MAX_MS + 60_000)
  );
  e.hub = { emitEvent: vi.fn() };
  e.broadcastCurrentState = vi.fn(async () => undefined);
  e.lifecycleCanMutate = () => true;
  return e;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 12, 18, 0, 0));
  mocks.frozen.v = false;
  mocks.mode.mockResolvedValue('lightning');
  mocks.rows.mockImplementation(
    async (_t: string, occupants: Array<{ userId: string }>) =>
      new Set(occupants.map((o) => o.userId))
  );
  mocks.blindOff.mockResolvedValue(true);
  mocks.cashout.mockResolvedValue(100);
});

afterEach(() => {
  deadlineScheduler.cancelAll(TABLE);
  vi.restoreAllMocks();
});

for (const [label, userId, horse] of [
  ['human', HUMAN, false],
  ['horse', HORSE, true],
] as const) {
  describe(`${label}: sat-out Lightning seat owing Hit-and-Run hands`, () => {
    it('sit-out eviction transitions to blind-off using DB stack and clears in-memory sit-out', async () => {
      // Roster stack is stale (100 = baseline), while live DB stack in pool is 180 (+80 profit, 10 hands owed).
      const e = makeAnchor(userId, horse, { lightning: true, rosterStack: 100 });
      mocks.evaluate.mockResolvedValue([
        {
          user_id: userId,
          baseline: 100,
          stack: 180,
          stay_remaining_ms: 0,
          stay_running: false,
          stay_last_tick_at: new Date(Date.now()).toISOString(),
          stay_clock_ms: 0,
          leave_locked: true,
          hands_required: 10,
          hands_played: 0,
          hands_remaining: 10,
          hit_run_completed: false,
          blind_off: false,
        },
      ]);

      await e.standUpExpiredLightningSitOuts();

      expect(mocks.cashout).not.toHaveBeenCalled();
      expect(mocks.blindOff).toHaveBeenCalledWith(TABLE, userId, true);
      expect(e.leaveHeldByClock.get(userId)).toBe('00000001-0000-4000-8000-000000000055');
      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(false);
      expect(e.seatedPlayers[0].is_sitting_out).toBe(false);
    });

    it('restoreBlindOffFromSessions reconciles a Lightning blind-off seat still marked sitting out', async () => {
      const e = makeAnchor(userId, horse, { lightning: true, rosterStack: 180 });
      e.chipContinuity.rows.set(userId, {
        user_id: userId,
        baseline: 100,
        stack: 180,
        stay_remaining_ms: 0,
        stay_running: false,
        stay_last_tick_at: new Date(Date.now()).toISOString(),
        stay_clock_ms: 0,
        leave_locked: true,
        hands_required: 10,
        hands_played: 0,
        hands_remaining: 10,
        hit_run_completed: false,
        blind_off: true,
      });

      e.restoreBlindOffFromSessions();

      expect(e.leaveHeldByClock.get(userId)).toBe('00000001-0000-4000-8000-000000000055');
      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(false);
      expect(e.seatedPlayers[0].is_sitting_out).toBe(false);
      expect(mocks.blindOff).toHaveBeenCalledWith(TABLE, userId, true);
    });

    it('recovers after maintenance freeze when restoreBlindOffFromSessions first observed blind-off while frozen', async () => {
      const e = makeAnchor(userId, horse, { lightning: true, rosterStack: 180 });
      e.chipContinuity.rows.set(userId, {
        user_id: userId,
        baseline: 100,
        stack: 180,
        stay_remaining_ms: 0,
        stay_running: false,
        stay_last_tick_at: new Date(Date.now()).toISOString(),
        stay_clock_ms: 0,
        leave_locked: true,
        hands_required: 10,
        hands_played: 0,
        hands_remaining: 10,
        hit_run_completed: false,
        blind_off: true,
      });

      // First pass runs during maintenance freeze: records hold, defers DB write & un-sit-out.
      mocks.frozen.v = true;
      e.restoreBlindOffFromSessions();
      expect(e.leaveHeldByClock.get(userId)).toBe('00000001-0000-4000-8000-000000000055');
      expect(mocks.blindOff).not.toHaveBeenCalled();
      expect(e.seatedPlayers[0].is_sitting_out).toBe(true);

      // Maintenance thaws: next pass reconciles sit-out and syncs DB even though leaveHeldByClock already holds userId.
      mocks.frozen.v = false;
      e.restoreBlindOffFromSessions();
      await Promise.resolve();
      await Promise.resolve();
      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(false);
      expect(e.seatedPlayers[0].is_sitting_out).toBe(false);
      expect(mocks.blindOff).toHaveBeenCalledTimes(1);
      expect(mocks.blindOff).toHaveBeenCalledWith(TABLE, userId, true);

      // Subsequent pass after successful sync does not re-issue redundant RPCs.
      e.restoreBlindOffFromSessions();
      expect(mocks.blindOff).toHaveBeenCalledTimes(1);
    });

    it('retries setCashSessionBlindOff on the next tick when the initial RPC fails transiently', async () => {
      const e = makeAnchor(userId, horse, { lightning: true, rosterStack: 180 });
      mocks.blindOff.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

      e.holdLockedLeave(userId, 10);
      await Promise.resolve();
      await Promise.resolve();
      expect(mocks.blindOff).toHaveBeenCalledTimes(1);
      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(false);

      // Next restore pass sees the pending DB sync and retries even though in-memory sit-out is already false.
      e.restoreBlindOffFromSessions();
      await Promise.resolve();
      await Promise.resolve();
      expect(mocks.blindOff).toHaveBeenCalledTimes(2);

      // After succeeding, a third pass stops retrying.
      e.restoreBlindOffFromSessions();
      expect(mocks.blindOff).toHaveBeenCalledTimes(2);
    });

    it('adoptLightningBlindOff clears in-memory sit-out to stay consistent with DB', () => {
      const e = makeAnchor(userId, horse, { lightning: true, rosterStack: 180 });
      e.lightningBlindOffDbSyncPending.set(userId, '00000001-0000-4000-8000-000000000055');
      e.adoptLightningBlindOff(userId, '00000001-0000-4000-8000-000000000055');
      expect(e.leaveHeldByClock.get(userId)).toBe('00000001-0000-4000-8000-000000000055');
      expect(e.lightningBlindOffDbSyncPending.has(userId)).toBe(false);
      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(false);
      expect(e.seatedPlayers[0].is_sitting_out).toBe(false);
    });

    it('stale occupancy hold/sync from occ-1 is pruned on occ-2 and never blinds off occ-2', () => {
      const e = makeAnchor(userId, horse, { lightning: true, rosterStack: 100 });
      const occ1 = '00000001-0000-4000-8000-000000000001';
      const occ2 = '00000001-0000-4000-8000-000000000055';
      // Player left occ-1 and re-bought as occ-2 (which is sat out and NOT blinded off).
      e.leaveHeldByClock.set(userId, occ1);
      e.lightningBlindOffDbSyncPending.set(userId, occ1);
      e.chipContinuity.rows.set(userId, {
        user_id: userId,
        baseline: 100,
        stack: 100,
        stay_remaining_ms: 0,
        stay_running: false,
        stay_last_tick_at: new Date(Date.now()).toISOString(),
        stay_clock_ms: 0,
        leave_locked: false,
        hands_required: 0,
        hands_played: 0,
        hands_remaining: 0,
        hit_run_completed: false,
        blind_off: false,
      });
      expect(e.seatedPlayers[0].occupancy_id).toBe(occ2);

      e.restoreBlindOffFromSessions();

      expect(e.leaveHeldByClock.has(userId)).toBe(false);
      expect(e.lightningBlindOffDbSyncPending.has(userId)).toBe(false);
      expect(e.disconnectEngine.isSittingOut(TABLE, userId)).toBe(true);
      expect(e.seatedPlayers[0].is_sitting_out).toBe(true);
      expect(mocks.blindOff).not.toHaveBeenCalled();
    });
  });
}

describe('classic (non-Lightning) cash table retains sit-out-while-blinding-off', () => {
  it('holdLockedLeave still sits out a non-Lightning cash seat', () => {
    const e = makeAnchor(HUMAN, false, { lightning: false, rosterStack: 180 });
    e.disconnectEngine.sitBack(TABLE, HUMAN);
    e.seatedPlayers[0].is_sitting_out = false;

    const res = e.holdLockedLeave(HUMAN, 10);

    expect(res).toMatchObject({ success: true, held: true, blindOff: true, sittingOut: true });
    expect(e.disconnectEngine.isSittingOut(TABLE, HUMAN)).toBe(true);
    expect(mocks.blindOff).toHaveBeenCalledWith(TABLE, HUMAN, true);
  });
});
