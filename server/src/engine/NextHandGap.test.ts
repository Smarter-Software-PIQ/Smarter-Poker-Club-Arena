import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 11, 18, 0, 0));
});

afterEach(() => {
  vi.restoreAllMocks();
});
import {
  isClusterHaltedSample,
  NEXT_HAND_GAP_SLACK_MS,
  NextHandGapRecorder,
} from './NextHandGap.js';
import {
  NEXT_HAND_GAP_TRACKED_PHASES,
  nextHandGapMs,
  observeNextHandGapMetrics,
} from '../observability/engineInstruments.js';

const sample = (
  gapMs: number,
  extra: Partial<Parameters<NextHandGapRecorder['record']>[0]> = {}
) => ({
  tableId: 't',
  gapMs,
  phases: { await_post_hand_tasks: Math.round(gapMs / 2), next_hand_rest: Math.round(gapMs / 2) },
  rebuyPaused: false,
  at: Date.now(),
  ...extra,
});

describe('NextHandGapRecorder', () => {
  it('reports nothing before it has a sample', () => {
    const r = new NextHandGapRecorder(2000);
    expect(r.snapshot()).toMatchObject({
      samples: 0,
      p50Ms: null,
      p90Ms: null,
      maxMs: null,
      over: 0,
      slowest: [],
      phaseP90Ms: {},
    });
  });

  it('p50, p90, max and the over count read the design number', () => {
    const r = new NextHandGapRecorder(2000);
    for (const g of [2000, 2050, 2100, 2200, 2300, 2400, 2600, 2700, 3000, 6000])
      r.record(sample(g));
    const s = r.snapshot();
    expect(s.samples).toBe(10);
    expect(s.p50Ms).toBe(2400);
    expect(s.p90Ms).toBe(6000);
    expect(s.maxMs).toBe(6000);
    // over = gaps beyond restMs + slack (2500): 2600, 2700, 3000, 6000
    expect(s.slackMs).toBe(NEXT_HAND_GAP_SLACK_MS);
    expect(s.over).toBe(4);
    expect(s.phaseP50Ms.await_post_hand_tasks).toBe(1200);
  });

  it('a gap that contained the rebuy pause is counted separately, never as over', () => {
    const r = new NextHandGapRecorder(2000);
    r.record(sample(2100));
    r.record(sample(7100, { rebuyPaused: true }));
    const s = r.snapshot();
    expect(s.samples).toBe(2);
    expect(s.withRebuyPause).toBe(1);
    expect(s.over).toBe(0);
    expect(s.maxMs).toBe(2100);
  });

  it('separates intentional cluster/Lightning halt dwell from live over-budget counts and maxMs (1e532243 Phase 5)', () => {
    const r = new NextHandGapRecorder(2000);
    r.record(sample(2050, { tableId: 'live' }));
    r.record(
      sample(634_301, {
        tableId: 'halted-recover',
        phases: { recover_busted_horses_halted: 632_000, next_hand_rest: 2000 },
      })
    );
    r.record(
      sample(180_000, {
        tableId: 'halted-cluster',
        phases: { cluster_dealing_halted: 178_000, next_hand_rest: 2000 },
      })
    );
    const s = r.snapshot();
    expect(s.samples).toBe(3);
    expect((s as any).withClusterHalt).toBe(2);
    expect(s.withRebuyPause).toBe(0);
    expect(s.over).toBe(0);
    expect(s.maxMs).toBe(2050);
    expect(s.slowest).toEqual([]);
  });

  it('forgets samples older than the window', () => {
    const r = new NextHandGapRecorder(2000);
    r.record(sample(2100, { at: Date.now() - 11 * 60_000 }));
    r.record(sample(2200));
    expect(r.snapshot().samples).toBe(1);
  });
});

