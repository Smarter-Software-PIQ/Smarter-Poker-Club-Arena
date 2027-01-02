/**
 * LAW: A HELD EVENT LOOP NAMES WHAT HELD IT (2027-01-02).
 *
 * Every evening every table stopped for up to 1.5 s and no number said why. The
 * garbage-collection number reported 68 ms of a 432 ms hold, and that ruled the
 * real cause out. Pinned here: the marking before a full collection's last stop
 * counts, the named work and the unclaimed rest are both said, a healthy loop
 * files nothing, and one minute writes one row while every hold is counted.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  bufferMemoryDetail,
  describeLoopHold,
  LOOP_HOLD_SAMPLE_MS,
  LoopHoldMonitor,
  type LoopHold,
  type LoopHoldReport,
} from './loopHoldMonitor.js';
import { clearLoopSections, inLoopSection, takeLoopSections } from './loopSections.js';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

function rig() {
  let at = 1_000;
  const counted: LoopHold[] = [];
  const reports: LoopHoldReport[] = [];
  const monitor = new LoopHoldMonitor({
    now: () => at,
    count: (hold) => counted.push(hold),
    report: (report) => reports.push(report),
  });
  monitor.tick();
  const turn = (lateMs = 0) => {
    at += LOOP_HOLD_SAMPLE_MS + lateMs;
    monitor.tick();
  };
  return {
    monitor,
    counted,
    reports,
    turn,
    now: () => at,
    settle: () => {
      for (let i = 0; i < 6; i++) turn();
    },
  };
}

describe('the hold monitor', () => {
  beforeEach(() => clearLoopSections());

  it('files nothing while the loop is on time or only a little late', () => {
    const r = rig();
    for (let i = 0; i < 200; i++) r.turn(i % 7 === 0 ? 380 : 0);
    expect(r.counted).toEqual([]);
    expect(r.reports).toEqual([]);
  });

  it('counts the marking before the last stop of a full collection', () => {
    const r = rig();
    const due = r.now() + LOOP_HOLD_SAMPLE_MS;
    // January 1: marking starts, 364 ms of it on this thread, then a 68 ms reported stop.
    r.monitor.noteGc({ kind: 'incremental', startTime: due + 10, duration: 2 });
    r.monitor.noteGc({ kind: 'major', startTime: due + 374, duration: 68 });
    r.turn(450);
    r.settle();
    expect(r.counted).toHaveLength(1);
    expect(r.counted[0]!.heldMs).toBe(450);
    expect(r.counted[0]!.reportedGcMs).toBe(70);
    expect(r.counted[0]!.inGcCycleMs).toBe(432);
  });

  it('reads entries that arrive after the hold, and marking that has not finished', () => {
    const r = rig();
    const due = r.now() + LOOP_HOLD_SAMPLE_MS;
    r.turn(600);
    r.monitor.noteGc({ kind: 'incremental', startTime: due + 100, duration: 1 });
    r.settle();
    expect(r.counted[0]!.inGcCycleMs).toBe(500);
  });

  it('gives a collection that ended before the hold nothing', () => {
    const r = rig();
    r.monitor.noteGc({ kind: 'incremental', startTime: 400, duration: 1 });
    r.monitor.noteGc({ kind: 'major', startTime: 700, duration: 50 });
    r.turn(500);
    r.settle();
    expect(r.counted[0]!.inGcCycleMs).toBe(0);
    expect(r.counted[0]!.unclaimedMs).toBe(500);
  });

  it('writes one row a minute and counts every hold into the next', () => {
    const r = rig();
    for (const late of [500, 700, 900]) {
      r.turn(late);
      r.settle();
    }
    expect(r.counted).toHaveLength(3);
    expect(r.reports).toHaveLength(1);
    for (let i = 0; i < 1_300; i++) r.turn();
    r.turn(450);
    r.settle();
    expect(r.reports).toHaveLength(2);
    expect(r.reports[1]).toMatchObject({
      heldMs: 450,
      heldBack: 2,
      heldBackMs: 1_600,
      longestHeldBackMs: 900,
    });
    expect(describeLoopHold(r.reports[1]!)).toContain('2 more since the last report');
  });

  it('does not call a suspended process a hold', () => {
    const r = rig();
    r.turn(45_000);
    r.settle();
    expect(r.counted).toEqual([]);
  });
});

describe('the buffer memory on a written hold', () => {
  it('is its size and its growth since the last one, unknown on the first', () => {
    const mb = 1_048_576;
    const first = { external: 500 * mb, arrayBuffers: 480 * mb };
    expect(bufferMemoryDetail(first, null)).toEqual({
      externalMb: 500,
      arrayBuffersMb: 480,
      externalGrewMb: null,
      arrayBuffersGrewMb: null,
    });
    expect(bufferMemoryDetail({ external: 560 * mb, arrayBuffers: 470 * mb }, first)).toMatchObject(
      { externalGrewMb: 60, arrayBuffersGrewMb: -10 }
    );
  });
});

describe('a named section', () => {
  beforeEach(() => clearLoopSections());
  const spin = (ms: number) => {
    const from = performance.now();
    while (performance.now() - from < ms);
  };

  it('gives a nested section its own time and the outer one the rest', () => {
    inLoopSection('horse_turn', () => {
      spin(10);
      inLoopSection('hand_save_encode', () => spin(30));
      spin(10);
    });
    const taken = Object.fromEntries(takeLoopSections().map((s) => [s.section, s]));
    expect(taken.hand_save_encode!.ms).toBeGreaterThanOrEqual(30);
    expect(taken.horse_turn!.ms).toBeGreaterThanOrEqual(20);
    expect(taken.horse_turn!.runs).toBe(1);
    const both = taken.horse_turn!.ms + taken.hand_save_encode!.ms;
    expect(taken.horse_turn!.ms).toBeLessThan(both);
    expect(takeLoopSections()).toEqual([]);
  });

  it('hands back the result, lets an error through and closes itself', () => {
    expect(inLoopSection('metrics', () => 7)).toBe(7);
    expect(() =>
      inLoopSection('health', () => {
        throw new Error('as it was');
      })
    ).toThrow('as it was');
    clearLoopSections();
    spin(5);
    inLoopSection('metrics', () => undefined);
    expect(takeLoopSections().map((s) => s.section)).toEqual(['metrics']);
  });
});

describe('the wiring', () => {
  it('the one gc observer passes every entry on and the engine starts the monitor', () => {
    expect(read('./gcPauseMonitor.ts')).toContain('noteLoopGc({ kind,');
    expect(read('../index.ts')).toMatch(
      /startGcPauseMonitor\(\);[\s\S]{0,120}startLoopHoldMonitor\(\);/
    );
  });

  it('the warning its reader works from names the row to read', () => {
    const rules = readFileSync(
      new URL('../../../infra/monitoring/alert-rules.yml', import.meta.url),
      'utf8'
    );
    const at = rules.indexOf('alert: EngineMainThreadFull');
    expect(at).toBeGreaterThan(0);
    expect(rules.slice(at, at + 3_000)).toContain("event = 'event_loop_hold'");
  });
});
