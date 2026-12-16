/**
 * Unit tests for Wave 7A client-side between-hand latency RUM (`src/utils/handGapRum.ts`).
 * Covers nearest-rank percentiles, 4 buckets, 200-sample circular ring cap,
 * double-rAF card-paint measurement, break/idle/hidden exclusions, read-only
 * `window.__caHandGapRum`, and 5-minute / >=10-sample privacy-safe piggyback.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  HAND_GAP_MAX_MS,
  HAND_GAP_PIGGYBACK_INTERVAL_MS,
  HAND_GAP_PIGGYBACK_MIN_SAMPLES,
  HAND_GAP_RING_CAPACITY,
  consumeRumPiggyback,
  getHandGapRumSnapshot,
  markHandComplete,
  markHandStarted,
  markHeroCardsPainted,
  resetHandGapRum,
} from '../../src/utils/handGapRum';

function setVisibilityState(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
}

function setViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
}

describe('handGapRum', () => {
  let nowMs = 1_000;
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextRafId = 1;
  let perfSpy: ReturnType<typeof vi.spyOn>;
  let rafSpy: ReturnType<typeof vi.spyOn>;

  function flushOneRafFrame(advanceMs = 16): void {
    nowMs += advanceMs;
    const batch = rafQueue.splice(0, rafQueue.length);
    for (const item of batch) {
      item.cb(nowMs);
    }
  }

  beforeEach(() => {
    nowMs = 1_000;
    rafQueue = [];
    nextRafId = 1;
    setVisibilityState('visible');
    setViewportWidth(1280);
    resetHandGapRum();

    perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
  });

  afterEach(() => {
    perfSpy.mockRestore();
    rafSpy.mockRestore();
    setVisibilityState('visible');
    setViewportWidth(1280);
    resetHandGapRum();
  });

  it('computes exact nearest-rank p50, p95, p99, and max across samples', () => {
    // Feed 100 gaps: 100ms, 200ms, ..., 10000ms (all <= 30_000ms).
    for (let i = 1; i <= 100; i += 1) {
      markHandComplete('tbl-p', i * 2 - 1, { isTournament: false, isVisible: true });
      nowMs += i * 100;
      markHandStarted('tbl-p', i * 2, { isTournament: false, isVisible: true });
    }

    const snap = getHandGapRumSnapshot();
    expect(snap['cash:desktop'].completeToStart).toEqual({
      count: 100,
      p50: 5_000,
      p95: 9_500,
      p99: 9_900,
      max: 10_000,
    });
    expect(snap['cash:mobile'].completeToStart.count).toBe(0);
    expect(snap['cash:mobile'].completeToStart.p50).toBeNull();
  });

  it('routes samples into all 4 fixed buckets (cash/tournament x mobile/desktop)', () => {
    // 1. cash:desktop
    setViewportWidth(1440);
    markHandComplete('t-cd', 1, { isTournament: false, isVisible: true });
    nowMs += 400;
    markHandStarted('t-cd', 2, { isTournament: false, isVisible: true });

    // 2. cash:mobile
    setViewportWidth(390);
    markHandComplete('t-cm', 1, { isTournament: false, isVisible: true });
    nowMs += 600;
    markHandStarted('t-cm', 2, { isTournament: false, isVisible: true });

    // 3. tournament:mobile
    setViewportWidth(414);
    markHandComplete('t-tm', 1, { isTournament: true, isVisible: true });
    nowMs += 800;
    markHandStarted('t-tm', 2, { isTournament: true, isVisible: true });

    // 4. tournament:desktop
    setViewportWidth(1280);
    markHandComplete('t-td', 1, { isTournament: true, isVisible: true });
    nowMs += 1_000;
    markHandStarted('t-td', 2, { isTournament: true, isVisible: true });

    const snap = getHandGapRumSnapshot();
    expect(Object.keys(snap).sort()).toEqual([
      'cash:desktop',
      'cash:mobile',
      'tournament:desktop',
      'tournament:mobile',
    ]);
    expect(snap['cash:desktop'].completeToStart.p50).toBe(400);
    expect(snap['cash:mobile'].completeToStart.p50).toBe(600);
    expect(snap['tournament:mobile'].completeToStart.p50).toBe(800);
    expect(snap['tournament:desktop'].completeToStart.p50).toBe(1_000);
  });

  it('caps each bucket ring buffer at 200 samples and evicts oldest samples', () => {
    expect(HAND_GAP_RING_CAPACITY).toBe(200);
    // Push 250 samples: 100..25000ms (step 100). Last 200 should be 5100..25000ms.
    for (let i = 1; i <= 250; i += 1) {
      markHandComplete('tbl-cap', i * 2 - 1, { isTournament: false, isVisible: true });
      nowMs += i * 100;
      markHandStarted('tbl-cap', i * 2, { isTournament: false, isVisible: true });
    }

    const stats = getHandGapRumSnapshot()['cash:desktop'].completeToStart;
    expect(stats.count).toBe(200);
    // 200 elements: 5100, 5200, ..., 25000 -> nearest-rank p50 is element #100 = 15000
    expect(stats.p50).toBe(15_000);
    expect(stats.p95).toBe(24_000);
    expect(stats.p99).toBe(24_800);
    expect(stats.max).toBe(25_000);
  });

  it('measures completeToCardsPainted and startToCardsPainted only after double requestAnimationFrame', () => {
    markHandComplete('tbl-raf', 10, { isTournament: false, isVisible: true });
    nowMs += 500;
    markHandStarted('tbl-raf', 11, { isTournament: false, isVisible: true });
    nowMs += 20;
    markHeroCardsPainted('tbl-raf', 11);

    // Neither painted metric commits synchronously or after only 1 rAF.
    expect(getHandGapRumSnapshot()['cash:desktop'].completeToCardsPainted.count).toBe(0);
    expect(getHandGapRumSnapshot()['cash:desktop'].startToCardsPainted.count).toBe(0);

    flushOneRafFrame(16);
    expect(getHandGapRumSnapshot()['cash:desktop'].completeToCardsPainted.count).toBe(0);
    expect(getHandGapRumSnapshot()['cash:desktop'].startToCardsPainted.count).toBe(0);

    // Second rAF confirms actual post-layout paint.
    flushOneRafFrame(16);
    const bucket = getHandGapRumSnapshot()['cash:desktop'];
    expect(bucket.completeToStart.p50).toBe(500);
    expect(bucket.startToCardsPainted.p50).toBe(52); // 20 + 16 + 16
    expect(bucket.completeToCardsPainted.p50).toBe(552); // 500 + 20 + 16 + 16

    // Duplicate markHeroCardsPainted for the same hand is a no-op.
    markHeroCardsPainted('tbl-raf', 11);
    flushOneRafFrame(16);
    flushOneRafFrame(16);
    expect(getHandGapRumSnapshot()['cash:desktop'].completeToCardsPainted.count).toBe(1);
  });

  it('dedupes per (tableId, handNumber) and ignores non-increasing hand numbers', () => {
    markHandComplete('tbl-dedupe', 5, { isTournament: false, isVisible: true });
    nowMs += 300;
    // Duplicate HAND_COMPLETE for hand 5 must NOT overwrite the original timestamp.
    markHandComplete('tbl-dedupe', 5, { isTournament: false, isVisible: true });
    nowMs += 200;
    // Out-of-order / same hand number must be ignored.
    markHandStarted('tbl-dedupe', 5, { isTournament: false, isVisible: true });
    expect(getHandGapRumSnapshot()['cash:desktop'].completeToStart.count).toBe(0);

    // Next hand records full 500ms from first HAND_COMPLETE.
    markHandStarted('tbl-dedupe', 6, { isTournament: false, isVisible: true });
    // Duplicate HAND_STARTED for hand 6 is ignored.
    nowMs += 400;
    markHandStarted('tbl-dedupe', 6, { isTournament: false, isVisible: true });

    const stats = getHandGapRumSnapshot()['cash:desktop'].completeToStart;
    expect(stats.count).toBe(1);
    expect(stats.p50).toBe(500);
  });

  it('excludes gapMs <= 0, gapMs > 30_000, !isVisible, and hidden-tab transitions', () => {
    // 1. gapMs === 0
    markHandComplete('t-zero', 1, { isTournament: false, isVisible: true });
    markHandStarted('t-zero', 2, { isTournament: false, isVisible: true });

    // 2. gapMs > 30_000 (break / idle pause)
    markHandComplete('t-break', 1, { isTournament: false, isVisible: true });
    nowMs += HAND_GAP_MAX_MS + 1;
    markHandStarted('t-break', 2, { isTournament: false, isVisible: true });

    // 3. !isVisible on complete
    markHandComplete('t-invis-c', 1, { isTournament: false, isVisible: false });
    nowMs += 500;
    markHandStarted('t-invis-c', 2, { isTournament: false, isVisible: true });

    // 4. !isVisible on start
    markHandComplete('t-invis-s', 1, { isTournament: false, isVisible: true });
    nowMs += 500;
    markHandStarted('t-invis-s', 2, { isTournament: false, isVisible: false });

    // 5. document hidden mid-transition (visible -> hidden -> visible before start)
    markHandComplete('t-mid-hide', 1, { isTournament: false, isVisible: true });
    nowMs += 200;
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    nowMs += 200;
    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    nowMs += 200;
    markHandStarted('t-mid-hide', 2, { isTournament: false, isVisible: true });

    // 6. document hidden while double-rAF card paint is in flight
    markHandComplete('t-raf-hide', 1, { isTournament: false, isVisible: true });
    nowMs += 400;
    markHandStarted('t-raf-hide', 2, { isTournament: false, isVisible: true });
    markHeroCardsPainted('t-raf-hide', 2);
    flushOneRafFrame(16);
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    flushOneRafFrame(16);
    setVisibilityState('visible');

    const bucket = getHandGapRumSnapshot()['cash:desktop'];
    // Only t-raf-hide's completeToStart (400ms, before tab hid) should be recorded.
    expect(bucket.completeToStart.count).toBe(1);
    expect(bucket.completeToStart.p50).toBe(400);
    // Its card-paint commit was tainted by hiding before the second rAF.
    expect(bucket.completeToCardsPainted.count).toBe(0);
    expect(bucket.startToCardsPainted.count).toBe(0);
  });

  it('exposes a read-only window.__caHandGapRum diagnostic bridge', () => {
    markHandComplete('t-win', 1, { isTournament: false, isVisible: true });
    nowMs += 350;
    markHandStarted('t-win', 2, { isTournament: false, isVisible: true });

    const api = window.__caHandGapRum;
    expect(api).toBeDefined();
    expect(Object.isFrozen(api)).toBe(true);
    const desc = Object.getOwnPropertyDescriptor(window, '__caHandGapRum');
    expect(desc?.writable).toBe(false);

    expect(api?.snapshot()['cash:desktop'].completeToStart.count).toBe(1);
    api?.reset();
    expect(api?.snapshot()['cash:desktop'].completeToStart.count).toBe(0);
  });

  it('enforces >=10 sample threshold, 5-minute cooldown, and zero PII on consumeRumPiggyback', () => {
    expect(HAND_GAP_PIGGYBACK_MIN_SAMPLES).toBe(10);
    expect(HAND_GAP_PIGGYBACK_INTERVAL_MS).toBe(5 * 60 * 1000);

    const sensitiveTableId = 'table-secret-uuid-987654321-user-alice-AsKh';

    // 9 samples -> below threshold -> undefined
    for (let i = 1; i <= 9; i += 1) {
      markHandComplete(sensitiveTableId, i * 2 - 1, { isTournament: false, isVisible: true });
      nowMs += 400.4 + i;
      markHandStarted(sensitiveTableId, i * 2, { isTournament: false, isVisible: true });
    }
    expect(consumeRumPiggyback()).toBeUndefined();

    // 10th sample -> flushes compact integer-only report
    markHandComplete(sensitiveTableId, 19, { isTournament: false, isVisible: true });
    nowMs += 410.6;
    markHandStarted(sensitiveTableId, 20, { isTournament: false, isVisible: true });

    const firstReport = consumeRumPiggyback();
    expect(firstReport).toBeDefined();
    expect(firstReport?.v).toBe(1);
    expect(firstReport?.b.cd).toEqual({
      n: 10,
      p50: 405,
      p95: 411,
      p99: 411,
    });
    expect(Number.isInteger(firstReport?.b.cd?.p50)).toBe(true);
    expect(Number.isInteger(firstReport?.b.cd?.p95)).toBe(true);
    expect(Number.isInteger(firstReport?.b.cd?.p99)).toBe(true);

    // Privacy check: serialized report contains zero tableId / userId / card tokens.
    const serialized = JSON.stringify(firstReport);
    expect(serialized).not.toContain(sensitiveTableId);
    expect(serialized).not.toContain('alice');
    expect(serialized).not.toContain('AsKh');
    expect(serialized).not.toContain('userId');
    expect(serialized).not.toContain('tableId');
    expect(Object.keys(firstReport ?? {})).toEqual(['v', 'b']);

    // Accumulate 10 more tournament:mobile samples within the 5-minute cooldown window.
    setViewportWidth(390);
    for (let i = 1; i <= 10; i += 1) {
      markHandComplete('t-mtt-cool', i * 2 - 1, { isTournament: true, isVisible: true });
      nowMs += 700;
      markHandStarted('t-mtt-cool', i * 2, { isTournament: true, isVisible: true });
    }
    // Still inside 5-minute window -> suppressed.
    expect(consumeRumPiggyback()).toBeUndefined();

    // Advance past 5-minute cooldown -> flushes new bucket only.
    nowMs += HAND_GAP_PIGGYBACK_INTERVAL_MS;
    const secondReport = consumeRumPiggyback();
    expect(secondReport).toEqual({
      v: 1,
      b: {
        tm: { n: 10, p50: 700, p95: 700, p99: 700 },
      },
    });
  });
});
