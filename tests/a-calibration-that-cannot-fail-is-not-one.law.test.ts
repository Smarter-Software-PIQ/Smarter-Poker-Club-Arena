/**
 * LAW: a calibration that cannot fail is not one (sweepD, 2026-12-25;
 * docs/horse-root-causes.d/the-guards-calibration-could-not-fail.md).
 *
 * The option guard may use an estimate only where its calibration says the estimate reproduces what really happened. From
 * Dec 11 to Dec 25 that calibration measured the play after a line in two halves of the hands, checked each half with the
 * other and pooled the two. Such a check is zero by arithmetic: it called "three pots for every hand" calibrated.
 *
 * This law feeds the guard's REAL functions estimates that know nothing, on known ground large enough to tell, and fails when
 * any filled cell reads calibrated. A right estimate on the same ground must read calibrated, so the law cannot be met by
 * refusing everything.
 */
import { describe, expect, it } from 'vitest';
import {
  calibrationTable,
  formatCalibration,
  spotCalibration,
} from '../scripts/ops/horse-option-guard-v2-lib.mjs';
import { CELL_MIN_N, judgeCalibration } from '../scripts/ops/horse-calibration-lib.mjs';
import { rng } from '../scripts/ops/horse-option-guard-price-lib.mjs';

const DAY = 86_400_000;
const START = Date.parse('2026-11-01T12:00:00Z');
interface Row {
  id: string;
  at: string;
  fold: number;
  gv: string;
  street: string;
  line: string;
  type: string;
  strength: number;
  bucket: string | null;
  pos: string;
  tex: string;
  oppU: string;
  potBb: number;
  pred: number;
  realised: number;
}
/** 30 days of known ground: each hand has its own worth, seen by a right estimate, under noise it cannot see. */
function ground(perCell = 900): Row[] {
  const rows: Row[] = [];
  const u = rng('ground');
  for (const [g, gv] of ['nlh', 'plo4', 'plo5'].entries())
    for (const line of ['check', 'bet', 'call'])
      for (const [b, strength] of [0.2, 0.4, 0.6, 0.8].entries())
        for (let i = 0; i < perCell; i++) {
          const day = Math.floor((i * 30) / perCell);
          const potBb = 4 + 20 * u();
          const worth = 0.8 * (u() - 0.5);
          // the Omaha games share one correction, so what one game earns more must not pass for knowing the hand
          const level = 0.5 * strength + 0.25 * g;
          rows.push({
            id: `${gv}${line}${b}-${i}`,
            at: new Date(START + day * DAY).toISOString(),
            fold: Math.floor(day / 3) % 2,
            gv,
            street: 'river',
            line,
            type: line,
            strength,
            bucket: line === 'bet' ? '56-80' : null,
            pos: 'ip',
            tex: 'unpaired',
            oppU: `person${i % 23}`,
            potBb,
            // a right estimate that leaves out the betting after the line, as the guard's does: 0.3 pot low everywhere
            pred: potBb * (level + worth - 0.3),
            realised: potBb * (level + worth + 0.6 * (u() - 0.5)),
          });
        }
  return rows;
}
const world = ground();
type Judged = { outcome?: string; ok?: boolean; n: number };
const saysYes = (c: Judged) => c.outcome === 'calibrated' || c.ok === true;
const judge = (pred: (r: Row, i: number) => number) => {
  const rows = world.map((r, i) => ({ ...r, pred: pred(r, i) }));
  const ctx: Record<string, unknown> = { forward: {} };
  const table = calibrationTable([], ctx, { rows }) as Map<string, Judged>;
  const filled = [...table].filter(([, c]) => c.n >= 100);
  return { ctx, table, filled, yes: filled.filter(([, c]) => saysYes(c)).map(([k]) => k) };
};
/** The estimate of another hand of the same game, line and strength. */
const shuffled = (() => {
  const by = new Map<string, number[]>();
  world.forEach((r, i) => {
    const k = `${r.gv}|${r.line}|${r.strength}`;
    by.set(k, [...(by.get(k) ?? []), i]);
  });
  const to = new Map<number, number>();
  const u = rng('shuffle');
  for (const ix of by.values()) {
    const s = ix.slice();
    for (let i = s.length - 1; i > 0; i--) {
      const j = Math.floor(u() * (i + 1));
      [s[i], s[j]] = [s[j], s[i]];
    }
    ix.forEach((a, k) => to.set(a, s[k]));
  }
  return (i: number) => world[to.get(i)!];
})();
const u = rng('noise');
const noise = world.map(() => u() - 0.5);
const NONSENSE: [string, (r: Row, i: number) => number][] = [
  ['zero for every hand', () => 0],
  ['three pots for every hand', (r) => 3 * r.potBb],
  ['three pots lost by every hand', (r) => -3 * r.potBb],
  ['the estimate of another hand', (r, i) => (shuffled(i).pred / shuffled(i).potBb) * r.potBb],
  ['one average for every hand of a strength', (r) => 0.5 * r.strength * r.potBb],
  [
    'one average for every hand of a game',
    (r) => 0.3 * ['nlh', 'plo4', 'plo5'].indexOf(r.gv) * r.potBb,
  ],
  ['a number drawn at random', (r, i) => noise[i] * r.potBb],
];
const spots = (line: string, gv = 'nlh') =>
  [0, 1, 2, 3].map((b) => ({
    group: 'person',
    value: -1,
    street: 'river',
    offLine: line,
    onLine: 'fold',
    spot: {
      gv,
      fam: gv === 'nlh' ? 'nlh' : 'plo',
      band: ['s<35', 's35-50', 's50-65', 's>=65'][b],
      pos: 'ip',
      tex: 'unpaired',
    },
  }));

