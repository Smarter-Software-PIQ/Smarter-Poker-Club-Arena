/**
 * The tail-cost meter reads a clock fine enough for a 3 ms decide (2026-12-07).
 *
 * On the hosted runners the thread CPU clock moves in about whole milliseconds; a staged
 * Omaha option measured 1.28-1.51 on the Mac read 2.05 there against a bar of 2. These pin
 * the choice of clock, not a number of milliseconds (theServerSuiteAssertsNoTightWallClockBound).
 */
import { describe, expect, it } from 'vitest';
import {
  FINE_CPU_CLOCK_MS,
  bothTailCosts,
  clockStepMs,
  measureOnce,
  readingOf,
  tailCostGaps,
  measureTailCost,
  perNodeMedian,
  perNodeMin,
  type TailCost,
  type TailSample,
} from './tailCost.js';

/** A clock that is busy work: every read advances it by `tick` after `per` reads. */
function steppingClock(tick: number, per: number) {
  let reads = 0;
  let value = 0;
  return () => {
    reads += 1;
    if (reads % per === 0) value += tick;
    return value;
  };
}

describe('the clock a decide is timed on', () => {
  it('finds the step of a clock that moves in whole milliseconds', () => {
    let w = 0;
    const wall = () => (w += 0.01);
    expect(clockStepMs(steppingClock(1, 7), 25, wall)).toBe(1);
  });

  it('finds the step of a microsecond clock', () => {
    let w = 0;
    const wall = () => (w += 0.01);
    expect(clockStepMs(steppingClock(0.001, 3), 25, wall)).toBeLessThanOrEqual(FINE_CPU_CLOCK_MS);
  });

  it('a tick clock that now and then settles a partial tick is still coarse (2026-12-10)', () => {
    // Linux thread CPU time moves in scheduler ticks (4 ms measured in a CI-class container, about 1 ms on the hosted
    // runners), plus an occasional sub-tick step when a context switch settles a partial tick. The smallest step was
    // 0.001 ms, so the old reading called this clock fine and timed every 3-13 ms decide in whole ticks.
    let reads = 0;
    let value = 0;
    const tickClock = () => {
      reads += 1;
      if (reads % 50 === 0) value += 4;
      else if (reads % 333 === 0) value += 0.001;
      return value;
    };
    let w = 0;
    const wall = () => (w += 0.01);
    expect(clockStepMs(tickClock, 100, wall)).toBe(4);
    expect(clockStepMs(tickClock, 100, wall)).toBeGreaterThan(FINE_CPU_CLOCK_MS);
  });

  it('a clock that never moves twice is coarse, never fine', () => {
    let w = 0;
    const wall = () => (w += 0.01);
    expect(clockStepMs(() => 0, 25, wall)).toBe(Infinity);
  });

  it('a fine CPU clock is read as before; a coarse one is replaced by the wall delta', () => {
    expect(readingOf(3.2, 9, 0.001)).toEqual({ ms: 3.2, descheduled: false });
    expect(readingOf(3, 3.37, 1)).toEqual({ ms: 3.37, descheduled: false });
  });

  it('on a coarse clock, wall time well above CPU time is a descheduled reading', () => {
    expect(readingOf(3, 9.5, 1).descheduled).toBe(true);
    expect(readingOf(3, 4.4, 1).descheduled).toBe(false);
    // An unmeasurable CPU clock still flags only a reading far above its CPU time.
    expect(readingOf(0, 12, Infinity).descheduled).toBe(true);
  });

  it('measures a real decide and a quotient of equal work stays near one', () => {
    const work = () => {
      let s = 0;
      for (let i = 0; i < 200_000; i++) s += Math.sqrt(i);
      return s;
    };
    const one = measureOnce(work);
    expect(one.ms).toBeGreaterThan(0);
    const nodes = Array.from({ length: 30 }, (_, i) => i);
    const r = tailCostGaps(measureTailCost(nodes, work, work, { warmup: 3, rounds: 3 }), {
      tail: 2,
      max: 3,
      alloc: 1.5,
      allocTail: 2,
    });
    expect(r.gaps).toEqual([]);
  });
});

/**
 * 2026-12-10: "tail 2.04 > 2" failed Server Engine on a pull request that touched no engine code. The tail figure is
 * the mean of the slowest three readings, so per round it was decided by the three readings the shared runner
 * disturbed most. These synthetic readings pin the repair both ways: runner noise (a disturbed reading on a different
 * node each round) no longer reads as a slow tail, and a real slowdown (slow on the same nodes every round, or on
 * every node) still breaks the bar by its full size.
 */
