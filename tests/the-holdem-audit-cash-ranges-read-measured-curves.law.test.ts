// Measured cash action curves for the Hold'em hand audit (docs/horse-root-causes.d/the-holdem-audit-cash-ranges-kept-a-flat-floor-and-showdown-bluffs.md).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PEOPLE_HEED,
  POST_EDGES,
  STRAY,
  chanceAt,
  chances,
  curveOf,
  decisionSituation,
  fitTable,
  measurePeople,
  movedTo,
  peopleFrequency,
  situationOf,
  sizeOf,
} from '../scripts/ops/horse-hand-audit-holdem-curves.mjs';
import { preflopMatrix } from '../scripts/ops/horse-hand-audit-holdem-eval.mjs';
import {
  lineOf,
  makeModel,
  measureFrequencies,
  narrow,
  parseHand,
  posGroup,
  resolvePlan,
} from '../scripts/ops/horse-hand-audit-holdem-lib.mjs';
import { CURVES_FILE, runAudit } from '../scripts/ops/horse-hand-audit-holdem.mjs';
import { modelOf } from '../scripts/ops/horse-hand-audit-holdem-judge.mjs';
import NASH from '../scripts/ops/horse-hand-audit-holdem-nash.json';

const MATRIX = preflopMatrix({ samples: 40 });
const COMMITTED = JSON.parse(
  readFileSync(resolve(__dirname, '../scripts/ops/horse-hand-audit-holdem-curves.json'), 'utf8')
);

