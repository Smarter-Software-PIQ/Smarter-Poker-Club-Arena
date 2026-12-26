// The PLO hand audit's judge (docs/horse-root-causes.d/the-hand-audit-told-horses-to-call-more.md). Until 2026-12-25 it priced
// flop calls 10 to 16 bb, turn calls 13 to 18 bb and all-ins 37 to 81 bb too high and reported Horses for folding.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAudit, loadTables, withJudge } from '../scripts/ops/horse-hand-audit-omaha.mjs';
import { parseHand } from '../scripts/ops/horse-hand-audit-omaha-lib/hand.mjs';
import { parseCard } from '../scripts/ops/horse-hand-audit-omaha-lib/omaha.mjs';
import {
  CANNOT_BE_TOLD,
  mayJudge,
  priceDecision,
  rakeOf,
  reach,
  verdictOf,
  viewOf,
} from '../scripts/ops/horse-hand-audit-omaha-lib/judge.mjs';
import { capTop, judgeCells, runCli } from '../scripts/ops/horse-hand-audit-omaha-judge-fit.mjs';
import { parsePlacedPrices, placedPriceOf } from '../server/src/benchmark/AuditedDecisionReplay';
import { pricesAt } from '../scripts/ops/horse-hand-audit-omaha-place-nodes.mjs';
import {
  CELL_MIN_N,
  CELL_MIN_PEOPLE,
  HIDES_MAX_POT,
} from '../scripts/ops/horse-calibration-lib.mjs';

const tables = loadTables({ games: ['plo4', 'plo5'] });
const FAST = { M: 200, N: 300, seed: 7 };
const RAKE = { rate: 0.1, cap: 2.5, fee: 0.6 };
const P = '00000000-0000-4000-8000-0000000000a1';
const H = '00000000-0000-4000-8000-0000000000b2';
const Q = '00000000-0000-4000-8000-0000000000c3';
const suits: Record<string, string> = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
const card = (c: string) => `${c[0] === 'T' ? '10' : c[0]}${suits[c[1]]}`;
type Act = [number, string, string, number, string];
/** a hand of three: person seat 1, Horse seat 2 (button), another Horse seat 3; bb 1 */
const hand = (o: {
  cc: string[];
  hero: string[];
  acts: Act[];
  stacks: number[];
  game?: string;
}) => ({
  id: '00000000-0000-4000-8000-000000000777',
  created_at: '2026-12-20 12:00:00+00',
  gv: o.game ?? 'plo4',
  bb: 1,
  btn: 2,
  build: 'x',
  hh: true,
  rake: 0,
  bbj: 0,
  pot: 0,
  tid: 't',
  cc: o.cc.map(card),
  cc2: null,
  rit: null,
  bomb: false,
  pl: [
    [1, P, o.stacks[0], 'Person', false],
    [2, H, o.stacks[1], 'Horse', true],
    [3, Q, o.stacks[2], 'Other', true],
  ],
  ac: o.acts.map(([seat, st, a, amt, org]) => [
    seat,
    st,
    a,
    amt,
    org,
    null,
    null,
    null,
    { 1: P, 2: H, 3: Q }[seat],
  ]),
  w: [],
  pots: [],
  sd: [[2, H, false]],
  hc: { [H]: o.hero.map(card) },
});
/** everybody in for 10 before the flop, the other Horse folds to the person's flop bet, the Horse answers */
const flopSpot = (left: number, bet: number, answer: Act, extra = {}) =>
  hand({
    cc: ['Kd', '9s', '4c', '2h', '7d'],
    hero: ['Kh', 'Ks', '5c', '6d'],
    stacks: [1000, left, 990], // left = what the Horse has behind when the hand is over
    acts: [
      [3, 'preflop', 'sb', 0.5, 'forced'],
      [1, 'preflop', 'bb', 1, 'forced'],
      [2, 'preflop', 'raise', 10, 'horse_policy'],
      [3, 'preflop', 'call', 9.5, 'horse_policy'],
      [1, 'preflop', 'call', 9, 'human'],
      [3, 'flop', 'check', 0, 'horse_policy'],
      [1, 'flop', 'bet', bet, 'human'],
      answer,
    ],
    ...extra,
  });
