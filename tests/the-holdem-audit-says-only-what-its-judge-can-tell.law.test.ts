// The Hold'em hand audit's judge (docs/horse-root-causes.d/the-holdem-audit-judged-with-shares-nobody-measured.md).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { preflopMatrix } from '../scripts/ops/horse-hand-audit-holdem-eval.mjs';
import {
  REALISATION,
  audit,
  gradeNode,
  holdNode,
  judgeCell,
  judgedCells,
  makeModel,
  mayJudgeFormat,
  measureFrequencies,
  priceDecision,
} from '../scripts/ops/horse-hand-audit-holdem-lib.mjs';
import { compareWindows, decisionsCsv } from '../scripts/ops/horse-hand-audit-holdem-report.mjs';
import { judgeHoldem } from '../scripts/ops/horse-hand-audit-holdem-judge.mjs';
import { topLeaks } from '../scripts/ops/horse-daily-audit-lib.mjs';
import { CANNOT_BE_TOLD, rakeOf } from '../scripts/ops/horse-hand-audit-omaha-lib/judge.mjs';
import {
  CELL_MIN_N,
  CELL_MIN_PEOPLE,
  HIDES_MAX_POT,
} from '../scripts/ops/horse-calibration-lib.mjs';

const MATRIX = preflopMatrix({ samples: 40 });
const freqs = measureFrequencies([]);
const RAKE = { rate: 0.1, cap: 2.5, fee: 0.6 };
const good = { outcome: 'calibrated', error: 0, se: 0.01, hides: 0.02 };
const every = (fc: string, x: object = good) =>
  Object.fromEntries(
    ['people', 'horses'].flatMap((f) =>
      ['preflop', 'flop', 'turn', 'river'].flatMap((s) =>
        ['check', 'call', 'bet', 'raise'].map((a) => [`${f}|${fc}|${s}|${a}`, x])
      )
    )
  );
const model = (judge: object | null = null) => makeModel({ matrix: MATRIX, freqs, judge });

const A = 'aaaaaaaa-0000-0000-0000-000000000001';
const B = 'bbbbbbbb-0000-0000-0000-000000000002';
const seats = (s1: number, b1: number, s2: number, b2: number) => [
  [1, s1, b1, 0, 0, 0, 0],
  [2, s2, b2, 0, 0, 0, 0],
];
/** a Horse with top pair calls a river bet of 16 into 24 after both checked the turn */
const hand = {
  hand: {
    id: 'h1',
    ts: '2026-11-23T12:00:00Z',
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
    sd: [[1, A, 'false']],
    shown: {
      [A]: [
        { rank: 'K', suit: 'clubs' },
        { rank: 'Q', suit: 'diamonds' },
      ],
    },
    win: [[B, 56]],
    pots: [[56, [A, B]]],
    stage: null,
    acts: [
      ['1', 'preflop', 'sb', 1, 'forced', null, null, null, null, null],
      ['2', 'preflop', 'bb', 2, 'forced', null, null, null, null, null],
      ['1', 'preflop', 'raise', 6, 'horse_policy', 3, 1, 2, seats(199, 1, 198, 2), 'false'],
      ['2', 'preflop', 'call', 4, 'player', 8, 4, 6, seats(194, 6, 198, 2), 'false'],
      ['2', 'flop', 'check', 0, 'player', 12, 0, 0, seats(194, 0, 194, 0), 'false'],
      ['1', 'flop', 'bet', 6, 'horse_policy', 12, 0, 0, seats(194, 0, 194, 0), 'false'],
      ['2', 'flop', 'call', 6, 'player', 18, 6, 6, seats(188, 6, 194, 0), 'false'],
      ['2', 'turn', 'check', 0, 'player', 24, 0, 0, seats(188, 0, 188, 0), 'false'],
      ['1', 'turn', 'check', 0, 'horse_policy', 24, 0, 0, seats(188, 0, 188, 0), 'false'],
      ['2', 'river', 'bet', 16, 'player', 24, 0, 0, seats(188, 0, 188, 0), 'false'],
      ['1', 'river', 'call', 16, 'horse_policy', 40, 16, 16, seats(188, 0, 172, 16), 'false'],
    ],
  },
};

