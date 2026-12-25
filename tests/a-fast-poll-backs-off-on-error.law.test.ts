// LAW (2026-12-21): a read that asks faster than every two seconds does not
// keep that pace while the answer is an ERROR.
//
// Three reads are fast on purpose: the Crash round's clock read (320 ms), the
// queued cash-out watcher (1 s) and the Mystery chest offer (700 ms). Each
// asked again at the same pace after an error, so a database that was
// refusing or timing out was asked about three times a second per open round
// for as long as it stayed down, with an error report per failure.
//
// The pace of an ANSWERED read is the game's own clock and must not change;
// only the wait after an error grows, and the first answer resets it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ERROR_BACKOFF_MAX_MS, errorRetryDelayMs } from '../src/lib/errorBackoff';

vi.mock('../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/core/MasterBus', () => ({ masterBus: { emit: vi.fn() } }));

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('errorRetryDelayMs', () => {
  it('keeps the normal pace while reads answer', () => {
    expect(errorRetryDelayMs(320, 0)).toBe(320);
    expect(errorRetryDelayMs(2000, 0)).toBe(2000);
  });

  it('doubles per consecutive error up to the ceiling and never goes under the pace', () => {
    expect([1, 2, 3, 4, 5, 50].map((n) => errorRetryDelayMs(320, n))).toEqual([
      640, 1280, 2560, 5000, 5000, 5000,
    ]);
    expect(errorRetryDelayMs(1000, 3, 15_000)).toBe(8000);
    expect(errorRetryDelayMs(3000, 9, 15_000)).toBe(15_000);
    // A pace already slower than the ceiling is never shortened by an error.
    expect(errorRetryDelayMs(8000, 2, ERROR_BACKOFF_MAX_MS)).toBe(8000);
  });

  it('a minute of errors at the Crash pace is a handful of asks, not 180', () => {
    let at = 0;
    let asks = 0;
    for (let errors = 1; at < 60_000; errors++) {
      asks += 1;
      at += errorRetryDelayMs(320, errors);
    }
    expect(asks).toBeLessThanOrEqual(16);
  });
});

describe('the queued cash-out watcher', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
  });
  afterEach(async () => {
    const watcher = await import('../src/services/queuedCashoutWatcher');
    watcher.__resetQueuedCashoutsForTests();
    watcher.__setSeatExitReaderForTests(null);
    vi.useRealTimers();
  });

  it('asks once a second while the read answers, and waits longer after each failed read', async () => {
    const watcher = await import('../src/services/queuedCashoutWatcher');
    const asked: number[] = [];
    let failing = false;
    const started = Date.now();
    watcher.__setSeatExitReaderForTests(async () => {
      asked.push(Date.now() - started);
      if (failing) return null;
      return { left: false };
    });
    watcher.watchQueuedCashout('table-1', 'user-1', 'occ-1');

    // Answered reads: the pace is the watcher's own, one a second.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(asked).toEqual([1000, 2000, 3000]);

    // The read starts failing: 30 seconds used to be 30 asks.
    failing = true;
    asked.length = 0;
    await vi.advanceTimersByTimeAsync(30_000);
    const gaps = asked.map((at, i) => at - (i === 0 ? 3000 : asked[i - 1]));
    expect(gaps).toEqual([1000, 2000, 4000, 8000, 15_000]);
    expect(gaps.every((gap) => gap <= watcher.ERROR_RETRY_MAX_MS)).toBe(true);

    // The first answer puts it back on its own pace.
    failing = false;
    asked.length = 0;
    await vi.advanceTimersByTimeAsync(15_000 + 2_000);
    const after = asked.map((at, i) => (i === 0 ? 0 : at - asked[i - 1])).slice(1);
    expect(after.slice(0, 2)).toEqual([1000, 1000]);
  });

  it('a read that throws is a failed read too', async () => {
    const watcher = await import('../src/services/queuedCashoutWatcher');
    let asks = 0;
    watcher.__setSeatExitReaderForTests(async () => {
      asks += 1;
      throw new Error('network');
    });
    watcher.watchQueuedCashout('table-2', 'user-2', 'occ-2');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asks).toBeLessThanOrEqual(5);
  });
});

describe('wiring', () => {
  it('the Crash clock read waits by the number of failed asks and resets on an answer', () => {
    const page = read('src/pages/DiamondCrashPage.tsx');
    expect(page).toMatch(/errorRetryDelayMs\(onBreak \? BREAK_POLL_MS : POLL_MS, failedAsks\)/);
    expect(page).toMatch(/failedAsks \+= 1;\s+markChecking\(\);/);
    expect(page).toMatch(/Belongs To A Different Round'\);\s+failedAsks = 0;/);
    // The game's own pace is not changed.
    expect(page).toMatch(/const POLL_MS = 320;/);
    expect(page).toMatch(/const BREAK_POLL_MS = 2000;/);
    expect(page).not.toMatch(/setTimeout\(tick, onBreak \? BREAK_POLL_MS : POLL_MS\)/);
  });

  it('the chest offer read skips ticks inside the wait a failed read earned', () => {
    const page = read('src/pages/TablePage.tsx');
    expect(page).toMatch(/const CHEST_OFFER_POLL_MS = 700;/);
    expect(page).toMatch(/if \(Date\.now\(\) < notBefore\) return;/);
    expect(page).toMatch(/errorRetryDelayMs\(CHEST_OFFER_POLL_MS, failedReads\)/);
    expect(page).toMatch(/if \(error\) return false;/);
    expect(page).toMatch(/if \(tries >= 20\) clearInterval\(id\);/);
  });

  it('the cash-out watcher keeps its own pace constants', () => {
    const source = read('src/services/queuedCashoutWatcher.ts');
    expect(source).toMatch(/const FAST_POLL_MS = 1_000;/);
    expect(source).toMatch(/const SLOW_POLL_MS = 3_000;/);
    expect(source).toMatch(/errorRetryDelayMs\(pace, watch\.failedReads, ERROR_RETRY_MAX_MS\)/);
  });
});
