/**
 * Behavioral regression proofs for unconfirmed-cashout deal quarantine
 * (2026-12-15, incidents 1872dbfe / fa7fa493: SEAT_NOT_ACTIVE
 * ServerTableEngine.authoritative_hand_semantic_refusal).
 *
 * Verifies:
 *   1. Voluntary cashout transport/timeout failure (`code: 'FAILED'`)
 *      quarantines that exact occupancy so it cannot be dealt into Hand N+1
 *      while Postgres may still commit `left_at`.
 *   2. Authoritative DB refusals (`LEAVE_LOCKED`, `LIGHTNING_HAND_IN_PROGRESS`)
 *      do NOT quarantine the seat because the transaction rolled back cleanly.
 *   3. Forced cashout (`leaveTable({ forced: true })`), Lightning VPIP eviction
 *      (`evictForLightningVpip`), and `cashoutVoluntaryStay` all quarantine on
 *      unconfirmed failure and clear on confirmed departure or refusal.
 *   4. `adoptSeatRoster` keeps a quarantined occupancy blocked while the row is
 *      still present before DB commit, clears it as soon as the DB confirms
 *      departure (`left_at` stamped -> absent from nextRoster), and releases it
 *      after `UNCONFIRMED_CASHOUT_QUARANTINE_MS` if the seat truly remained.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  evaluate: vi.fn(),
  blindOff: vi.fn(),
  cashoutVoluntary: vi.fn(),
  cashoutForced: vi.fn(),
  processLeavePending: vi.fn(),
  requestSeatDeparture: vi.fn(),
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
      const chain: Record<string, unknown> = {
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
  isMaintenanceFrozen: () => false,
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (e: unknown) => String(e),
}));
vi.mock('../services/financialPush.js', () => ({ pushFinancialUpdate: vi.fn() }));
vi.mock('../services/playerTimeoutSignal.js', () => ({ signalPlayerTimeout: vi.fn() }));

const { ServerTableEngine } = await import('./ServerTableEngine.js');
const { __resetOccupanciesInDoubt } = await import('../services/supabase/endedOccupancies.js');

const TABLE = 'aaaaaaaa-0000-4000-8000-000000000077';
const CLUB = 'cccccccc-0000-4000-8000-000000000077';
const PLAYER_A = '11111111-0000-4000-8000-000000000077';
const PLAYER_B = '22222222-0000-4000-8000-000000000077';
const OCC_A = 'eeeeeeee-0000-4000-8000-000000000077';
const OCC_B = 'ffffffff-0000-4000-8000-000000000077';

type EngineInternals = {
  running: boolean;
  tableInfo: Record<string, unknown>;
  seatedPlayers: Array<{
    user_id: string;
    seat_number: number;
    stack: number;
    occupancy_id: string;
    is_horse: boolean;
    leave_pending?: boolean;
  }>;
  lifecycleCanMutate: () => boolean;
  adoptSeatRoster: (roster: EngineInternals['seatedPlayers']) => string[];
  isCashoutOutcomeUnconfirmed: (occupancyId: string | null | undefined, nowMs?: number) => boolean;
  markCashoutOutcomeUnconfirmed: (occupancyId: string | null | undefined, nowMs?: number) => void;
  cashoutVoluntaryStay: (player: EngineInternals['seatedPlayers'][number]) => Promise<unknown>;
  evictForLightningVpip: (
    userId: string,
    opts: { occupancyId: string; seatNumber: number; vpip: number; hands: number; required: number }
  ) => Promise<string>;
};

function makeEngine() {
  const engine = new ServerTableEngine(TABLE);
  const internal = engine as unknown as EngineInternals;
  internal.running = true;
  internal.tableInfo = {
    id: TABLE,
    club_id: CLUB,
    name: 'Quarantine Test Table',
    max_players: 6,
    small_blind: 1,
    big_blind: 2,
    tournament_id: null,
  };
  internal.lifecycleCanMutate = () => true;
  internal.seatedPlayers = [
    {
      user_id: PLAYER_A,
      seat_number: 1,
      stack: 200,
      occupancy_id: OCC_A,
      is_horse: false,
    },
    {
      user_id: PLAYER_B,
      seat_number: 2,
      stack: 200,
      occupancy_id: OCC_B,
      is_horse: true,
    },
  ];
  return { engine, internal };
}

beforeEach(() => {
  // Kept by the process since 2026-12-25, so one test must not inherit another's.
  __resetOccupanciesInDoubt();
  vi.clearAllMocks();
  mocks.evaluate.mockResolvedValue([]);
  mocks.blindOff.mockResolvedValue(true);
  mocks.requestSeatDeparture.mockResolvedValue({ ok: true });
  mocks.rpc.mockResolvedValue({ data: null, error: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ServerTableEngine unconfirmed-cashout deal quarantine', () => {
  it('quarantines a seat on voluntary cashout transport/timeout failure and clears once DB confirms departure or quarantine expires', async () => {
    const { engine, internal } = makeEngine();
    mocks.cashoutVoluntary.mockResolvedValueOnce({
      ok: false,
      code: 'FAILED',
      message: 'AbortError: signal timed out',
    });

    const result = await engine.leaveTable(PLAYER_A);
    expect(result.success).toBe(false);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A)).toBe(true);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_B)).toBe(false);

    // Next roster load BEFORE Postgres commits left_at still sees OCC_A -> MUST stay quarantined
    internal.adoptSeatRoster([...internal.seatedPlayers]);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A)).toBe(true);

    // Once Postgres commits left_at and OCC_A disappears from roster -> quarantine clears cleanly
    internal.adoptSeatRoster([internal.seatedPlayers[1]]);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A)).toBe(false);
  });

  it('does NOT quarantine on authoritative LEAVE_LOCKED or LIGHTNING_HAND_IN_PROGRESS refusals', async () => {
    const { engine, internal } = makeEngine();
    mocks.cashoutVoluntary.mockResolvedValueOnce({
      ok: false,
      code: 'LEAVE_LOCKED',
      stayRemainingMs: 120_000,
    });

    await engine.leaveTable(PLAYER_A);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A)).toBe(false);

    mocks.cashoutVoluntary.mockResolvedValueOnce({
      ok: false,
      code: 'LIGHTNING_HAND_IN_PROGRESS',
    });
    await engine.leaveTable(PLAYER_A);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A)).toBe(false);
  });

  it('quarantines on forced cashout failure and Lightning VPIP eviction timeout, and clears on subsequent confirmed cashout', async () => {
    const { engine, internal } = makeEngine();

    mocks.cashoutForced.mockImplementationOnce(
      async (_u: string, _t: string, _s: number, opts?: { onFailed?: (m: string) => void }) => {
        opts?.onFailed?.('Client timeout waiting on atomic_seat_cashout_locked');
        return 0;
      }
    );
    const forcedFail = await engine.leaveTable(PLAYER_A, { forced: true });
    expect(forcedFail.success).toBe(false);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A)).toBe(true);

    // Confirmed forced retry clears quarantine
    mocks.cashoutForced.mockResolvedValueOnce(200);
    const forcedOk = await engine.leaveTable(PLAYER_A, { forced: true });
    expect(forcedOk.success).toBe(true);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A)).toBe(false);

    // Lightning VPIP eviction timeout quarantines OCC_B
    mocks.cashoutForced.mockImplementationOnce(
      async (_u: string, _t: string, _s: number, opts?: { onFailed?: (m: string) => void }) => {
        opts?.onFailed?.('statement timeout');
        return 0;
      }
    );
    const vpipRes = await internal.evictForLightningVpip(PLAYER_B, {
      occupancyId: OCC_B,
      seatNumber: 2,
      vpip: 12,
      hands: 30,
      required: 25,
    });
    expect(vpipRes).toBe('failed');
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_B)).toBe(true);
  });

  it('quarantines on cashoutVoluntaryStay failure and releases after the bounded 35s window', async () => {
    const { internal } = makeEngine();
    const t0 = Date.UTC(2026, 11, 15, 16, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(t0);

    mocks.cashoutVoluntary.mockResolvedValueOnce({
      ok: false,
      code: 'FAILED',
      message: '504 Gateway Timeout',
    });
    const res = await internal.cashoutVoluntaryStay(internal.seatedPlayers[0]);
    expect(res).toEqual({
      ok: false,
      code: 'FAILED',
      message: '504 Gateway Timeout',
    });
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A, t0 + 10_000)).toBe(true);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A, t0 + 34_999)).toBe(true);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A, t0 + 35_000)).toBe(false);
  });

  it('excludes quarantined seats from dealableCount, marks them quarantined in lightningPresenceReport, and clears on releaseDepartedSeats', () => {
    const { engine, internal } = makeEngine();
    internal.tableInfo.cluster_id = 'cccccccc-1111-4000-8000-000000000077';
    expect(engine.dealableCount()).toBe(2);

    internal.markCashoutOutcomeUnconfirmed(OCC_B);
    expect(engine.dealableCount()).toBe(1);

    const report = engine.lightningPresenceReport();
    const horseEntry = report.players.find((p) => p.userId === PLAYER_B);
    const humanEntry = report.players.find((p) => p.userId === PLAYER_A);
    expect(horseEntry?.quarantined).toBe(true);
    expect(horseEntry?.presence).toBe('unknown');
    expect(humanEntry?.quarantined).toBeUndefined();

    (
      engine as unknown as {
        releaseDepartedSeats: (
          departed: Array<{ userId: string; occupancyId: string; seatNumber: number }>
        ) => void;
      }
    ).releaseDepartedSeats([{ userId: PLAYER_B, occupancyId: OCC_B, seatNumber: 2 }]);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_B)).toBe(false);
  });

  it('does NOT falsely quarantine on authoritative LIGHTNING_HAND_IN_PROGRESS or LEAVE_LOCKED in releaseBustedSeat', async () => {
    const { engine, internal } = makeEngine();
    const releaseBustedSeat = (
      engine as unknown as {
        releaseBustedSeat: (
          player: { user_id: string; seat_number: number; occupancy_id: string },
          reason: 'busted_no_rebuy'
        ) => Promise<boolean>;
      }
    ).releaseBustedSeat.bind(engine);

    mocks.cashoutForced.mockImplementationOnce(
      async (
        _u: string,
        _t: string,
        _s: number,
        opts?: { onLightningHandInProgress?: () => void }
      ) => {
        opts?.onLightningHandInProgress?.();
        return 0;
      }
    );
    const lightningRefused = await releaseBustedSeat(
      { user_id: PLAYER_A, seat_number: 1, occupancy_id: OCC_A },
      'busted_no_rebuy'
    );
    expect(lightningRefused).toBe(false);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A)).toBe(false);

    mocks.cashoutForced.mockImplementationOnce(
      async (_u: string, _t: string, _s: number, opts?: { onLocked?: (ms: number) => void }) => {
        opts?.onLocked?.(60_000);
        return 0;
      }
    );
    const lockRefused = await releaseBustedSeat(
      { user_id: PLAYER_A, seat_number: 1, occupancy_id: OCC_A },
      'busted_no_rebuy'
    );
    expect(lockRefused).toBe(false);
    expect(internal.isCashoutOutcomeUnconfirmed(OCC_A)).toBe(false);
  });
});