describe('the price', () => {
  // one opponent, everything known: equity e against him, he never folds to a wager he has no chips for
  const H = (tour: boolean) => ({ bb: 1, tour, fmt: tour ? 'mtt' : 'cash', seats: new Map() });
  const spot = (o: object) => ({
    street: 'river',
    kind: 'call',
    node: 'vsBet',
    P: 60,
    C: 20,
    CB: 20,
    stack: 100,
    streetBet: 0,
    ip: true,
    hu: true,
    raisesBefore: 1,
    aggr: 2,
    limpers: 0,
    opp: [{ seat: 2, stack: 0, streetBet: 20, allIn: true, toAct: false }],
    ...o,
  });
  const ev = (tour: boolean, d: object, a: string, e = 0.6) =>
    priceDecision({ ...model(), rake: new Map([[1, RAKE]]) }, H(tour), d, {
      eqOf: () => e,
      eqTopOf: () => e,
    }).options.find((x: { a: string }) => x.a === a).ev;
  it('a cash call pays rake and the jackpot fee, a tournament call none', () => {
    expect(ev(false, spot({}), 'call')).toBeCloseTo(0.6 * (80 - rakeOf(80, RAKE)) - 20, 9);
    expect(ev(true, spot({}), 'call')).toBeCloseTo(0.6 * 80 - 20, 9);
  });
  it('a short stack wins only what it can match', () => {
    const d = spot({ stack: 5, P: 60, opp: [{ seat: 2, stack: 0, streetBet: 20, allIn: true }] });
    // 15 of the 20 bet go back: the pot it plays for is 60 - 15 + 5
    expect(ev(true, d, 'call')).toBeCloseTo(0.6 * 50 - 5, 9);
    expect(ev(false, d, 'call')).toBeCloseTo(0.6 * (50 - rakeOf(50, RAKE)) - 5, 9);
  });
  it('a river check in a cash pot is the equity of the raked pot', () => {
    const d = spot({ C: 0, CB: 0, kind: 'check', node: 'checkedTo', aggr: null });
    expect(ev(false, d, 'check')).toBeCloseTo(0.6 * (60 - rakeOf(60, RAKE)), 9);
  });
});

describe('no verdict without a calibrated cell', () => {
  type Row = { verdict: string; cost: number; d: { street: string }; notJudged: string };
  const rows = (j: object | null) => audit([hand], { model: model(j) }).exact as Row[];
  it('no judge table, an empty one, or biased cells: nothing is a mistake and nothing costs', () => {
    for (const j of [
      null,
      {},
      { calibrated: {} },
      { calibrated: every('cash', { ...good, outcome: 'biased' }) },
      { calibrated: every('tournament') },
    ]) {
      const res = rows(j);
      expect(res.length).toBe(4);
      for (const r of res) {
        expect(r.verdict).toBe(CANNOT_BE_TOLD);
        expect(r.cost).toBe(0);
        expect(r.notJudged).not.toBe('');
      }
    }
  });
  it('with every cell calibrated the audit speaks again', () => {
    const said = rows({ calibrated: every('cash') }).map((r) => r.verdict);
    expect(said).not.toContain(CANNOT_BE_TOLD);
    expect(said).toContain('MISTAKE');
  });
  it('calling must be calibrated on every street before any verdict after the flop', () => {
    for (const s of ['flop', 'turn', 'river']) {
      const c = { ...every('cash'), [`horses|cash|${s}|call`]: { ...good, outcome: 'biased' } };
      expect(mayJudgeFormat(c, 'cash')).toBe(false);
      expect(judgedCells({ calibrated: c }, 'cash', 'turn')).toEqual({});
      expect(judgedCells({ calibrated: c }, 'cash', 'preflop')).toBe(c);
      for (const r of rows({ calibrated: c }))
        if (r.d.street !== 'preflop') expect(r.verdict).toBe(CANNOT_BE_TOLD);
    }
    expect(mayJudgeFormat(every('cash'), 'cash')).toBe(true);
    expect(mayJudgeFormat(every('cash'), 'tournament')).toBe(false);
    expect(judgeCell('people', 'cash', 'flop', 'fold')).toBeNull();
  });
  it('the csv names why', () => {
    const res = audit([hand], { model: model() });
    expect(decisionsCsv(res)).toContain('is not calibrated');
  });
});