const last = (h: { decisions: { u: string; street: string }[] }, street = 'flop') =>
  h.decisions.findIndex((d) => d.u === H && d.street === street);

describe('what a call can win', () => {
  // the Horse has 15 left into a bet of 200: it wins 30 + 15 from the bettor, never the other 185
  const short = parseHand(flopSpot(0, 200, [2, 'flop', 'call', 15, 'horse_policy']));
  it('a call for less than the bet wins only what the short stack can match', () => {
    const d = short.decisions[last(short)];
    expect(d.stackLeft).toBeCloseTo(15, 6);
    expect(d.pot).toBeCloseTo(230, 6);
    expect(d.winnable).toBeCloseTo(45, 6);
  });
  it('a full call wins the whole pot', () => {
    const full = parseHand(flopSpot(500, 20, [2, 'flop', 'raise', 60, 'horse_policy']));
    const d = full.decisions[last(full)];
    expect(d.winnable).toBeCloseTo(d.pot, 6);
  });
  it('both prices of the audit read it: no all-in call is priced above the chips it can win', () => {
    const row = flopSpot(0, 200, [2, 'flop', 'call', 15, 'horse_policy']);
    const g = buildAudit([row], { tables, opts: FAST }).decisions.find(
      (x: { street: string; tier: string }) => x.street === 'flop' && x.tier === 'A'
    );
    expect(g).toBeTruthy();
    // all in: the equity of what it can win, less rake and fee, less the call
    expect(g.ev_taken_bb).toBeCloseTo(g.eq * (60 - rakeOf(60)) - 15, 6);
    expect(g.ev_taken2_bb).toBeLessThanOrEqual(45);
  });
});

describe('known hands have known prices', () => {
  const view = (o: object) => ({
    gv: 'plo4',
    street: 'river',
    hero: ['As', 'Ks', '2c', '3d'].map((c) => parseCard(card(c))),
    board: ['Qs', 'Js', 'Ts', '4h', '5h'].map((c) => parseCard(card(c))),
    pot: 60,
    C: 20,
    toCall: 20,
    stack: 100,
    mine: 0,
    level: 20,
    pos: 'ip',
    into: 'hu',
    pt: 'sr',
    rt: 'p',
    opps: [{ u: P, stack: 100, state: { now: 'bmid', before: 'A1' }, facing: true }],
    ...o,
  });
  const price = (v: object, taken = { a: 'call' }) =>
    priceDecision(v, tables.judge.plo4, new Map(), { taken, rake: RAKE, ...FAST });
  // the equity line never says certain: the most a certain winner is written down is this share
  const sure = 0.93;
  it('the royal flush on a river call gets the pot back less the rake', () => {
    const p = price(view({}));
    const most = 80 - rakeOf(80, RAKE) - 20;
    expect(p.taken.ev).toBeLessThanOrEqual(most + 1e-9);
    expect(p.taken.ev).toBeGreaterThan(sure * 80 - 20 - rakeOf(80, RAKE));
  });
  it('a hand that cannot win pays its call', () => {
    const p = price(view({ hero: ['2c', '3d', '2d', '3c'].map((c) => parseCard(card(c))) }));
    expect(p.taken.ev).toBeLessThan(-20 + (1 - sure) * 80);
  });
  it('the range is read: a player who raised three streets of a big pot is feared more than one who checked', () => {
    const v = (now: string, before: string) =>
      view({
        pot: 130,
        hero: ['Kh', '8c', '9c', '3d'].map((c) => parseCard(card(c))),
        board: ['As', '8d', '6c', '2h', 'Kd'].map((c) => parseCard(card(c))),
        opps: [{ ...view({}).opps[0], state: { now, before } }],
      });
    expect(price(v('r', 'A2')).eq).toBeLessThan(price(v('bunder40', 'N')).eq);
    const broken = { ...tables.judge.plo4, ranges: { 'plo4|river|bmid': { hist: null, n: 1 } } };
    expect(() =>
      priceDecision(view({}), broken, new Map(), { taken: { a: 'call' }, rake: RAKE, ...FAST })
    ).toThrow();
  });
  it('rake: a tenth, capped, plus the fee, and never more than the pot', () => {
    expect(rakeOf(10, RAKE)).toBeCloseTo(1.6, 9);
    expect(rakeOf(1000, RAKE)).toBeCloseTo(3.1, 9);
    expect(rakeOf(0.5, RAKE)).toBe(0.5);
  });
  it('chips nobody can match come back: an overbet all-in over a short stack risks only his stack', () => {
    const v = view({
      C: 0,
      toCall: 0,
      level: 0,
      pot: 40,
      opps: [{ ...view({}).opps[0], stack: 15 }],
    });
    const r = reach(v, 'bet', 100);
    expect(r.paid).toBeCloseTo(15, 9);
    expect(r.q).toBeCloseTo(70, 9);
    expect(r.over).toBe(true);
  });
  it('the streets to come are charged: a middling flop call with chips behind gets back less than its equity', () => {
    const v = view({
      street: 'flop',
      board: ['Kd', '9s', '4c'].map((c) => parseCard(card(c))),
      hero: ['9h', '8h', '7c', '2d'].map((c) => parseCard(card(c))),
      stack: 200,
      opps: [{ ...view({}).opps[0], stack: 200, state: { now: 'bmid', before: 'r' } }],
    });
    const p = price(v);
    expect(p.taken.ev).toBeLessThan(p.eq * 80 - 20);
  });
});

