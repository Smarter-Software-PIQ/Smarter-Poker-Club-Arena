/**
 * LAW: THE HEALTH ANSWER COSTS THE TABLES LITTLE, AND A SAFETY CHECK IS NEVER TOLD AN OLD ONE (2027-01-01).
 *
 * At prime time on 2026-12-31 answering /health took up to 4.9% of the one thread that deals every hand. Most of it
 * was ordering ten minutes of next-hand gaps three times over, one comparator call per pair. Held by counting those
 * calls, never by a clock, and by comparing every figure with the plain definition of it.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NEXT_HAND_GAP_SLACK_MS,
  NextHandGapRecorder,
  isClusterHaltedSample,
  type NextHandGapSample,
} from '../engine/NextHandGap.js';
import { EngineTelemetry } from '../engine/EngineTelemetry.js';
import { createRouter } from '../router.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

let seed = 20270101;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const NOW = Date.UTC(2027, 0, 1, 3);
const REST = 2000;
const PHASES = [...Array.from({ length: 20 }, (_, i) => `phase_${i}`), 'cluster_dealing_halted'];
const gap = (i: number, within = 590_000): NextHandGapSample => ({
  tableId: `t${i % 150}`,
  ...(i % 5 ? { mode: 'tournament' as const } : i % 2 ? { mode: 'cash' as const } : {}),
  gapMs: REST + rnd() * (rnd() < 0.1 ? 3000 : 600),
  phases: Object.fromEntries(
    PHASES.filter((_, k) => (k < 20 ? rnd() < 0.9 : rnd() < 0.03)).map((p) => [p, rnd() * 100])
  ),
  rebuyPaused: rnd() < 0.05,
  at: NOW - rnd() * within,
});

/** The figures as they are defined, written the slow and obvious way. */
function plainly(samples: NextHandGapSample[]) {
  const live = samples.filter((s) => !isClusterHaltedSample(s) && !s.rebuyPaused);
  const at = (values: number[], p: number) => {
    const v = [...values].sort((a, b) => a - b);
    return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))]! : null;
  };
  const gaps = live.map((s) => s.gapMs);
  const phase = (p: number) =>
    Object.fromEntries(
      PHASES.map((name) => [name, live.flatMap((s) => s.phases[name] ?? [])] as const)
        .filter(([, v]) => v.length)
        .map(([name, v]) => [name, Math.round(at(v, p)!)])
    );
  return {
    samples: samples.length,
    p50Ms: at(gaps, 0.5),
    p90Ms: at(gaps, 0.9),
    p95Ms: at(gaps, 0.95),
    maxMs: at(gaps, 1),
    over: gaps.filter((g) => g > REST + NEXT_HAND_GAP_SLACK_MS).length,
    withRebuyPause: samples.filter((s) => !isClusterHaltedSample(s) && s.rebuyPaused).length,
    withClusterHalt: samples.filter(isClusterHaltedSample).length,
    phaseP50Ms: phase(0.5),
    phaseP90Ms: phase(0.9),
    phaseP95Ms: phase(0.95),
  };
}

describe('the next-hand gap figures', () => {
  it('are what they are defined to be, together and by mode', () => {
    for (let round = 0; round < 60; round++) {
      const recorder = new NextHandGapRecorder(REST);
      const samples = Array.from({ length: Math.floor(rnd() * 50) }, (_, i) => gap(i, 700_000));
      for (const s of samples) recorder.record(s);
      const inWindow = samples.filter((s) => s.at >= NOW - 600_000);
      const answer = recorder.snapshot(NOW);
      expect(answer).toMatchObject(plainly(inWindow));
      expect(Object.keys(answer.phaseP50Ms).sort()).toEqual(
        Object.keys(plainly(inWindow).phaseP50Ms).sort()
      );
      const cash = inWindow.filter((s) => s.mode !== 'tournament');
      const tournament = inWindow.filter((s) => s.mode === 'tournament');
      expect(answer.byMode).toEqual({ cash: plainly(cash), tournament: plainly(tournament) });
    }
  });

  it('order a prime-time window without a comparator, except for the few slow hands they name', () => {
    const recorder = new NextHandGapRecorder(REST);
    for (let i = 0; i < 2000; i++) recorder.record(gap(i));
    const ordered: number[] = [];
    const sort = Array.prototype.sort;
    vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: unknown[], by) {
      ordered.push(this.length);
      return sort.call(this, by as never);
    });
    const { over } = recorder.snapshot(NOW);
    vi.restoreAllMocks();
    expect(over).toBeGreaterThan(50);
    expect(ordered).toEqual([over]);
  });
});

describe('the action times of every table', () => {
  it('are ordered without a comparator', () => {
    const telemetry = new EngineTelemetry();
    try {
      for (let i = 0; i < 100; i++) {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        telemetry.recordActionProcessingTime('t', 'u', 'call', (i * 37) % 100);
      }
      const sort = vi.spyOn(Array.prototype, 'sort');
      const { p95ProcessingMs, avgProcessingMs, actionCount } = telemetry.getPerformanceSummary();
      const comparators = sort.mock.calls.length;
      vi.restoreAllMocks();
      expect({ p95ProcessingMs, avgProcessingMs, actionCount }).toEqual({
        p95ProcessingMs: 95,
        avgProcessingMs: 50,
        actionCount: 100,
      });
      expect(comparators).toBe(0);
    } finally {
      telemetry.dispose();
    }
  });
});

describe('who is told an older answer', () => {
  const PAGE = { 'x-forwarded-for': '203.0.113.9', origin: 'https://smarter.poker' };
  const PROBE = { 'x-forwarded-for': '203.0.113.9' };
  function engine() {
    vi.useFakeTimers({ now: NOW });
    let built = 0;
    const router = createRouter({
      gameServer: {
        getStatus: () => ({
          liveness: 'ok',
          status: 'ok',
          dealerPrerequisitesReady: true,
          liveHorseDecision: { phase: 'ready' },
          built: ++built,
        }),
        getPrometheusMetrics: () => '',
      },
    } as never);
    return async (headers: Record<string, string>, url = '/health'): Promise<number> => {
      let body = '';
      const res = {
        writeHead: () => res,
        setHeader: () => res,
        end: (chunk?: string) => void (body += chunk ?? ''),
      } as unknown as ServerResponse;
      await router({ method: 'GET', url, headers } as unknown as IncomingMessage, res);
      return JSON.parse(body).built;
    };
  }

  it('an open page, for two and a half seconds and no longer', async () => {
    const ask = engine();
    expect(await ask(PAGE)).toBe(1);
    vi.advanceTimersByTime(2_499);
    expect(await ask(PAGE)).toBe(1);
    vi.advanceTimersByTime(1);
    expect(await ask(PAGE)).toBe(2);
  });

  it('never a probe past its one second, and its fresh answer serves the pages after it', async () => {
    const ask = engine();
    expect(await ask(PAGE)).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(await ask(PROBE)).toBe(2);
    vi.advanceTimersByTime(2_000);
    expect(await ask(PAGE)).toBe(2);
  });

  it('never the release gate, a liveness question or the box itself', async () => {
    const ask = engine();
    expect(await ask(PAGE)).toBe(1);
    expect(await ask(PROBE, '/health?nocache=1')).toBe(2);
    expect(await ask(PAGE, '/health?cb=1')).toBe(3);
    expect(await ask({})).toBe(4);
  });
});
