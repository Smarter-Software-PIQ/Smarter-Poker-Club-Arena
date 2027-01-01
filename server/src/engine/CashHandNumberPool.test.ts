import { describe, expect, it, vi } from 'vitest';
import { CashHandNumberPool } from './CashHandNumberPool.js';

describe('CashHandNumberPool', () => {
  it('allocates strictly monotonic global hand numbers from a single batch RPC without per-hand network round trips', async () => {
    const rpc = vi.fn(async (name: string, args: { p_floor: string; p_count: number }) => {
      expect(name).toBe('fn_f06_allocate_hand_numbers_batch');
      expect(args.p_floor).toBe('1000000');
      expect(args.p_count).toBe(4);
      return { data: ['1000001', '1000002', '1000003', '1000004'], error: null };
    });

    const pool = new CashHandNumberPool({
      batchSize: 4,
      lowWaterMark: 0,
      rpc: rpc as never,
      forceEnableForTest: true,
    });

    const got = [
      await pool.allocate(),
      await pool.allocate(),
      await pool.allocate(),
      await pool.allocate(),
    ];
    expect(got).toEqual([1000001, 1000002, 1000003, 1000004]);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent callers on an empty pool into a single batch RPC', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const rpc = vi.fn(async () => {
      await gate;
      return { data: ['2000001', '2000002', '2000003', '2000004'], error: null };
    });

    const pool = new CashHandNumberPool({
      batchSize: 4,
      lowWaterMark: 0,
      rpc: rpc as never,
      forceEnableForTest: true,
    });

    const p1 = pool.allocate();
    const p2 = pool.allocate();
    const p3 = pool.allocate();
    release();

    const got = await Promise.all([p1, p2, p3]);
    expect(got).toEqual([2000001, 2000002, 2000003]);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('proactively refills in the background at lowWaterMark so subsequent allocations stay 0ms', async () => {
    let call = 0;
    const rpc = vi.fn(async () => {
      call += 1;
      if (call === 1) return { data: ['3000001', '3000002', '3000003', '3000004'], error: null };
      return { data: ['3000005', '3000006', '3000007', '3000008'], error: null };
    });

    const pool = new CashHandNumberPool({
      batchSize: 4,
      lowWaterMark: 2,
      rpc: rpc as never,
      forceEnableForTest: true,
    });

    expect(await pool.allocate()).toBe(3000001);
    expect(rpc).toHaveBeenCalledTimes(1);
    // Remaining = 3 > lowWaterMark(2), no background refill yet.
    expect(await pool.allocate()).toBe(3000002);
    // Remaining = 2 <= lowWaterMark(2), triggers background refill!
    await new Promise((r) => setImmediate(r));
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(await pool.allocate()).toBe(3000003);
    expect(await pool.allocate()).toBe(3000004);
    expect(await pool.allocate()).toBe(3000005);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('discards expired entries past maxAgeMs and refills fresh', async () => {
    let nowMs = 1_000_000;
    let call = 0;
    const rpc = vi.fn(async () => {
      call += 1;
      if (call === 1) return { data: ['4000001', '4000002'], error: null };
      return { data: ['4000010', '4000011'], error: null };
    });

    const pool = new CashHandNumberPool({
      batchSize: 2,
      lowWaterMark: 0,
      maxAgeMs: 5_000,
      now: () => nowMs,
      rpc: rpc as never,
      forceEnableForTest: true,
    });

    expect(await pool.allocate()).toBe(4000001);
    nowMs += 6_000;
    expect(await pool.allocate()).toBe(4000010);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('falls back cleanly (returns null) when fn_f06_allocate_hand_numbers_batch is missing', async () => {
    const rpc = vi.fn(async () => ({
      data: null,
      error: {
        code: 'PGRST202',
        message: 'Could not find the function fn_f06_allocate_hand_numbers_batch',
      },
    }));

    const pool = new CashHandNumberPool({
      batchSize: 4,
      rpc: rpc as never,
      forceEnableForTest: true,
    });

    expect(await pool.allocate()).toBeNull();
    expect(await pool.allocate()).toBeNull();
    // Only tried once before marking unavailable.
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('rejects non-monotonic or unsafe integer responses fail-closed', async () => {
    const rpc = vi.fn(async () => ({
      data: ['5000002', '5000001'],
      error: null,
    }));

    const pool = new CashHandNumberPool({
      batchSize: 2,
      rpc: rpc as never,
      forceEnableForTest: true,
    });

    await expect(pool.allocate()).rejects.toThrow('cash_hand_number_batch_non_monotonic');
  });
});
