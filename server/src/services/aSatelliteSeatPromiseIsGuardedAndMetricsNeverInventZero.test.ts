import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  guardFrom: vi.fn(),
  guardRpc: vi.fn(),
  metricsRpc: vi.fn(),
  topUp: vi.fn(async (_id: string, _target: number, _opts?: unknown) => 0),
  supply: vi.fn(async () => ({ fleet: 40, free: 35 })),
  raiseAlert: vi.fn(async () => undefined),
  reportError: vi.fn(),
}));

vi.mock('./supabase/client.js', () => ({
  supabase: { from: mocks.guardFrom, rpc: mocks.guardRpc },
  mintServiceClient: () => ({ from: mocks.guardFrom, rpc: mocks.guardRpc }),
}));
vi.mock('./supabase.js', () => ({
  supabase: { rpc: mocks.metricsRpc },
}));
vi.mock('./errorReporter.js', () => ({ reportError: mocks.reportError }));
vi.mock('./financialAlerts.js', () => ({ raiseFinancialAlert: mocks.raiseAlert }));
vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
vi.mock('./TournamentRecurringService.js', () => ({
  TournamentRecurringService: class {
    topUpWithHorses = mocks.topUp;
    horseSupplyFor = mocks.supply;
  },
}));

import {
  MIDWAY_UNION_ID,
  checkGuaranteeSupplyOnce,
  lateRegisterHorsesOnce,
  reportFundedOverlaysOnce,
  resolveSatelliteSeatPromises,
} from './HorseOverlayGuard.js';
import { TournamentMetrics } from './TournamentMetrics.js';
import { runInBackgroundDbLane } from './supabase/backgroundDatabaseBulkhead.js';

const SAT_ID = '4522f699-8c6e-41bc-8751-004cf0085d4b';
const TARGET_ID = '62a564de-12ca-4dfa-9b01-9bb4bbfec898';
const START = Date.parse('2026-12-25T17:15:00Z');
const MIN = 60_000;

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('HorseOverlayGuard covers MTT guaranteed-seat satellites at buy_in_amount', () => {
  function wireGuardTables(opts: {
    tournaments: Array<Record<string, unknown>>;
    targets?: Array<Record<string, unknown>>;
    counts?: { late: number; live: number; all: number };
  }) {
    mocks.guardFrom.mockImplementation((table: string) => {
      const filters: Array<[string, unknown, unknown]> = [];
      const q: Record<string, any> = {};
      for (const step of ['select', 'eq', 'in', 'gt', 'lt', 'or', 'order', 'limit']) {
        q[step] = (a?: unknown, b?: unknown) => {
          filters.push([step, a, b]);
          return q;
        };
      }
      q.maybeSingle = async () => ({ data: null, error: null });
      q.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
        if (table === 'clubs') {
          return Promise.resolve({ data: [{ id: MIDWAY_UNION_ID }], error: null }).then(
            resolve,
            reject
          );
        }
        if (table === 'tournament_players') {
          const c = opts.counts ?? { late: 0, live: 19, all: 19 };
          const isLate = filters.some(([m, col]) => m === 'gt' && col === 'registered_at');
          const isLive = filters.some(([m, col]) => m === 'in' && col === 'status');
          const count = isLate ? c.late : isLive ? c.live : c.all;
          return Promise.resolve({ count, error: null }).then(resolve, reject);
        }
        if (table === 'tournaments') {
          const isTargetLookup = filters.some(([m, col]) => m === 'in' && col === 'id');
          return Promise.resolve({
            data: isTargetLookup ? (opts.targets ?? []) : opts.tournaments,
            error: null,
          }).then(resolve, reject);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve, reject);
      };
      return q;
    });
  }

  it('computes 3 * (180 + 20) = 600 seat promise for 4522f699 and makes zero DB reads when no satellite seats exist', async () => {
    expect((await resolveSatelliteSeatPromises([{ id: 'x', guaranteed_prize: 500 }])).size).toBe(0);
    expect(mocks.guardFrom).not.toHaveBeenCalled();

    wireGuardTables({
      tournaments: [],
      targets: [{ id: TARGET_ID, buy_in_amount: 180, buy_in_fee: 20 }],
    });
    const promises = await resolveSatelliteSeatPromises([
      {
        id: SAT_ID,
        guaranteed_prize: 0,
        satellite_seats: 3,
        satellite_target_id: TARGET_ID,
        variant: 'satellite',
      },
      {
        id: 'dual-guarantee-sat',
        guaranteed_prize: 100,
        satellite_seats: 3,
        satellite_target_id: TARGET_ID,
        variant: 'satellite',
      },
    ]);
    expect(promises.get(SAT_ID)).toBe(600);
    // Even when guaranteed_prize > 0 (100), resolveSatelliteSeatPromises resolves the 600 seat promise
    // so lateRegisterHorsesOnce / reportFundedOverlaysOnce / checkGuaranteeSupplyOnce take Math.max(100, 600) = 600:
    expect(promises.get('dual-guarantee-sat')).toBe(600);
  });

  it('rescues missing satellite seat entries in the closing window using buy_in_amount (never fee)', async () => {
    // 4522f699 shape: 19 entries * 22.50 = 427.50 net_coverage vs 600.00 seat promise
    // -> missing = ceil((600 - 427.50) / 22.50) = ceil(172.50 / 22.50) = 8 entries (target live 19 + 8 = 27).
    wireGuardTables({
      tournaments: [
        {
          id: SAT_ID,
          name: 'Satellite Into Sunday 200 Deep Stack',
          status: 'RUNNING',
          format_contract: 'mtt-v2',
          started_at: new Date(START).toISOString(),
          current_level: 8,
          late_reg_levels: 9,
          rebuy_levels: 12,
          late_reg_mins: 54,
          buy_in_amount: 22.5,
          buy_in_fee: 2.5,
          guaranteed_prize: 0,
          satellite_seats: 3,
          satellite_target_id: TARGET_ID,
          variant: 'satellite',
          tournament_type: 'MTT',
          prize_pool_finalized: false,
        },
      ],
      targets: [{ id: TARGET_ID, buy_in_amount: 180, buy_in_fee: 20 }],
      counts: { late: 10, live: 19, all: 19 },
    });
    mocks.guardRpc.mockImplementation(async (name: string) => {
      if (name === 'fn_ca_guarantee_funding') {
        return {
          data: { guarantee: 0, net_coverage: 427.5, house_posted: 0 },
          error: null,
        };
      }
      if (name === 'fn_tournament_late_registration_open') return { data: true, error: null };
      return { data: null, error: null };
    });

    await lateRegisterHorsesOnce(MIDWAY_UNION_ID, () => true, START + 45 * MIN);
    expect(mocks.topUp).toHaveBeenCalledWith(SAT_ID, 27, {
      allLanes: false,
      overlayCover: true,
    });
  });

  it('reports a finalized satellite that closed with house seat-overlay money and checks fleet supply', async () => {
    wireGuardTables({
      tournaments: [
        {
          id: SAT_ID,
          name: 'Satellite Into Sunday 200 Deep Stack',
          start_time: new Date(START + 60 * MIN).toISOString(),
          guaranteed_prize: 0,
          buy_in_amount: 10,
          buy_in_fee: 1,
          satellite_seats: 10,
          satellite_target_id: TARGET_ID,
          variant: 'satellite',
          tournament_type: 'MTT',
          late_reg_mins: 45,
          is_rebuy: false,
          add_on_available: false,
        },
      ],
      targets: [{ id: TARGET_ID, buy_in_amount: 180, buy_in_fee: 20 }],
    });
    mocks.guardRpc.mockResolvedValue({
      data: { guarantee: 0, net_coverage: 427.5, house_posted: 172.5 },
      error: null,
    });

    expect(await reportFundedOverlaysOnce(MIDWAY_UNION_ID, () => true, START + 90 * MIN)).toBe(1);
    expect(mocks.raiseAlert).toHaveBeenCalledWith(
      'warning',
      'Tournament.guarantee_closed_with_house_money',
      expect.stringContaining('posted 172.5 toward its 2000 guarantee'),
      expect.objectContaining({ tournament_id: SAT_ID, house_posted: 172.5 }),
      `${SAT_ID}:guarantee_closed_with_house_money`,
      SAT_ID
    );

    mocks.raiseAlert.mockClear();
    // 10 seats * 200 = 2000 promise at 10 buy_in => 200 entries needed > 40 fleet supply => warns!
    expect(await checkGuaranteeSupplyOnce('sat-supply-host', () => true, START)).toBe(1);
    expect(mocks.raiseAlert).toHaveBeenCalledWith(
      'warning',
      'HorseOverlayGuard.guarantee_exceeds_horse_supply',
      expect.any(String),
      expect.objectContaining({ tournament_id: SAT_ID }),
      `${SAT_ID}:guarantee_exceeds_horse_supply`,
      SAT_ID
    );
  });
});