describe('LAW: a calibration that cannot fail is not one', () => {
  it('A: a right estimate reads calibrated, in the cells and in the spots', () => {
    const { filled, yes, ctx } = judge((r) => r.pred);
    expect(filled.length).toBeGreaterThanOrEqual(36);
    // a check at 2 standard errors refuses about 1 right cell in 20 by chance; never most of them
    expect(yes.length).toBeGreaterThanOrEqual(0.9 * filled.length);
    for (const line of ['check', 'bet', 'call'])
      expect(spotCalibration(spots(line), ctx).ok).toBe(true);
  });
  for (const [name, pred] of NONSENSE)
    it(`B: ${name}: no filled cell and no spot reads calibrated`, () => {
      const { filled, yes, ctx } = judge(pred);
      expect(filled.length).toBeGreaterThanOrEqual(36);
      expect(yes).toEqual([]);
      for (const line of ['check', 'bet', 'call'])
        expect(spotCalibration(spots(line), ctx).ok).toBe(false);
    });
  it('C: an estimate that stopped being right is biased, although the whole period still averages out', () => {
    const last = START + 15 * DAY;
    const { filled } = judge((r) => r.pred + (Date.parse(r.at) >= last ? 0.6 : -0.6) * r.potBb);
    expect(filled.every(([, c]) => c.outcome === 'biased')).toBe(true);
  });
  it('D: a day is predicted by the days before it only: what a later day holds changes nothing', () => {
    const cut = START + 20 * DAY;
    const early = (rows: Row[]) => {
      calibrationTable([], { forward: {} }, { rows });
      return rows
        .filter((r) => Date.parse(r.at) < cut)
        .map((r) => (r as unknown as { ground: { pred: number } | null }).ground?.pred ?? null);
    };
    const a = early(world.map((r) => ({ ...r })));
    const b = early(
      world.map((r) => (Date.parse(r.at) < cut ? { ...r } : { ...r, realised: r.realised + 900 }))
    );
    expect(b).toEqual(a);
    expect(a.filter((x) => x !== null).length).toBeGreaterThan(5000);
  });
  it('E: too few hands, too few people, one person over half, too wide an error: cannot be told, never calibrated', () => {
    const rows = (n: number, people: number, spread: number) =>
      Array.from({ length: n }, (_, i) => {
        const info = i % 2 ? 1 : -1;
        return {
          id: `h${i}`,
          who: `p${i % people}`,
          pot: 10,
          pred: info,
          real: info + (i % 4 < 2 ? spread : -spread),
          info,
          base: 0,
        };
      });
    expect(judgeCalibration(rows(400, 20, 1)).outcome).toBe('calibrated');
    expect(judgeCalibration(rows(CELL_MIN_N - 1, 20, 1)).outcome).toBe('cannot be told');
    expect(judgeCalibration(rows(400, 7, 1)).outcome).toBe('cannot be told');
    expect(
      judgeCalibration(rows(400, 20, 1).map((r, i) => (i < 201 ? { ...r, who: 'one' } : r))).outcome
    ).toBe('cannot be told');
    expect(judgeCalibration(rows(400, 20, 40)).why).toMatch(/it can hide/);
    expect(judgeCalibration([]).outcome).toBe('cannot be told');
    expect(
      judgeCalibration(rows(400, 20, 1).map((r, i) => (i ? r : { ...r, pred: NaN }))).outcome
    ).toBe('cannot be told');
  });
  it('F: priced with hands of its own and later days, nothing is calibrated; the page says how many cells could be told', () => {
    const rows = world.map((r) => ({ ...r }));
    const t = calibrationTable([], {}, { rows }) as Map<string, Judged>;
    expect([...t.values()].some(saysYes)).toBe(false);
    expect(formatCalibration(t)).toMatch(/calibrated 0, biased \d+, cannot be told \d+/);
  });
});
