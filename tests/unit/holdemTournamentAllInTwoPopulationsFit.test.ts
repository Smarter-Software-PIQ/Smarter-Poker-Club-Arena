// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  cappedMean,
  fitAnswers,
  fitRanges,
} from '../../scripts/ops/holdem-tournament-all-in-two-populations-fit.mjs';

/** One hand of the pull kind nlh-tournament-all-in-answers: seat 1 is all in first, seat 2 answers. */
const hand = (answerer: string, action: 'fold' | 'call', forced = false) => ({
  bb: 10,
  seats: [
    [1, 'horse-000001', 80, 0],
    [2, answerer, 200, 0],
    [3, 'horse-000003', 200, 5],
    [4, 'horse-000004', 200, 10],
  ],
  acts: [
    [3, 'sb', 5, true],
    [4, 'bb', 10, true],
    [1, 'all_in', 80, false],
    [2, action, action === 'call' ? 80 : 0, forced],
  ],
  eq: {},
});
const isHorse = (u: string) => u.startsWith('horse');
const many = (prefix: string, calls: number) =>
  Array.from({ length: 20 }, (_, p) =>
    Array.from({ length: 10 }, (_, k) =>
      hand(`${prefix}-${String(p).padStart(6, '0')}`, k < calls ? 'call' : 'fold')
    )
  ).flat();

describe('the all-in tables hold one population each', () => {
  it("a Horse's answers move no cell of the people's table, nor a person's one of the Horses'", () => {
    const people = many('human', 3);
    const horses = many('horse', 9);
    const alone = fitAnswers(people, 'people', isHorse);
    const together = fitAnswers([...people, ...horses], 'people', isHorse);
    expect(alone.cells['0'].measured).toBeCloseTo(0.3, 12);
    expect(together.cells).toEqual(alone.cells);
    expect(fitAnswers([...people, ...horses], 'horses', isHorse).cells['0'].measured).toBeCloseTo(
      0.9,
      12
    );
    expect(() => fitAnswers(people, 'everybody', isHorse)).toThrow();
  });
  it('an answer the clock made is not an answer', () => {
    const people = many('human', 3);
    const away = Array.from({ length: 200 }, (_, i) =>
      hand(`human-9${String(i % 20).padStart(5, '0')}`, 'fold', true)
    );
    expect(fitAnswers([...people, ...away], 'people', isHorse).cells).toEqual(
      fitAnswers(people, 'people', isHorse).cells
    );
  });
  it('nobody carries a cell: one player with many answers holds a fifth of the weight at most', () => {
    const rows = [
      ...Array.from({ length: 500 }, () => ['one', 1] as [string, number]),
      ...Array.from({ length: 100 }, (_, i) => [`p${i % 20}`, 0] as [string, number]),
    ];
    const c = cappedMean(rows)!;
    expect(c.topWeight).toBeLessThanOrEqual(0.2 + 1e-9);
    expect(c.mean).toBeLessThanOrEqual(0.2 + 1e-9);
  });
  it('a range class is written by name, and an unknown one stops the fit', () => {
    const classes = Array.from({ length: 169 }, (_, i) => `c${i}`);
    const jam = (i: number, cls: string) => ({
      id: `h${i}`,
      u: `p${i % 30}`,
      role: 'rejam',
      d: 0,
      nb: null,
      cls,
    });
    const f = fitRanges(
      Array.from({ length: 90 }, (_, i) => jam(i, 'c7')),
      classes,
      (h, v) => (h === v ? 0.5 : 0.25)
    );
    expect(f.cells['rejam|0'].shares[7]).toBeCloseTo(1, 12);
    expect(f.cells.rejam.eq[7]).toBeCloseTo(0.5, 12);
    expect(() => fitRanges([jam(0, 'AKs')], classes, () => 0.5)).toThrow(/no such hand class/);
  });
});