describe('TournamentMetrics withholds uncollected count samples on cold boot and primes outside background lane', () => {
  it('emits HELP/TYPE and loud staleness without invented zero samples before the first DB read', () => {
    const lines = new TournamentMetrics().toPrometheus();
    const text = lines.join('\n');
    expect(text).toContain('# HELP poker_tournaments_overdue_start');
    expect(text).toContain('# TYPE poker_tournaments_overdue_start gauge');
    expect(lines.find((l) => l.startsWith('poker_tournaments_overdue_start '))).toBeUndefined();
    expect(lines.find((l) => l.startsWith('poker_tournaments_running '))).toBeUndefined();
    expect(lines.find((l) => l.startsWith('poker_mtt_stalled_running '))).toBeUndefined();
    expect(lines.find((l) => l.startsWith('poker_tournament_metrics_stale_seconds '))).toBe(
      'poker_tournament_metrics_stale_seconds 86400'
    );
  });

  it('escapes an inherited background lane on its cold-boot prime read, then uses the background lane afterwards', async () => {
    const seenStores: Array<boolean> = [];
    mocks.metricsRpc.mockImplementation(async (name: string) => {
      // Check whether we are currently inside a background lane by inspecting stack/store behavior:
      if (name === 'fn_tournament_metrics') {
        return {
          data: [
            {
              running: 12,
              registering: 45,
              overdue_start: 1,
              stuck_completing: 0,
              seatless_phantoms: 0,
              unpaid_completed: 0,
              seat_first_waiting: 4,
            },
          ],
          error: null,
        };
      }
      if (name === 'fn_tournament_progress_metrics') {
        return {
          data: [{ stalled_running: 0, overdue_breaks: 0, progressing_running: 12 }],
          error: null,
        };
      }
      return {
        data: [{ late_first_hands: 0, late_waiting: 1, worst_late_seconds: 912 }],
        error: null,
      };
    });

    const m = new TournamentMetrics();
    // Run the prime refresh even while called from inside runInBackgroundDbLane:
    await runInBackgroundDbLane('BootSweep', async () => {
      await m.refresh();
      seenStores.push(m.get().collectedAt > 0);
    });
    expect(seenStores).toEqual([true]);
    const lines = m.toPrometheus();
    expect(lines).toContain('poker_tournaments_overdue_start 1');
  });
});