describe('next-hand outlier diagnosis', () => {
  it('retains each slow hand phase breakdown rather than combining unrelated medians', () => {
    const r = new NextHandGapRecorder(2000);
    r.record(sample(2000, { tableId: 'fast', phases: { await_post_hand_tasks: 50 } }));
    r.record(
      sample(9000, { tableId: 'slow', phases: { await_post_hand_tasks: 7000, load_seats: 2000 } })
    );
    const s = r.snapshot();
    expect(s.slowest).toEqual([
      expect.objectContaining({
        tableId: 'slow',
        gapMs: 9000,
        phases: { await_post_hand_tasks: 7000, load_seats: 2000 },
      }),
    ]);
    expect(s.phaseP90Ms.await_post_hand_tasks).toBe(7000);
  });

  it('bounds the response to five recent over-budget non-rebuy hands in descending order', () => {
    const r = new NextHandGapRecorder(2000);
    const now = Date.now();
    for (let i = 0; i < 10; i++) r.record(sample(3000 + i * 100, { tableId: String(i), at: now }));
    r.record(sample(2500));
    r.record(sample(100_000, { tableId: 'rebuy', rebuyPaused: true }));
    r.record(sample(200_000, { tableId: 'old', at: now - 11 * 60_000 }));
    expect(r.snapshot(now).slowest.map((s) => s.tableId)).toEqual(['9', '8', '7', '6', '5']);
    expect(r.snapshot(now + 11 * 60_000).slowest).toEqual([]);
  });

  it('does not let a diagnostic consumer mutate the retained phase sample', () => {
    const r = new NextHandGapRecorder(2000);
    r.record(sample(3000));
    const first = r.snapshot();
    (first.slowest[0].phases as Record<string, number>).await_post_hand_tasks = 999999;
    expect(r.snapshot().slowest[0].phases.await_post_hand_tasks).toBe(1500);
  });

  it('splits p50, p95, over, and phase percentiles cleanly across cash and tournament modes', () => {
    const r = new NextHandGapRecorder(1500);
    r.record(sample(1600, { mode: 'cash', phases: { await_post_hand_tasks: 100 } }));
    r.record(sample(1700, { mode: 'cash', phases: { await_post_hand_tasks: 200 } }));
    r.record(sample(3200, { mode: 'tournament', phases: { await_post_hand_tasks: 1700 } }));
    r.record(sample(4500, { mode: 'tournament', phases: { await_post_hand_tasks: 3000 } }));
    const s = r.snapshot();
    expect(s.p95Ms).toBe(4500);
    expect(s.phaseP95Ms.await_post_hand_tasks).toBe(3000);
    expect(s.byMode.cash.samples).toBe(2);
    expect(s.byMode.cash.over).toBe(0);
    expect(s.byMode.cash.p95Ms).toBe(1700);
    expect(s.byMode.tournament.samples).toBe(2);
    expect(s.byMode.tournament.over).toBe(2);
    expect(s.byMode.tournament.p95Ms).toBe(4500);
    expect(s.byMode.tournament.phaseP95Ms.await_post_hand_tasks).toBe(3000);
  });

  it('excludes cluster-halted samples from Prometheus poker_next_hand_gap_ms even without explicit clusterHalted flag and tracks settlement_post_commit_obligations and allocate_hand_number (2026-12-15 Wave 3B)', () => {
    expect(NEXT_HAND_GAP_TRACKED_PHASES.has('settlement_post_commit_obligations')).toBe(true);
    expect(NEXT_HAND_GAP_TRACKED_PHASES.has('allocate_hand_number')).toBe(true);
    expect(isClusterHaltedSample({ phases: { cluster_dealing_halted: 60_000 } })).toBe(true);
    expect(isClusterHaltedSample({ phases: { recover_busted_horses_halted: 45_000 } })).toBe(true);
    expect(isClusterHaltedSample({ phases: { allocate_hand_number: 250 } })).toBe(false);

    const modeCount = (mode: 'cash' | 'tournament') =>
      nextHandGapMs.snapshot().find((s) => s.labels.mode === mode)?.count ?? 0;
    const beforeCashCount = modeCount('cash');
    const beforeTournCount = modeCount('tournament');
    observeNextHandGapMetrics({
      mode: 'cash',
      gapMs: 240_000,
      phases: { cluster_dealing_halted: 238_000, next_hand_rest: 2000 },
      rebuyPaused: false,
    });
    expect(modeCount('cash')).toBe(beforeCashCount);

    observeNextHandGapMetrics({
      mode: 'tournament',
      gapMs: 1850,
      phases: { allocate_hand_number: 350, next_hand_rest: 1500 },
      rebuyPaused: false,
    });
    expect(modeCount('tournament')).toBe(beforeTournCount + 1);
  });
});