describe('the tail is judged on each node across the rounds', () => {
  const BARS = { tail: 2, max: 3, alloc: 1.5, allocTail: 2 };
  const NODES = 180;
  const ROUNDS = 5;
  /** `ms(round, node, arm)` gives each reading; bytes are flat unless `bytes` is given. */
  const readings = (
    ms: (round: number, node: number, arm: 'off' | 'on') => number,
    bytes: (round: number, node: number, arm: 'off' | 'on') => number = () => 1_000_000
  ): TailCost => {
    const rounds = Array.from({ length: ROUNDS }, (_, r) => {
      const arm = (a: 'off' | 'on'): TailSample[] =>
        Array.from({ length: NODES }, (_, i) => ({ ms: ms(r, i, a), bytes: bytes(r, i, a) }));
      return { off: arm('off'), on: arm('on') };
    });
    return { off: rounds[0]!.off, on: rounds[0]!.on, rounds };
  };
  // the node costs vary as real nodes do: 2-6 ms
  const base = (i: number) => 2 + ((i * 37) % 41) / 10;

  it('runner noise on a different node in each round is not a slow tail', () => {
    // every round, three "on" readings are disturbed to four times the slowest node (a stolen slice)
    const m = readings((r, i, a) =>
      a === 'on' && i % 36 === (r * 3) % 36 && i < 108 ? 4 * 6.1 : base(i)
    );
    // the old judgement (the median of the per-round figures) failed this: every round's tail is the noise
    const perRound = tailCostGaps({ off: m.off, on: m.on, rounds: m.rounds.slice(0, 1) }, BARS);
    expect(perRound.gaps.join(' ')).toMatch(/tail/);
    const r = tailCostGaps(m, BARS);
    expect(r.gaps).toEqual([]);
    expect(r.tail).toBeCloseTo(1, 5);
  });

  it('a real 3x slowdown on every node still fails by its full size', () => {
    const r = tailCostGaps(
      readings((_, i, a) => (a === 'on' ? 3 : 1) * base(i)),
      BARS
    );
    expect(r.tail).toBeCloseTo(3, 5);
    expect(r.gaps.join(' ')).toMatch(/tail 3\.00 > 2/);
  });

  it('a real slow path on 1% of the nodes, slow in every round, still fails', () => {
    const slow = new Set([17, 101]);
    const r = tailCostGaps(
      readings((_, i, a) => (a === 'on' && slow.has(i) ? 3 * 6.1 : base(i))),
      BARS
    );
    expect(r.gaps.join(' ')).toMatch(/tail/);
    expect(r.gaps.join(' ')).toMatch(/max/);
  });

  it('runner noise on the same nodes in most rounds is not a slow tail (2026-12-11)', () => {
    // a busy neighbour slows the same three "on" readings in four rounds of five: the median read that as a slow tail
    const busy = new Set([5, 77, 140]);
    const m = readings((r, i, a) => (a === 'on' && busy.has(i) && r !== 3 ? 4 * 6.1 : base(i)));
    expect(tailCostGaps(m, BARS).gaps).toEqual([]);
    expect(tailCostGaps(m, BARS).tail).toBeCloseTo(1, 5);
    const med = perNodeMedian(m.rounds);
    expect(med.on[5]!.ms).toBeCloseTo(4 * 6.1, 5);
  });

  it('noise slows both arms in turn and never makes a node look faster than it is', () => {
    // every reading carries 0-3 ms of noise; the on arm is 1.5x off on every node: the figure is 1.5, not the noise
    const noise = (r: number, i: number, a: string) =>
      ((r * 7 + i * 13 + (a === 'on' ? 5 : 0)) % 4) * (r === 1 ? 0 : 1);
    const r = tailCostGaps(
      readings((round, i, a) => (a === 'on' ? 1.5 : 1) * base(i) + noise(round, i, a)),
      BARS
    );
    expect(r.tail).toBeCloseTo(1.5, 5);
    expect(r.gaps).toEqual([]);
  });

  it('a 2.5x slowdown on every node, with noise in most rounds, still fails by its full size', () => {
    const noise = (r: number, i: number) => (r === 4 ? 0 : ((r + i) % 3) * 2);
    const r = tailCostGaps(
      readings((round, i, a) => (a === 'on' ? 2.5 : 1) * base(i) + noise(round, i)),
      BARS
    );
    expect(r.tail).toBeCloseTo(2.5, 5);
    expect(r.gaps.join(' ')).toMatch(/tail 2\.50 > 2/);
  });

  it('an allocation burst on a few nodes in every round still breaks the allocation tail', () => {
    const r = tailCostGaps(
      readings(
        (_, i) => base(i),
        (_, i, a) => (a === 'on' && (i === 11 || i === 23 || i === 41) ? 4_000_000 : 1_000_000)
      ),
      BARS
    );
    expect(r.gaps.join(' ')).toMatch(/allocation tail/);
  });

  it('perNodeMin takes each node and arm on its own: the fastest ms, the median bytes', () => {
    const m = readings(
      (r, i, a) => (a === 'on' ? 10 : 1) * (i + 1) + (r === 0 ? 0 : 100),
      (r, i) => 1000 * (i + 1) + (r === 0 ? 1_000_000 : 0)
    );
    const min = perNodeMin(m.rounds);
    expect(min.off[0]!.ms).toBe(1);
    expect(min.on[2]!.ms).toBe(30);
    expect(min.on[2]!.bytes).toBe(3000);
    expect(min.on.length).toBe(NODES);
  });

  it('perNodeMedian takes each node and arm on its own', () => {
    const m = readings((r, i, a) => (a === 'on' ? 10 : 1) * (i + 1) + (r === 4 ? 100 : 0));
    const med = perNodeMedian(m.rounds);
    expect(med.off[0]!.ms).toBe(1);
    expect(med.on[2]!.ms).toBe(30);
    expect(med.on.length).toBe(NODES);
  });
});

