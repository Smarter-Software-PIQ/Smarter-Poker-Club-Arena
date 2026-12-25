/**
 * Behavioral regression proof for HorseLifecycleManager active-engine guard
 * (2026-12-15: prevents background lifecycle sweeps from cashing out seats
 * behind a live ServerTableEngine's back and triggering SEAT_NOT_ACTIVE).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({
  read: (_table: string, _ops: Array<[string, ...unknown[]]>): Promise<unknown> =>
    Promise.resolve({ data: [], error: null }),
  cashout: vi.fn(),
}));

vi.mock('./supabase.js', () => ({
  supabase: {
    from(table: string) {
      const ops: Array<[string, ...unknown[]]> = [];
      const builder: unknown = new Proxy(
        {},
        {
          get(_target, key) {
            if (key === 'then') {
              return (resolve: (x: unknown) => void, reject: (e: unknown) => void) =>
                io.read(table, ops).then(resolve, reject);
            }
            return (...args: unknown[]) => {
              ops.push([String(key), ...args]);
              return builder;
            };
          },
        }
      );
      return builder;
    },
  },
  atomicCashout: (...args: unknown[]) => io.cashout(...args),
}));

vi.mock('./errorReporter.js', () => ({
  reportError: vi.fn(),
}));

import { HorseLifecycleManager } from './HorseLifecycleManager.js';
import { setMaintenanceFrozen } from '../maintenance/freezeState.js';

const ACTIVE_TABLE = 'aaaaaaaa-0000-4000-8000-000000000091';
const ORPHAN_TABLE = 'bbbbbbbb-0000-4000-8000-000000000092';
const HORSE_A = '11111111-0000-4000-8000-000000000091';
const HORSE_B = '22222222-0000-4000-8000-000000000092';
const OCC_A = 'eeeeeeee-0000-4000-8000-000000000091';
const OCC_B = 'ffffffff-0000-4000-8000-000000000092';

beforeEach(() => {
  setMaintenanceFrozen(false);
  io.cashout.mockReset();
  io.cashout.mockResolvedValue(100);
});

afterEach(() => {
  setMaintenanceFrozen(false);
});

describe('HorseLifecycleManager active-engine cashout guard', () => {
  it('forceResetHorse refuses to cash out a horse seated at a table owned by a live engine, while resetting orphans normally', async () => {
    const activeTables = new Set([ACTIVE_TABLE]);
    const manager = new HorseLifecycleManager({
      isTableEngineActive: (tableId) => activeTables.has(tableId),
    });

    io.read = async (table, ops) => {
      const eqUser = ops.find(([op, col]) => op === 'eq' && col === 'user_id')?.[2];
      if (table === 'table_seats') {
        if (eqUser === HORSE_A) {
          return {
            data: [
              {
                id: OCC_A,
                occupancy_id: OCC_A,
                table_id: ACTIVE_TABLE,
                seat_number: 1,
                stack: 100,
              },
            ],
            error: null,
          };
        }
        return {
          data: [
            { id: OCC_B, occupancy_id: OCC_B, table_id: ORPHAN_TABLE, seat_number: 2, stack: 100 },
          ],
          error: null,
        };
      }
      if (table === 'tables') {
        const inIds = (ops.find(([op, col]) => op === 'in' && col === 'id')?.[2] as string[]) ?? [];
        return {
          data: inIds.map((id) => ({ id, tournament_id: null, cluster_id: null })),
          error: null,
        };
      }
      return { data: [], error: null };
    };

    const forceReset = (
      manager as unknown as {
        forceResetHorse: (horseId: string, canContinue: () => boolean) => Promise<boolean>;
      }
    ).forceResetHorse.bind(manager);

    const activeRes = await forceReset(HORSE_A, () => true);
    expect(activeRes).toBe(false);
    expect(io.cashout).not.toHaveBeenCalled();

    const orphanRes = await forceReset(HORSE_B, () => true);
    expect(orphanRes).toBe(true);
    expect(io.cashout).toHaveBeenCalledTimes(1);
    expect(io.cashout).toHaveBeenCalledWith(HORSE_B, ORPHAN_TABLE, 2, { occupancyId: OCC_B });
  });

  it('cleanupStaleSeats skips seats on active engine-owned tables and still cashes out genuinely orphaned seats', async () => {
    const activeTables = new Set([ACTIVE_TABLE]);
    const manager = new HorseLifecycleManager({
      isTableEngineActive: (tableId) => activeTables.has(tableId),
    });

    io.read = async (table) => {
      if (table === 'table_seats') {
        return {
          data: [
            {
              id: OCC_A,
              occupancy_id: OCC_A,
              user_id: HORSE_A,
              table_id: ACTIVE_TABLE,
              seat_number: 1,
              stack: 150,
              joined_at: '2026-12-15T00:00:00Z',
            },
            {
              id: OCC_B,
              occupancy_id: OCC_B,
              user_id: HORSE_B,
              table_id: ORPHAN_TABLE,
              seat_number: 3,
              stack: 150,
              joined_at: '2026-12-15T00:00:00Z',
            },
          ],
          error: null,
        };
      }
      if (table === 'tables') {
        return {
          data: [
            { id: ACTIVE_TABLE, tournament_id: null, cluster_id: null },
            { id: ORPHAN_TABLE, tournament_id: null, cluster_id: null },
          ],
          error: null,
        };
      }
      if (table === 'hand_history') {
        return { data: null, error: null };
      }
      if (table === 'profiles') {
        return { data: { is_horse: false }, error: null };
      }
      return { data: [], error: null };
    };

    const cleanupStaleSeats = (
      manager as unknown as {
        cleanupStaleSeats: (canContinue: () => boolean) => Promise<void>;
      }
    ).cleanupStaleSeats.bind(manager);

    await cleanupStaleSeats(() => true);
    expect(io.cashout).toHaveBeenCalledTimes(1);
    expect(io.cashout).toHaveBeenCalledWith(
      HORSE_B,
      ORPHAN_TABLE,
      3,
      expect.objectContaining({ occupancyId: OCC_B })
    );
  });

  it('forceResetHorse refuses cluster/Lightning seats and re-checks isTableEngineActive mid-loop (TOCTOU closure)', async () => {
    const CLUSTER_TABLE = 'cccccccc-0000-4000-8000-000000000093';
    const activeTables = new Set<string>();
    const manager = new HorseLifecycleManager({
      isTableEngineActive: (tableId) => activeTables.has(tableId),
    });

    const forceReset = (
      manager as unknown as {
        forceResetHorse: (horseId: string, canContinue: () => boolean) => Promise<boolean>;
      }
    ).forceResetHorse.bind(manager);

    // 1. Cluster/Lightning seat must be refused even when no engine is currently active
    io.read = async (table) => {
      if (table === 'table_seats') {
        return {
          data: [
            {
              id: OCC_A,
              occupancy_id: OCC_A,
              table_id: CLUSTER_TABLE,
              seat_number: 1,
              stack: 100,
            },
          ],
          error: null,
        };
      }
      if (table === 'tables') {
        return {
          data: [{ id: CLUSTER_TABLE, tournament_id: null, cluster_id: 'cluster-1' }],
          error: null,
        };
      }
      return { data: [], error: null };
    };
    expect(await forceReset(HORSE_A, () => true)).toBe(false);
    expect(io.cashout).not.toHaveBeenCalled();

    // 2. Engine spins up for seat 2 while seat 1 is cashing out -> stops before cashing out seat 2
    io.read = async (table) => {
      if (table === 'table_seats') {
        return {
          data: [
            { id: OCC_A, occupancy_id: OCC_A, table_id: ORPHAN_TABLE, seat_number: 1, stack: 100 },
            { id: OCC_B, occupancy_id: OCC_B, table_id: ACTIVE_TABLE, seat_number: 2, stack: 100 },
          ],
          error: null,
        };
      }
      if (table === 'tables') {
        return {
          data: [
            { id: ORPHAN_TABLE, tournament_id: null, cluster_id: null },
            { id: ACTIVE_TABLE, tournament_id: null, cluster_id: null },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    };
    io.cashout.mockImplementationOnce(async () => {
      activeTables.add(ACTIVE_TABLE);
      return 100;
    });
    expect(await forceReset(HORSE_A, () => true)).toBe(false);
    expect(io.cashout).toHaveBeenCalledTimes(1);
    expect(io.cashout).toHaveBeenCalledWith(HORSE_A, ORPHAN_TABLE, 1, { occupancyId: OCC_A });
  });

  it('cleanupStaleSeats fails closed on hand_history read error and re-checks isTableEngineActive after awaiting hand_history', async () => {
    const activeTables = new Set<string>();
    const manager = new HorseLifecycleManager({
      isTableEngineActive: (tableId) => activeTables.has(tableId),
    });
    const cleanupStaleSeats = (
      manager as unknown as {
        cleanupStaleSeats: (canContinue: () => boolean) => Promise<void>;
      }
    ).cleanupStaleSeats.bind(manager);

    io.read = async (table, ops) => {
      if (table === 'table_seats') {
        return {
          data: [
            {
              id: OCC_A,
              occupancy_id: OCC_A,
              user_id: HORSE_A,
              table_id: ORPHAN_TABLE,
              seat_number: 1,
              stack: 100,
              joined_at: '2026-12-15T00:00:00Z',
            },
            {
              id: OCC_B,
              occupancy_id: OCC_B,
              user_id: HORSE_B,
              table_id: ACTIVE_TABLE,
              seat_number: 2,
              stack: 100,
              joined_at: '2026-12-15T00:00:00Z',
            },
          ],
          error: null,
        };
      }
      if (table === 'tables') {
        return {
          data: [
            { id: ORPHAN_TABLE, tournament_id: null, cluster_id: null },
            { id: ACTIVE_TABLE, tournament_id: null, cluster_id: null },
          ],
          error: null,
        };
      }
      if (table === 'hand_history') {
        const tableEq = ops.find(([op, col]) => op === 'eq' && col === 'table_id')?.[2];
        if (tableEq === ORPHAN_TABLE) {
          // Simulate DB read error -> must fail closed and skip cashout
          return { data: null, error: { message: 'statement timeout' } };
        }
        // Simulate engine becoming active while awaiting hand_history -> must skip cashout
        activeTables.add(ACTIVE_TABLE);
        return { data: null, error: null };
      }
      return { data: [], error: null };
    };

    await cleanupStaleSeats(() => true);
    expect(io.cashout).not.toHaveBeenCalled();
  });
});
