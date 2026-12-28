import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAdaptiveRefreshLoop } from './AdaptiveRefreshLoop.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('createAdaptiveRefreshLoop', () => {
  it('retries a failed boot load promptly and returns to the slow cadence after success', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0) });
    const load = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, count: 0 })
      .mockResolvedValueOnce({ ok: true, count: 240 });
    const loop = createAdaptiveRefreshLoop({
      load,
      refreshMs: 60 * 60_000,
      retryMs: 30_000,
      maxRetryMs: 5 * 60_000,
    });

    await expect(loop.runNow()).resolves.toEqual({ ok: false, count: 0 });
    loop.start();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(load).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(10 * 30_000);
    expect(load).toHaveBeenCalledTimes(2);
    loop.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an empty store is tried on every tick; once it holds rows a failure backs off again', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 28, 12, 0, 0) });
    let rows = 0;
    let ok = false;
    const at: number[] = [];
    const start = Date.now();
    const load = vi.fn(async () => {
      at.push((Date.now() - start) / 1000);
      if (ok) rows = 240;
      return { ok, count: rows };
    });
    const loop = createAdaptiveRefreshLoop({
      load,
      refreshMs: 60 * 60_000,
      retryMs: 30_000,
      maxRetryMs: 5 * 60_000,
      whileEmpty: { storeIsEmpty: () => rows === 0, retryMs: 30_000, maxRetryMs: 30_000 },
    });
    await loop.runNow();
    loop.start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(at).toEqual([0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300]);
    // it loads, then the hourly refresh fails: the store has rows, so 30 s, 60 s, 120 s, 240 s, then 300 s apart
    ok = true;
    await vi.advanceTimersByTimeAsync(30_000);
    ok = false;
    at.length = 0;
    await vi.advanceTimersByTimeAsync(60 * 60_000 + 20 * 60_000);
    const gaps = at.slice(1).map((t, i) => t - at[i]);
    expect(gaps.slice(0, 6)).toEqual([30, 60, 120, 240, 300, 300]);
    loop.stop();
  });

  it('an empty large store waits 60 s after a failed boot, doubling to 5 minutes, also when a load takes 5 s', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 28, 12, 0, 0) });
    const start = Date.now();
    const at: number[] = [];
    const loop = createAdaptiveRefreshLoop({
      load: async () => {
        at.push((Date.now() - start) / 1000);
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        return { ok: false };
      },
      refreshMs: 6 * 60 * 60_000,
      retryMs: 30_000,
      maxRetryMs: 5 * 60_000,
      whileEmpty: { storeIsEmpty: () => true, retryMs: 60_000, maxRetryMs: 5 * 60_000 },
    });
    const boot = loop.runBoot({ delaysMs: [0, 0, 0], sleep: async () => {} });
    await vi.advanceTimersByTimeAsync(20_000);
    await boot;
    expect(at).toEqual([0, 5, 10, 15]);
    at.length = 0;
    loop.start(); // at 20 s: its ticks fall at 50, 80, 110 ...
    await vi.advanceTimersByTimeAsync(21 * 60_000);
    expect(at[0]).toBe(80);
    expect(at.slice(1).map((t, i) => t - at[i])).toEqual([120, 240, 300, 300]);
    loop.stop();
  });

  it('does not overlap a slow recovery attempt', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0) });
    let finish: ((result: { ok: boolean }) => void) | undefined;
    const load = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          finish = resolve;
        })
    );
    const loop = createAdaptiveRefreshLoop({
      load,
      refreshMs: 60_000,
      retryMs: 10_000,
      maxRetryMs: 30_000,
    });

    loop.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(load).toHaveBeenCalledTimes(1);

    finish?.({ ok: true });
    await vi.runAllTicks();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(load).toHaveBeenCalledTimes(1);
    loop.stop();
  });

  it('backs off repeated failures without waiting for the normal refresh period', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0) });
    const load = vi
      .fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true });
    const loop = createAdaptiveRefreshLoop({
      load,
      refreshMs: 60 * 60_000,
      retryMs: 30_000,
      maxRetryMs: 5 * 60_000,
    });

    await loop.runNow();
    loop.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(load).toHaveBeenCalledTimes(3);
    loop.stop();
  });

  it('deduplicates concurrent direct loads and retries rejected attempts', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0) });
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('PGRST002'))
      .mockResolvedValueOnce({ ok: true });
    const loop = createAdaptiveRefreshLoop({
      load,
      refreshMs: 60_000,
      retryMs: 10_000,
      maxRetryMs: 30_000,
    });

    const first = loop.runNow();
    const duplicate = loop.runNow();
    expect(first).toBe(duplicate);
    await expect(first).rejects.toThrow('PGRST002');

    loop.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(load).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it('rejects invalid timing contracts', () => {
    const load = async () => ({ ok: true });
    expect(() =>
      createAdaptiveRefreshLoop({ load, refreshMs: 0, retryMs: 1, maxRetryMs: 1 })
    ).toThrow('adaptive_refresh_invalid_refresh_ms');
    expect(() =>
      createAdaptiveRefreshLoop({
        load,
        refreshMs: 1_000,
        retryMs: 2_000,
        maxRetryMs: 2_000,
      })
    ).toThrow('adaptive_refresh_invalid_retry_ms');
    expect(() =>
      createAdaptiveRefreshLoop({
        load,
        refreshMs: 10_000,
        retryMs: 1_000,
        maxRetryMs: 500,
      })
    ).toThrow('adaptive_refresh_invalid_max_retry_ms');
  });
});