/**
 * 2026-12-11: theOmahaPeopleTablesPerPlayerAreFast and theFacingBetTablesPerPlayerAreFast took each node's best of
 * three back-to-back wall readings, so one stall covered all three ("on 18-77 ms"). They now read m.on / m.off of
 * measureTailCost: the fastest of three readings taken in three separate rounds over every node.
 */
describe('the per-node fastest reading of measureTailCost', () => {
  const spin = (ms: number) => {
    const t = performance.now();
    while (performance.now() - t < ms) {
      /* computing */
    }
  };
  const nodes = Array.from({ length: 12 }, (_, i) => i);
  const base = () => spin(0.3);

  it('a stall in one round does not reach the node', () => {
    let calls = 0;
    const m = measureTailCost(
      nodes,
      base,
      (n) => {
        if (n === 5 && ++calls === 1) spin(40); // the first timed reading of node 5 only
        base();
      },
      { warmup: 0, rounds: 3 }
    );
    expect(m.on[5]!.ms).toBeLessThan(20);
  });

  it('a node that is slow every time stays slow', () => {
    const m = measureTailCost(
      nodes,
      base,
      (n) => {
        if (n === 5) spin(40);
        base();
      },
      { warmup: 0, rounds: 3 }
    );
    expect(m.on[5]!.ms).toBeGreaterThan(30);
    expect(m.on[5]!.ms).toBeGreaterThan(3 * m.off[5]!.ms + 5);
  });
});

describe('a figure over its bar is measured again before it is believed (2027-01-01)', () => {
  const bars = { tail: 2, max: 3, alloc: 1.5, allocTail: 2 };
  const arm = (ms: number[]): TailSample[] => ms.map((m) => ({ ms: m, bytes: 1000 }));
  /** Five rounds of twenty nodes at 3 ms off and `on` ms on; `late` adds to the three nodes the machine held up. */
  const five = (on: number, late = 0): TailCost => {
    const off = arm(Array(20).fill(3));
    const slowed = arm(Array.from({ length: 20 }, (_, i) => on + (i < 3 ? late : 0)));
    return { off, on: slowed, rounds: Array.from({ length: 5 }, () => ({ off, on: slowed })) };
  };

  it('a disturbed first measurement comes down to the code`s own cost', () => {
    const first = five(5.2, 1.1);
    expect(tailCostGaps(first, bars).gaps).toHaveLength(1);
    const both = bothTailCosts(first, five(5.2));
    expect(both.rounds).toHaveLength(10);
    expect(tailCostGaps(both, bars).gaps).toEqual([]);
  });

  it('a path that is really slow is still over the bar', () => {
    expect(tailCostGaps(bothTailCosts(five(6.3), five(6.3)), bars).gaps).toHaveLength(1);
    expect(tailCostGaps(bothTailCosts(five(5, 2), five(5, 2)), bars).gaps).toHaveLength(1);
  });
});