describe('the verdict comes from calibrated cells only', () => {
  const ok = { outcome: 'calibrated', error: 0, se: 0.02, hides: 0.04 };
  const cellFor = (o: { a: string }) => (o.a === 'fold' ? null : `people|flop|${o.a}`);
  const ask = (calibrated: object, call: number, extra: object[] = []) => {
    const taken = { a: 'call', ev: call };
    return verdictOf({
      options: [{ a: 'fold', ev: 0 }, taken, ...extra],
      taken,
      pot: 100,
      tol: 5,
      calibrated,
      cellFor,
    });
  };
  it('no cell, a biased cell, or one that cannot be told: no verdict, however large the gap', () => {
    for (const c of [
      {},
      { 'people|flop|call': { ...ok, outcome: 'biased' } },
      { 'people|flop|call': { ...ok, outcome: 'cannot be told' } },
      { 'horses|flop|call': ok },
      { 'people|turn|call': ok },
    ])
      for (const ev of [-80, -10, 0, 40]) expect(ask(c, ev).verdict).toBe(CANNOT_BE_TOLD);
  });
  it('a calibrated cell says both words', () => {
    const c = { 'people|flop|call': ok };
    expect(ask(c, 12).verdict).toBe('CORRECT');
    expect(ask(c, -20).verdict).toBe('MISTAKE');
  });
  it('a gap the cell itself could hide is no mistake', () => {
    const c = { 'people|flop|call': { ...ok, error: 0.04, se: 0.03 } };
    expect(ask(c, -8).verdict).toBe(CANNOT_BE_TOLD);
    expect(ask(c, -12).verdict).toBe('MISTAKE');
  });
  it('an option nobody can judge never makes a mistake, and is named', () => {
    const r = ask({ 'people|flop|call': ok }, 12, [{ a: 'raise', ev: 90 }]);
    expect(r.verdict).toBe('CORRECT');
    expect(r.left).toEqual(['people|flop|raise']);
  });
  it('a price that is no number is no verdict', () => {
    expect(ask({ 'people|flop|call': ok }, Number.NaN).verdict).toBe(CANNOT_BE_TOLD);
  });
  it('without a judge for the game there is no postflop verdict at all, PLO6 included', () => {
    const row = flopSpot(500, 20, [2, 'flop', 'raise', 60, 'horse_policy']);
    const bare = { ...tables, judge: undefined };
    for (const [t, r, games] of [
      [bare, row, ['plo4']],
      [
        tables,
        { ...row, gv: 'plo6', hc: { [H]: ['Kh', 'Ks', '5c', '6d', '8c', '8d'].map(card) } },
        ['plo6'],
      ],
    ] as const) {
      const ds = buildAudit([r], { tables: t, games: [...games], opts: FAST }).decisions.filter(
        (d: { tier: string; street: string }) => d.tier === 'A' && d.street !== 'preflop'
      );
      expect(ds.length).toBeGreaterThan(0);
      for (const d of ds) {
        expect(d.verdict).toBe(CANNOT_BE_TOLD);
        expect(d.verdict2).toBe(CANNOT_BE_TOLD);
        expect(d.cost_bb).toBe(0);
      }
    }
  });
  it('the replay scorer is handed no price of a cell that is not calibrated', () => {
    const j = { ...tables.judge.plo4, games: ['plo4', 'plo5'], calibrated: {}, judges: true };
    const h = parseHand(flopSpot(500, 20, [2, 'flop', 'raise', 60, 'horse_policy']));
    const none = pricesAt(h, last(h), withJudge(tables, j), new Map(), FAST);
    expect(none.prices.oneStreet).toEqual({ fold: 0 });
    expect(none.prices.twoStreet).toEqual({ fold: 0 });
    expect(none.prices.raise).toBeUndefined();
    expect(none.prices.wagerNotJudged).toBe(true);
    // an all-in raise there is unpriced, not a call
    expect(placedPriceOf(none.prices, 'oneStreet', 'all_in', 500)).toBeNull();
    const callOnly = { ...j, calibrated: { 'people|flop|call': ok } };
    const c = pricesAt(h, last(h), withJudge(tables, callOnly), new Map(), FAST).prices;
    expect(c.oneStreet.call).toBeTypeOf('number');
    expect(placedPriceOf(c, 'oneStreet', 'all_in', 500)).toBeNull();
    const back = parsePlacedPrices(JSON.parse(JSON.stringify(c)));
    expect(typeof back === 'string' ? back : back.wagerNotJudged).toBe(true);
    const all = { ...j, calibrated: { 'people|flop|call': ok, 'people|flop|raise': ok } };
    const some = pricesAt(h, last(h), withJudge(tables, all), new Map(), FAST);
    expect(some.prices.oneStreet.call).toBeTypeOf('number');
    expect(some.prices.raise.length).toBeGreaterThan(10);
    // tables that may judge price the decision; tables that may not leave the estimate, without a verdict
    expect(some.g.measured).toBe(true);
    expect(none.g.measured).toBe(true);
    const held = pricesAt(
      h,
      last(h),
      withJudge(tables, { ...all, judges: false }),
      new Map(),
      FAST
    );
    expect(held.prices.oneStreet).toEqual({ fold: 0 });
    expect(held.g.measured).toBe(false);
    expect(held.g.verdict).toBe(CANNOT_BE_TOLD);
    expect(held.prices.raise).toBeUndefined();
  });
});