describe('measured cash range curves replace flat-floor band narrowing', () => {
  it('commits the frozen 768,977-decision Horse-only NLH cash table with non-empty strength and kind trees', () => {
    expect(CURVES_FILE).toContain('horse-hand-audit-holdem-curves.json');
    expect(COMMITTED.fit).toEqual({
      decisions: 768977,
      from: '2026-12-16T06:01:33.000Z',
      to: '2026-12-25T00:58:54.000Z',
      half: null,
    });
    expect(Object.keys(COMMITTED.table.by).length).toBeGreaterThan(200);
    expect(Object.keys(COMMITTED.table.kind).length).toBeGreaterThan(50);
  });

  it('scales stray weight by the action rate rather than leaving a 10% flat floor on hands that never raise', () => {
    // 2,000 flop facing-bet decisions: top bin raises 100%, weaker bins fold/call and never raise.
    const rows = [];
    for (let i = 0; i < 2000; i++) {
      const top = i % 20 === 0; // 5% raise rate concentrated at the top
      rows.push({
        st: 'flop',
        node: 'vsBet',
        kind: top ? 'raise' : i % 2 === 0 ? 'call' : 'fold',
        pos: null,
        hu: true,
        line: 'cbet',
        faced: 0.6,
        made: top ? 2.2 : 0,
        reraised: false,
        pot: 24,
        x: top ? 0.99 : (i % 10) * 0.08,
        c: top ? 'set|0' : 'no pair|0',
      });
    }
    const table = fitTable(rows);
    const sit = situationOf(rows[0]);
    const raiseCurve = curveOf(table, sit.keys, 'raise', POST_EDGES)!;
    expect(raiseCurve).not.toBeNull();
    // Bottom strength bin probability must sit near STRAY * mean (~0.03 * 0.05 = 0.0015), nowhere near the old 0.10 floor.
    const weakProb = chanceAt(raiseCurve, 0.05);
    const topProb = chanceAt(raiseCurve, 0.99);
    expect(weakProb).toBeLessThan(0.01);
    expect(topProb).toBeGreaterThan(0.5);
    // Across a uniform starting range (95% outside the top 5%), outside hands hold well under 15% of posterior mass (was >60%).
    const outsideMass = 0.95 * weakProb;
    const insideMass = 0.05 * topProb;
    expect(outsideMass / (outsideMass + insideMass)).toBeLessThan(0.15);
    expect(STRAY).toBe(0.03);
  });

  it('shifts a curve in log-odds to match people public action frequency and groups person pot-size bets with larger bets', () => {
    const sit = situationOf({
      st: 'river',
      node: 'vsBet',
      kind: 'raise',
      pos: null,
      hu: true,
      line: 'barrel',
      faced: 0.75,
      made: 2.0,
      reraised: false,
      pot: 40,
    });
    const base = curveOf(COMMITTED.table, sit.keys, 'raise', POST_EDGES)!;
    expect(base).not.toBeNull();
    for (const target of [0.03, 0.18, 0.45]) {
      const shifted = movedTo(base, target);
      const mean = shifted.p.reduce((s: number, v: number, i: number) => s + shifted.mix[i] * v, 0);
      expect(mean).toBeCloseTo(target, 3);
    }
    // Exact-pot bets (0.94..1.01) map to bucket 4 for Horses, but people's exact-pot bets map to >1.01 (bucket 5).
    expect(sizeOf(1.0)).toBe(4);
    expect(sizeOf(1.02)).toBe(5);
    const A = 'aaaaaaaa-0000-0000-0000-000000000001';
    const B = 'bbbbbbbb-0000-0000-0000-000000000002';
    const seats = (s1: number, b1: number, s2: number, b2: number) => [
      [1, s1, b1, 0, 0, 0, 0],
      [2, s2, b2, 0, 0, 0, 0],
    ];
    const cashRaw = {
      hand: {
        id: 'c1',
        ts: '2026-12-26T12:00:00Z',
        tid: null,
        bb: 2,
        sb: 1,
        btn: 1,
        board: ['Kh', '7d', '2c', '9s', '3h'],
        build: 'b',
        rake: 0,
        pl: [
          [1, A, 'Horse', 200, true],
          [2, B, 'Person', 200, false],
        ],
        sd: [],
        shown: null,
        win: [[B, 20]],
        pots: [[20, [A, B]]],
        stage: null,
        acts: [
          ['1', 'preflop', 'sb', 1, 'forced', null, null, null, null, null],
          ['2', 'preflop', 'bb', 2, 'forced', null, null, null, null, null],
          ['1', 'preflop', 'raise', 6, 'horse_policy', 3, 1, 2, seats(199, 1, 198, 2), 'false'],
          ['2', 'preflop', 'call', 4, 'player', 8, 4, 6, seats(194, 6, 198, 2), 'false'],
          ['2', 'flop', 'check', 0, 'player', 12, 0, 0, seats(194, 0, 194, 0), 'false'],
          ['1', 'flop', 'check', 0, 'horse_policy', 12, 0, 0, seats(194, 0, 194, 0), 'false'],
          ['2', 'turn', 'check', 0, 'player', 12, 0, 0, seats(194, 0, 194, 0), 'false'],
          ['1', 'turn', 'check', 0, 'horse_policy', 12, 0, 0, seats(194, 0, 194, 0), 'false'],
          // Person bets exactly pot (12 into 12 -> post-action d.P in replay is 12 before action, d.inc = 12).
          ['2', 'river', 'bet', 12, 'player', 12, 0, 0, seats(194, 0, 194, 0), 'false'],
          ['1', 'river', 'fold', 0, 'horse_policy', 24, 12, 12, seats(194, 0, 182, 12), 'false'],
          ['2', 'river', 'return', 12, null, null, null, null, null, null],
        ],
      },
    };
    const H = parseHand(cashRaw)!;
    const riverBet = H.decisions.find(
      (d: { street: string; kind: string }) => d.street === 'river' && d.kind === 'bet'
    )!;
    const personSit = decisionSituation(H, riverBet, { lineOf, posGroup });
    expect(sizeOf(personSit.made)).toBe(5);
    const people = measurePeople([H], { lineOf, posGroup });
    const pf = peopleFrequency(COMMITTED.table, people, personSit);
    expect(pf).toBeGreaterThan(0);
    expect(pf).toBeLessThan(1);
    const fn = chances(
      COMMITTED.table,
      personSit,
      new Float64Array(1326).fill(0.5),
      new Array(1326).fill('no pair|0'),
      pf,
      PEOPLE_HEED
    );
    expect(fn).not.toBeNull();
  });

  it('wires committed curves into runAudit and modelOf for cash while leaving tournament hands untouched', () => {
    const ids = ['cccccccc-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-000000000002'];
    const seats = (s1: number, b1: number, s2: number, b2: number) => [
      [1, s1, b1, b1, 0, 0, 0],
      [2, s2, b2, b2, 0, 0, 0],
    ];
    const tourRaw = {
      hand: {
        id: 't1',
        ts: '2026-12-26T12:00:00Z',
        tid: 'ffffffff-0000-0000-0000-000000000009',
        tt: 'MTT',
        tmax: 9,
        tbuy: 10,
        taof: false,
        tname: 'Test',
        bb: 100,
        sb: 50,
        btn: 1,
        board: ['Kh', '7d', '2c', '9s', '3h'],
        build: 'b',
        rake: 0,
        pl: [
          [1, ids[0], 'Horse', 3000, true],
          [2, ids[1], 'Person', 3000, false],
        ],
        sd: [
          [1, ids[0], 'false'],
          [2, ids[1], 'false'],
        ],
        shown: {
          [ids[0]]: [
            { rank: 'K', suit: 'clubs' },
            { rank: 'Q', suit: 'diamonds' },
          ],
          [ids[1]]: [
            { rank: 'A', suit: 'hearts' },
            { rank: 'K', suit: 'spades' },
          ],
        },
        win: [[ids[1], 1200]],
        pots: [[1200, ids]],
        stage: null,
        acts: [
          ['1', 'preflop', 'sb', 50, 'forced', null, null, null, null, null],
          ['2', 'preflop', 'bb', 100, 'forced', null, null, null, null, null],
          [
            '1',
            'preflop',
            'raise',
            250,
            'horse_policy',
            150,
            50,
            100,
            seats(2950, 50, 2900, 100),
            'false',
          ],
          [
            '2',
            'preflop',
            'call',
            150,
            'player',
            400,
            150,
            250,
            seats(2750, 250, 2900, 100),
            'false',
          ],
          ['2', 'flop', 'check', 0, 'player', 500, 0, 0, seats(2750, 0, 2750, 0), 'false'],
          ['1', 'flop', 'bet', 350, 'horse_policy', 500, 0, 0, seats(2750, 0, 2750, 0), 'false'],
          ['2', 'flop', 'call', 350, 'player', 850, 350, 350, seats(2400, 350, 2750, 0), 'false'],
          ['2', 'turn', 'check', 0, 'player', 1200, 0, 0, seats(2400, 0, 2400, 0), 'false'],
          ['1', 'turn', 'check', 0, 'horse_policy', 1200, 0, 0, seats(2400, 0, 2400, 0), 'false'],
          ['2', 'river', 'check', 0, 'player', 1200, 0, 0, seats(2400, 0, 2400, 0), 'false'],
          ['1', 'river', 'check', 0, 'horse_policy', 1200, 0, 0, seats(2400, 0, 2400, 0), 'false'],
        ],
      },
    };
    const cashRaw = { hand: { ...tourRaw.hand, id: 'c2', tid: null, tt: undefined } };
    const Ht = parseHand(tourRaw)!;
    const Hc = parseHand(cashRaw)!;
    const freqs = measureFrequencies([Ht, Hc]);
    const withCurves = makeModel({ matrix: MATRIX, freqs, nash: NASH, curves: COMMITTED.table });
    const withoutCurves = makeModel({ matrix: MATRIX, freqs, nash: NASH, curves: null });
    const full = new Float64Array(1326).fill(1);

    // Tournament narrowing is identical bit-for-bit whether curves are loaded or null.
    const rTourOn = narrow(withCurves, Ht, Ht.decisions[0], full, withCurves.preS);
    const rTourOff = narrow(withoutCurves, Ht, Ht.decisions[0], full, withoutCurves.preS);
    expect(Array.from(rTourOn)).toEqual(Array.from(rTourOff));

    // Cash narrowing uses the measured curves instead of the flat-floor band step.
    const rCashOn = narrow(withCurves, Hc, Hc.decisions[0], full, withCurves.preS);
    const rCashOff = narrow(withoutCurves, Hc, Hc.decisions[0], full, withoutCurves.preS);
    expect(Array.from(rCashOn)).not.toEqual(Array.from(rCashOff));

    // Default modelOf and runAudit wire COMMITTED.table for cash and keep tournament grades unchanged.
    const judgeModel = modelOf([Hc], MATRIX);
    expect(judgeModel.C).toBeTruthy();
    expect(judgeModel.people).toBeTruthy();

    const until = Date.parse('2026-12-26T18:00:00Z');
    const plan = resolvePlan({ mode: 'all', since: until - 24 * 3600_000, until }, until);
    const aOn = runAudit({ hands: [tourRaw, cashRaw], entries: [] }, plan, { matrix: MATRIX });
    const aOff = runAudit({ hands: [tourRaw, cashRaw], entries: [] }, plan, {
      matrix: MATRIX,
      curves: null,
    });
    const tEqOn = aOn.cur.exact
      .filter((r: { hand: string }) => r.hand === 't1')
      .map((r: { eq: number }) => r.eq);
    const tEqOff = aOff.cur.exact
      .filter((r: { hand: string }) => r.hand === 't1')
      .map((r: { eq: number }) => r.eq);
    expect(tEqOn).toEqual(tEqOff);
    const cEqOn = aOn.cur.exact
      .filter((r: { hand: string }) => r.hand === 'c2')
      .map((r: { eq: number }) => r.eq);
    const cEqOff = aOff.cur.exact
      .filter((r: { hand: string }) => r.hand === 'c2')
      .map((r: { eq: number }) => r.eq);
    expect(cEqOn).not.toEqual(cEqOff);
  });
});