describe('a node puts no chips on what nobody can price, and still counts', () => {
  const node = (fold: number, street = 'river') => ({
    key: 'k',
    n0: { fc: 'cash', street, node: 'vsBet', line: 'barrel', opp: 'person' },
    n: 100,
    fold,
    call: 100 - fold,
    raise: 0,
    check: 0,
    bet: 0,
    worked: 0,
    potBb: 3000,
    be: 33.3,
    toCallBb: 1000,
    betPotBb: 0,
    betS: 0,
    pfCost: 0,
    pfN: 0,
  });
  const bluffs = new Map(
    ['river', 'turn'].flatMap((s) => [
      [`C|person|${s}|barrel|1`, { n: 200, k: 100 }],
      [`C|person|${s}|barrel`, { n: 200, k: 100 }],
      [`C|person|${s}`, { n: 200, k: 100 }],
      [`C|${s}`, { n: 200, k: 100 }],
    ]) as [string, object][]
  );
  const of = (judge: object | null, street = 'river') => {
    const m = { B: bluffs, judge };
    return holdNode(gradeNode(node(80, street), m as never), m);
  };
  it('not calibrated: no over-fold, no chips; the frequency is still watched', () => {
    const v = of(null);
    expect(v.verdict).toBe(CANNOT_BE_TOLD);
    expect(v.perDecisionCost).toBe(0);
    expect(v.edge).toBe(0);
    expect(v.leakAction).toBeNull();
    expect(v.watch).toBe('over-fold');
    const before = new Map([['k', { ...node(50), verdict: 'fine' }]]);
    expect(compareWindows(new Map([['k', v]]) as never, before as never)).toHaveLength(1);
  });
  it('calibrated: the river speaks, the turn never does (the streets to come are not charged)', () => {
    const j = { calibrated: every('cash') };
    expect(of(j).verdict).toBe('over-fold');
    expect(of(j).perDecisionCost).toBeGreaterThan(0);
    expect(of(j, 'turn').verdict).toBe(CANNOT_BE_TOLD);
  });
});

describe('the judge is judged', () => {
  let s = 42;
  const u = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const ground = Array.from({ length: 1200 }, (_, i) => {
    const pot = 10 + 60 * u();
    const eq = 0.1 + 0.8 * u();
    const real = (u() < eq ? pot : 0) - 0.25 * pot;
    return { g: { id: `h${i}`, who: `p${i % 40}`, seed: i, real }, pot, worth: (eq - 0.25) * pot };
  });
  type G = (typeof ground)[0];
  const said = (pred: (x: G, i: number) => number) =>
    judgeHoldem(ground.map((x, i) => ({ ...x, cell: 'c', pred: pred(x, i) }))).c.outcome;
  it('a right price passes; nothing, a flat share, another hand, chance and a steady error do not', () => {
    const mean = ground.reduce((a, x) => a + x.g.real, 0) / ground.reduce((a, x) => a + x.pot, 0);
    expect(said((x) => x.worth)).toBe('calibrated');
    expect(said(() => 0)).not.toBe('calibrated');
    expect(said((x) => mean * x.pot)).not.toBe('calibrated');
    expect(
      said((x, i) => (ground[(i + 7) % 1200].worth / ground[(i + 7) % 1200].pot) * x.pot)
    ).not.toBe('calibrated');
    expect(said((x) => (u() - 0.25) * x.pot)).not.toBe('calibrated');
    expect(said((x) => x.worth + 0.2 * x.pot)).toBe('biased');
  });
  it('the committed table calls no cell calibrated that its own numbers do not pass', () => {
    const j = JSON.parse(
      readFileSync(resolve(__dirname, '../scripts/ops/horse-hand-audit-holdem-judge.json'), 'utf8')
    );
    const cells = Object.entries(j.calibrated) as [
      string,
      {
        outcome: string;
        n: number;
        people: number;
        top: number;
        error: number;
        se: number;
        hides: number;
      },
    ][];
    expect(cells.length).toBeGreaterThan(30);
    for (const [cell, c] of cells) {
      if (c.outcome !== 'calibrated') continue;
      expect(c.n, cell).toBeGreaterThanOrEqual(CELL_MIN_N);
      expect(c.people, cell).toBeGreaterThanOrEqual(CELL_MIN_PEOPLE);
      expect(c.top, cell).toBeLessThanOrEqual(0.5);
      expect(Math.abs(c.error), cell).toBeLessThanOrEqual(2 * c.se);
      expect(c.hides, cell).toBeLessThanOrEqual(HIDES_MAX_POT);
      expect(Math.abs(c.error) + 2 * c.se, cell).toBeCloseTo(c.hides, 3);
    }
    // the check was made on the shares the audit still uses: change one and the check is owed again
    expect(j.shares).toEqual(REALISATION);
  });
});

describe('the daily report says how much the audit may not judge', () => {
  it('a quiet NLH list is not clean play: the decisions without a verdict are counted in the top leaks', () => {
    const said = topLeaks({
      'holdem-audit': { json: { leaks: [], coverage: { untold: 412, priced: 500 } } },
    });
    expect(said.join('\n')).toContain('NLH: no verdict on 412 of 500 priced decisions');
    expect(topLeaks({ 'holdem-audit': { json: { leaks: [], coverage: { untold: 0 } } } })).toEqual(
      []
    );
  });
});
