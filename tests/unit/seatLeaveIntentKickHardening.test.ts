import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  leave: vi.fn(),
  kick: vi.fn(),
  read: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({ supabase: { from: mocks.from } }));
vi.mock('../../src/services/GameServerAPI', () => ({
  notifyServerLeaveOccupancy: mocks.leave,
  notifyServerKickOccupancy: mocks.kick,
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { kickSeatWithIntent, leaveSeatWithIntent } from '../../src/services/SeatLeaveIntent';

const USER = '11111111-1111-4111-8111-111111111111';
const TABLE = '22222222-2222-4222-8222-222222222222';
const OCC_1 = '33333333-3333-4333-8333-333333333333';
const OCC_2 = '44444444-4444-4444-8444-444444444444';

function makeReceipt(occupancyId: string, seatNumber: number, stack = 150) {
  return {
    ok: true,
    user_id: USER,
    table_id: TABLE,
    occupancy_id: occupancyId,
    seat_number: seatNumber,
    idempotency_key: 'cashout:occupancy:' + occupancyId,
    tournament_table: false,
    credited: true,
    stack,
  };
}

function makeAccepted(occupancyId: string, seatNumber: number, stack = 150) {
  return {
    success: true,
    protocol: 'seat-occupancy-v1',
    occupancyId,
    seatNumber,
    immediate: true,
    cashout: makeReceipt(occupancyId, seatNumber, stack),
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  localStorage.clear();
  mocks.read.mockResolvedValue({ data: { seat_number: 2, occupancy_id: OCC_1 }, error: null });
  mocks.from.mockImplementation(() => {
    const chain: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'is']) {
      chain[method] = vi.fn(() => chain);
    }
    chain.maybeSingle = mocks.read;
    return chain;
  });
  mocks.leave.mockResolvedValue(makeAccepted(OCC_1, 2));
  mocks.kick.mockResolvedValue(makeAccepted(OCC_1, 2));
});

describe('SeatLeaveIntent admin kick hardening (C2)', () => {
  it('never replays stale OCC_1 or returns false success after a player re-sits in OCC_2 (untargeted kick)', async () => {
    // First kick loses its response and leaves OCC_1 pending in localStorage.
    mocks.kick.mockResolvedValueOnce({ success: false, error: 'response lost' });
    const first = await kickSeatWithIntent(TABLE, USER, 'first kick');
    expect(first.success).toBe(false);
    const key = `ca:seat-kick:v1:${USER}:${TABLE}`;
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
      occupancyId: OCC_1,
      state: 'pending',
    });

    // Player had already been cashed out on OCC_1 and re-sat at seat 5 with OCC_2.
    mocks.read.mockResolvedValueOnce({
      data: { seat_number: 5, occupancy_id: OCC_2 },
      error: null,
    });
    mocks.kick.mockImplementationOnce(async (_t, _u, seatNumber, occupancyId) => {
      // Simulate server returning old receipt if client ever sent stale OCC_1.
      if (occupancyId === OCC_1) return makeAccepted(OCC_1, 2, 100);
      return makeAccepted(occupancyId, seatNumber, 250);
    });

    const second = await kickSeatWithIntent(TABLE, USER, 'second kick');
    expect(second).toEqual({
      success: true,
      chipsReturned: 250,
      occupancyId: OCC_2,
    });
    expect(mocks.kick).toHaveBeenLastCalledWith(TABLE, USER, 5, OCC_2, 'second kick');
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
      occupancyId: OCC_2,
      seatNumber: 5,
      state: 'resolved',
    });
  });

  it('scopes targeted kicks by occupancyId so pending OCC_1 never collides with OCC_2', async () => {
    mocks.kick.mockResolvedValueOnce({ success: false, error: 'response lost' });
    const first = await kickSeatWithIntent(TABLE, USER, 'first kick', {
      seatNumber: 2,
      occupancyId: OCC_1,
    });
    expect(first.success).toBe(false);
    const key1 = `ca:seat-kick:v1:${USER}:${TABLE}:${OCC_1}`;
    const key2 = `ca:seat-kick:v1:${USER}:${TABLE}:${OCC_2}`;
    expect(JSON.parse(localStorage.getItem(key1)!)).toMatchObject({
      occupancyId: OCC_1,
      state: 'pending',
    });

    mocks.kick.mockResolvedValueOnce(makeAccepted(OCC_2, 6, 300));
    const second = await kickSeatWithIntent(TABLE, USER, 'kick resit', {
      seatNumber: 6,
      occupancyId: OCC_2,
    });
    expect(second).toEqual({
      success: true,
      chipsReturned: 300,
      occupancyId: OCC_2,
    });
    expect(mocks.kick).toHaveBeenLastCalledWith(TABLE, USER, 6, OCC_2, 'kick resit');
    expect(JSON.parse(localStorage.getItem(key2)!)).toMatchObject({
      occupancyId: OCC_2,
      state: 'resolved',
    });
  });

  it('clears stranded pending kick intent when live table_seats shows player is no longer seated', async () => {
    const key = `ca:seat-kick:v1:${USER}:${TABLE}`;
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        userId: USER,
        tableId: TABLE,
        seatNumber: 2,
        occupancyId: OCC_1,
        origin: 'physical-table',
        state: 'pending',
        action: 'kick',
        reason: 'earlier kick',
      })
    );
    mocks.read.mockResolvedValueOnce({ data: null, error: null });

    const outcome = await kickSeatWithIntent(TABLE, USER, 'retry');
    expect(outcome.success).toBe(false);
    expect(outcome.error).toBe('That Player Is No Longer Seated At This Table.');
    expect(localStorage.getItem(key)).toBeNull();
    expect(mocks.kick).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403, 404])(
    'clears stored pending kick intent on definitive HTTP %i rejection',
    async (httpStatus) => {
      const key = `ca:seat-kick:v1:${USER}:${TABLE}:${OCC_1}`;
      mocks.kick.mockResolvedValueOnce({
        success: false,
        httpStatus,
        error: 'Admin role required',
      });

      const outcome = await kickSeatWithIntent(TABLE, USER, 'audit kick', {
        seatNumber: 2,
        occupancyId: OCC_1,
      });
      expect(outcome.success).toBe(false);
      expect(localStorage.getItem(key)).toBeNull();
    }
  );

  it('retains pending kick intent on transient 503 failure so retry preserves occupancy', async () => {
    const key = `ca:seat-kick:v1:${USER}:${TABLE}:${OCC_1}`;
    mocks.kick.mockResolvedValueOnce({
      success: false,
      httpStatus: 503,
      error: 'Service unavailable',
    });

    const outcome = await kickSeatWithIntent(TABLE, USER, 'transient kick', {
      seatNumber: 2,
      occupancyId: OCC_1,
    });
    expect(outcome.success).toBe(false);
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
      occupancyId: OCC_1,
      state: 'pending',
    });
  });

  it('uses admin-appropriate seat error copy instead of "Your Seat" for kicks while preserving player leave copy', async () => {
    mocks.read.mockResolvedValueOnce({ data: null, error: new Error('db timeout') });
    const kickReadErr = await kickSeatWithIntent(TABLE, USER, 'reason');
    expect(kickReadErr.success).toBe(false);
    expect(kickReadErr.error).toBe('Could Not Read This Seat. Please Try Again.');
    expect(kickReadErr.error).not.toContain('Your Seat');

    mocks.read.mockResolvedValueOnce({ data: null, error: null });
    const kickMissing = await kickSeatWithIntent(TABLE, USER, 'reason');
    expect(kickMissing.success).toBe(false);
    expect(kickMissing.error).toBe('That Player Is No Longer Seated At This Table.');
    expect(kickMissing.error).not.toContain('Your Seat');

    const kickInvalid = await kickSeatWithIntent(TABLE, USER, 'reason', {
      seatNumber: -1,
      occupancyId: 'not-a-uuid',
    });
    expect(kickInvalid.success).toBe(false);
    expect(kickInvalid.error).toBe('This Seat Identity Could Not Be Verified.');
    expect(kickInvalid.error).not.toContain('Your Seat');

    // Player self-leave keeps its own copy.
    mocks.read.mockResolvedValueOnce({ data: null, error: new Error('db timeout') });
    const leaveReadErr = await leaveSeatWithIntent(TABLE, USER);
    expect(leaveReadErr.success).toBe(false);
    expect(leaveReadErr.error).toBe('Could Not Read Your Seat. Please Try Again.');
  });
});