describe('the judge is judged, and nonsense fails', () => {
  // known ground: 1,200 calls of 40 opponents, each worth what its equity says, with the noise of real pots
  let s = 42;
  const u = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const ground = Array.from({ length: 1200 }, (_, i) => {
    const pot = 10 + 60 * u();
    const eq = 0.1 + 0.8 * u();
    const real = (u() < eq ? pot : 0) - 0.25 * pot;
    return { g: { id: `h${i}`, who: `p${i % 40}`, seed: i, real }, pot, worth: (eq - 0.25) * pot };
  });
  const judged = (pred: (x: (typeof ground)[0], i: number) => number) =>
    judgeCells(ground.map((x, i) => ({ ...x, cell: 'c', pred: pred(x, i) }))).c.outcome;
  it('the right price is calibrated', () => {
    expect(judged((x) => x.worth)).toBe('calibrated');
  });
  it('nothing, a flat pot share, another hand, random numbers and the old error are not', () => {
    const mean = ground.reduce((a, x) => a + x.g.real, 0) / ground.reduce((a, x) => a + x.pot, 0);
    expect(judged(() => 0)).not.toBe('calibrated');
    expect(judged((x) => mean * x.pot)).not.toBe('calibrated');
    expect(
      judged((x, i) => (ground[(i + 7) % 1200].worth / ground[(i + 7) % 1200].pot) * x.pot)
    ).not.toBe('calibrated');
    expect(judged((x) => (u() - 0.25) * x.pot)).not.toBe('calibrated');
    expect(judged((x) => x.worth + 0.2 * x.pot)).toBe('biased');
    expect(judged((x) => x.worth + 10)).toBe('biased');
  });
  it('one person over half of a cell is thinned to half, by nothing the hands earned', () => {
    const xs = Array.from({ length: 100 }, (_, i) => ({
      g: { id: `h${i}`, seed: i, who: i < 80 ? 'top' : `p${i}`, real: i },
    }));
    const kept = capTop(xs);
    expect(kept.filter((x: { g: { who: string } }) => x.g.who === 'top')).toHaveLength(20);
    const again = capTop(xs.map((x) => ({ g: { ...x.g, real: -x.g.real } })));
    expect(again.map((x: { g: { id: string } }) => x.g.id)).toEqual(
      kept.map((x: { g: { id: string } }) => x.g.id)
    );
  });
});

