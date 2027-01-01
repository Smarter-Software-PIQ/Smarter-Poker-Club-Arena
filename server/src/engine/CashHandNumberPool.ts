import { supabase } from '../services/supabase.js';
import { runWithEventDbPriority } from '../services/supabase/eventDatabaseBulkhead.js';

/**
 * Process-wide global hand number pool for Cash and Lightning tables.
 *
 * Why process-wide (and NOT per-table):
 *   A per-table block would let table A hold 1,000,100..1,000,199 while table B
 *   deals 1,000,200, breaking global deal-order monotonicity across tables.
 *   A single process-wide queue backed by `fn_f06_allocate_hand_numbers_batch`
 *   hands out N, N+1, N+2 in exact deal order across every table in the engine
 *   while eliminating per-hand network RTT (120-730 ms) and global sequence
 *   lock contention on `fn_next_hand_number`.
 */
export interface CashHandNumberPoolOptions {
  batchSize?: number;
  lowWaterMark?: number;
  maxAgeMs?: number;
  rpc?: typeof supabase.rpc;
  now?: () => number;
  forceEnableForTest?: boolean;
}

interface PoolEntry {
  value: number;
  fetchedAt: number;
}

const DEFAULT_BATCH_SIZE = 32;
const DEFAULT_LOW_WATER_MARK = 12;
const DEFAULT_MAX_AGE_MS = 60_000;
const MIN_GLOBAL_HAND_NUMBER = 1_000_000;

function isMissingBatchRpcError(err: unknown): boolean {
  const e = err as { code?: string; message?: string; details?: string } | null;
  const code = String(e?.code ?? '');
  const msg = `${e?.message ?? ''} ${e?.details ?? ''}`.toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('could not find the function') ||
    (msg.includes('fn_f06_allocate_hand_numbers_batch') && msg.includes('does not exist'))
  );
}

export class CashHandNumberPool {
  private readonly batchSize: number;
  private readonly lowWaterMark: number;
  private readonly maxAgeMs: number;
  private readonly rpcOverride?: typeof supabase.rpc;
  private readonly now: () => number;
  private readonly forceEnableForTest: boolean;

  private queue: PoolEntry[] = [];
  private inFlight: Promise<void> | null = null;
  private batchRpcUnavailable = false;
  private lastIssued = 0;

  constructor(opts: CashHandNumberPoolOptions = {}) {
    this.batchSize = Math.min(64, Math.max(1, Math.floor(opts.batchSize ?? DEFAULT_BATCH_SIZE)));
    this.lowWaterMark = Math.min(
      this.batchSize - 1,
      Math.max(0, Math.floor(opts.lowWaterMark ?? DEFAULT_LOW_WATER_MARK))
    );
    this.maxAgeMs = Math.max(1_000, Math.floor(opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS));
    this.rpcOverride = opts.rpc;
    this.now = opts.now ?? (() => Date.now());
    this.forceEnableForTest = opts.forceEnableForTest === true;
  }

  canUseBatchRpc(): boolean {
    if (this.batchRpcUnavailable) return false;
    if (this.forceEnableForTest || this.rpcOverride) return true;
    const rpcFn = supabase.rpc as unknown as { mock?: unknown };
    return rpcFn?.mock === undefined;
  }

  size(): number {
    this.pruneExpired();
    return this.queue.length;
  }

  reset(): void {
    this.queue = [];
    this.inFlight = null;
    this.batchRpcUnavailable = false;
    this.lastIssued = 0;
  }

  private pruneExpired(): void {
    const cutoff = this.now() - this.maxAgeMs;
    while (this.queue.length > 0 && this.queue[0]!.fetchedAt < cutoff) {
      this.queue.shift();
    }
  }

  private popFresh(): number | null {
    this.pruneExpired();
    while (this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (next.value > this.lastIssued) {
        this.lastIssued = next.value;
        return next.value;
      }
    }
    return null;
  }

  private triggerBackgroundRefillIfNeeded(): void {
    if (!this.canUseBatchRpc()) return;
    if (this.inFlight !== null) return;
    if (this.lowWaterMark <= 0 || this.queue.length > this.lowWaterMark) return;
    void this.refill().catch(() => {
      // Background refill failure is non-fatal; the next caller refills or falls back.
    });
  }

  private async refill(): Promise<void> {
    if (this.inFlight !== null) {
      await this.inFlight;
      return;
    }
    const callRpc = this.rpcOverride ?? supabase.rpc.bind(supabase);
    const floor = Math.max(MIN_GLOBAL_HAND_NUMBER, this.lastIssued + 1);
    const task = (async () => {
      const { data, error } = await runWithEventDbPriority('high', async () =>
        callRpc('fn_f06_allocate_hand_numbers_batch', {
          p_floor: String(floor),
          p_count: this.batchSize,
        })
      );
      if (error) {
        if (isMissingBatchRpcError(error)) {
          this.batchRpcUnavailable = true;
          return;
        }
        throw error;
      }
      if (!Array.isArray(data) || data.length === 0) {
        throw new Error('cash_hand_number_batch_empty');
      }
      const fetchedAt = this.now();
      const parsed: PoolEntry[] = [];
      let prev = floor - 1;
      for (const item of data) {
        const str = typeof item === 'bigint' ? item.toString() : String(item ?? '');
        if (!/^[1-9][0-9]{0,18}$/.test(str)) {
          throw new Error('cash_hand_number_batch_invalid');
        }
        const value = Number(str);
        if (!Number.isSafeInteger(value) || value < MIN_GLOBAL_HAND_NUMBER || value <= prev) {
          throw new Error('cash_hand_number_batch_non_monotonic');
        }
        prev = value;
        parsed.push({ value, fetchedAt });
      }
      this.pruneExpired();
      const combined = [...this.queue, ...parsed].sort((a, b) => a.value - b.value);
      this.queue = combined.filter(
        (entry, idx) => idx === 0 || entry.value !== combined[idx - 1]!.value
      );
    })();
    this.inFlight = task;
    try {
      await task;
    } finally {
      if (this.inFlight === task) this.inFlight = null;
    }
  }

  /**
   * Allocate the next strictly monotonic global hand number.
   * Returns `null` when batch RPC pooling is disabled or unavailable so the
   * caller falls back to `fn_next_hand_number`.
   */
  async allocate(): Promise<number | null> {
    if (!this.canUseBatchRpc()) return null;
    const immediate = this.popFresh();
    if (immediate !== null) {
      this.triggerBackgroundRefillIfNeeded();
      return immediate;
    }
    await this.refill();
    if (this.batchRpcUnavailable) return null;
    const afterRefill = this.popFresh();
    if (afterRefill !== null) {
      this.triggerBackgroundRefillIfNeeded();
      return afterRefill;
    }
    return null;
  }
}

export const sharedCashHandNumberPool = new CashHandNumberPool();

export function allocatePooledCashHandNumber(): Promise<number | null> {
  return sharedCashHandNumberPool.allocate();
}