describe('the committed tables', () => {
  const j = JSON.parse(
    readFileSync(
      resolve(__dirname, '../scripts/ops/horse-hand-audit-omaha-lib/judge-tables.json'),
      'utf8'
    )
  );
  it('no cell is called calibrated that its own numbers do not pass', () => {
    const cells = Object.entries({ ...j.calibrated, ...j.preflop.calibrated }) as [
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
    expect(cells.length).toBeGreaterThan(10);
    for (const [cell, c] of cells) {
      if (c.outcome !== 'calibrated') continue;
      expect(c.n, cell).toBeGreaterThanOrEqual(CELL_MIN_N);
      expect(c.people, cell).toBeGreaterThanOrEqual(CELL_MIN_PEOPLE);
      expect(c.top, cell).toBeLessThanOrEqual(0.5);
      expect(Math.abs(c.error), cell).toBeLessThanOrEqual(2 * c.se);
      expect(c.hides, cell).toBeLessThanOrEqual(HIDES_MAX_POT);
      expect(Math.abs(c.error) + 2 * c.se, cell).toBeCloseTo(c.hides, 3);
    }
    expect(j.games).toEqual(['plo4', 'plo5']);
    // the switch of the whole judge follows its own rule, never a hand edit
    expect(j.judges).toBe(mayJudge(j.calibrated));
    const all = Object.fromEntries(
      ['flop', 'turn', 'river'].map((s) => [`horses|${s}|call`, { outcome: 'calibrated' }])
    );
    expect(mayJudge(all)).toBe(true);
    for (const s of ['flop', 'turn', 'river'])
      expect(mayJudge({ ...all, [`horses|${s}|call`]: { outcome: 'biased' } })).toBe(false);
  });
  it('the judge refuses to be checked on hands of its own fit days', () => {
    const file = resolve(__dirname, './fixtures/horse-hand-audit-omaha/hands.json');
    const said: string[] = [];
    const path = resolve(__dirname, '../scripts/ops/horse-hand-audit-omaha-lib/judge-tables.json');
    const code = runCli(['judge', '--in', file, '--tables', path], {
      log: (x: string) => said.push(x),
    });
    expect(code).toBe(65);
    expect(said.join(' ')).toContain('refused');
  });
  it('viewOf holds nothing of who anybody is but the class of the field', () => {
    const h = parseHand(flopSpot(500, 20, [2, 'flop', 'raise', 60, 'horse_policy']));
    const v = viewOf(h, last(h), null);
    expect(v.opps.map((o: object) => Object.keys(o).sort())).toEqual([
      ['facing', 'stack', 'state', 'u'],
      ['facing', 'stack', 'state', 'u'],
    ]);
  });
});
