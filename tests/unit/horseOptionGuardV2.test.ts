/**
 * Option guard v2 and the weekly all-live-options report, on synthetic hands (2026-12-11, PLO lead-18 worker
 * guard-v2). docs/ops/horse-option-guard-v2.md, docs/ops/horse-live-options-report.md.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { assertReadOnlySql } from '../../scripts/ops/holdem-blanket-scoreboard-lib.mjs';
import {
  bestOf,
  buildCells,
  buildFrequencies,
  cardOf,
  cardsOf,
  cellEquity,
  cellFor,
  equityAt,
  equityAtSlow,
  equityTable,
  equityVs,
  eval5,
  eval5Reference,
  frequencyFor,
  frequencyRowsOfHands,
  lineValue,
  newCellStore,
  rng,
  sizeBucket,
  walkHand,
} from '../../scripts/ops/horse-option-guard-price-lib.mjs';
import {
  buildHistoryDaySql,
  buildReceiptHandsSql,
  bootstrapOption,
  combineLayers,
  calibrationKey,
  forwardSources,
  liveCheck,
  spotCalibration,
  formatCalibration,
  guardReportV2,
  judgeOption,
  locateDecisions,
  meanSeV,
  pricingContext,
  valueHand,
  verdictV2,
} from '../../scripts/ops/horse-option-guard-v2-lib.mjs';
import {
  armChange,
  forEachJsonl,
  replayHands,
  replayRecordOf,
} from '../../scripts/ops/horse-option-guard-v2-io.mjs';
import { runCli as runGuardCli } from '../../scripts/ops/horse-option-guard.mjs';
import {
  basisCounts,
  formatLiveOptionsSummary,
  liveOptionsReport,
  receiptRegistry,
  trendOf,
} from '../../scripts/ops/horse-live-options-report-lib.mjs';
import { runCli as runReportCli } from '../../scripts/ops/horse-live-options-report.mjs';

const H = 'h-horse';
const P = 'p-person';
const key = (u: string) => `k${u.length}${u.slice(-3)}`;
const c = (s: string) => cardsOf(s.split(' '));

/** A heads-up Hold'em hand: person seat 1, Horse seat 2, everything checked to the river. */
function riverHand(
  id: string,
  opts: {
    river: unknown[][];
    board?: string;
    horse?: string;
    shown?: Record<string, string[]>;
    facts?: unknown[];
    receipt?: string;
    decisions?: number;
    at?: string;
  }
) {
  return {
    id,
    at: opts.at ?? '2026-12-10T12:00:00Z',
    gv: 'nlh',
    bb: 2,
    cc: (opts.board ?? '2h 5c 8d Ts 3s').split(' '),
    receipt: opts.receipt ?? 'optR:check>bet',
    decisions: opts.decisions ?? 1,
    players: [
      { s: 1, u: P, h: false },
      { s: 2, u: H, h: true },
    ],
    acts: [
      [1, 'sb', 1, 'preflop', 'forced'],
      [2, 'bb', 2, 'preflop', 'forced'],
      [1, 'call', 1, 'preflop', 'player'],
      [2, 'check', 0, 'preflop', 'horse_policy'],
      [1, 'check', 0, 'flop', 'player'],
      [2, 'check', 0, 'flop', 'horse_policy'],
      [1, 'check', 0, 'turn', 'player'],
      [2, 'check', 0, 'turn', 'horse_policy'],
      ...opts.river,
    ],
    horseCards: { [H]: (opts.horse ?? '7c 2d').split(' ') },
    shown: opts.shown ?? {},
    facts: opts.facts ?? [],
    pl: [
      { s: 1, u: P, h: false },
      { s: 2, u: H, h: true },
    ],
  };
}
/** His river checking record: n showdowns where he checked the river and showed a pair of aces. */
const checkRecord = (n: number, who = P) =>
  Array.from({ length: n }, (_, i) => ({
    ...riverHand(`s${who}${i}`, {
      river: [
        [1, 'check', 0, 'river', 'player'],
        [2, 'check', 0, 'river', 'horse_policy'],
      ],
    }),
    pl: [
      { s: 1, u: who, h: false },
      { s: 2, u: H, h: true },
    ],
    act: undefined as unknown,
    shown: { [who]: ['Ac', 'Ad'] },
  })).map((h) => ({ ...h, act: h.acts }));

/** His river record continuing against the Horse's bet: he checks, the Horse bets 3 into 4, he calls and shows aces. */
const contRecord = (n: number, who = P) =>
  Array.from({ length: n }, (_, i) => ({
    ...riverHand(`c${who}${i}`, {
      river: [
        [1, 'check', 0, 'river', 'player'],
        [2, 'bet', 3, 'river', 'horse_policy'],
        [1, 'call', 3, 'river', 'player'],
      ],
    }),
    pl: [
      { s: 1, u: who, h: false },
      { s: 2, u: H, h: true },
    ],
    shown: { [who]: ['Ac', 'Ad'] },
  })).map((h) => ({ ...h, act: h.acts }));
/** His measured responses to a river bet of 56-80% of the pot (the line type the Horse's 3-into-4 bet is). */
const respRows = (fold: number, call: number, who = P) => [
  [who, false, 'nlh:river', 'facing_bet/bet', '56-80', 'fold', fold],
  [who, false, 'nlh:river', 'facing_bet/bet', '56-80', 'call', call],
];
/** His history lies weeks before the hands being valued. */
const EARLIER = '2026-11-01T12:00:00Z';
const history = () => [...checkRecord(10), ...contRecord(10)].map((h) => ({ ...h, ca: EARLIER }));
/** Every cell calibrated, hiding almost nothing (for tests of the rest of the page). */
const cell = (outcome: string, error = 0, se = 0.01) => ({
  outcome,
  why: 'test',
  n: 400,
  people: 20,
  top: 0.1,
  error,
  se,
  hides: Math.abs(error) + 2 * se,
});
const BANDS = ['s<35', 's35-50', 's50-65', 's>=65'];
const SIZES = ['<=33', '34-55', '56-80', '81-100', '>pot'];
const allCalibrated = new Map(
  ['preflop', 'flop', 'turn', 'river'].flatMap((st) =>
    ['call', 'check', 'bet', 'raise', 'all_in'].flatMap((l) =>
      [...BANDS, ...SIZES.map((b) => `size ${b}`)].map(
        (k) => [calibrationKey('nlh', st, l, k), cell('calibrated')] as const
      )
    )
  )
);
/** Known ground against him in every spot of the test hands, priced right hand by hand. */
const goodGround = ['check', 'bet'].flatMap((line) =>
  BANDS.flatMap((_, b) =>
    Array.from({ length: 400 }, (_x, i) => {
      const info = i % 2 ? 1 : -1;
      const real = info + (i % 4 < 2 ? 0.1 : -0.1);
      return {
        gv: 'nlh',
        street: 'river',
        line,
        strength: [0.2, 0.4, 0.6, 0.8][b],
        pos: 'ip',
        tex: 'unpaired',
        oppU: P,
        ground: { id: `kg${line}${b}-${i}`, who: P, pot: 2, pred: info, real, info, base: 0 },
      };
    })
  )
);
const ctxWith = (fold: number, call: number) => {
  const ctx = pricingContext(history(), respRows(fold, call));
  return Object.assign(ctx, {
    forward: forwardSources(ctx.store, [['2026-11-01', respRows(fold, call)]]),
    calibration: allCalibrated,
    knownGround: goodGround,
  });
};

describe('pricing: cards, hands, equity', () => {
  it('reads every card format and ranks hands', () => {
    expect(cardOf('As')).toBe(cardOf({ rank: 'A', suit: 'spades' }));
    expect(cardOf('10hearts')).toBe(cardOf('Th'));
    expect(cardOf('Zz')).toBe(-1);
    const [a, k, q, j, t] = c('As Ks Qs Js Ts');
    expect(eval5(a, k, q, j, t)).toBeGreaterThan(
      eval5(...(c('Ac Ad Ah As 2c') as [number, number, number, number, number]))
    );
    expect(
      eval5(...(c('Ac 2d 3h 4s 5c') as [number, number, number, number, number]))
    ).toBeGreaterThan(eval5(...(c('Ac Ad Ah Kc 2c') as [number, number, number, number, number])));
  });
  it('Omaha uses exactly two hole cards: one spade in hand is no flush on four spades', () => {
    const board = c('2s 5s 8s Js 3d');
    expect(bestOf(c('As Kd Qh Tc'), board)).toBeLessThan(5 * 371293);
    expect(bestOf(c('As Ks Qh Tc'), board)).toBeGreaterThanOrEqual(5 * 371293);
    expect(bestOf(c('As Kd'), board)).toBeGreaterThanOrEqual(5 * 371293); // Hold'em: any five of seven
  });
  it('counts equity exactly on the turn and river', () => {
    expect(equityVs(c('Ac Ad'), c('Kc Kd'), c('2h 5c 8d Ts 3s'))).toBe(1);
    const e = equityVs(c('Ac Ad'), c('Kc Kd'), c('2h 5c 8d Ts'));
    expect(e).toBeCloseTo(42 / 44, 5); // the two kings left lose it
  });
  it('walks bets and raises by their own arithmetic', () => {
    const w = walkHand([
      [1, 'sb', 1, 'preflop', 'forced'],
      [2, 'bb', 2, 'preflop', 'forced'],
      [1, 'call', 1, 'preflop', 'player'],
      [2, 'check', 0, 'preflop', 'horse_policy'],
      [1, 'bet', 3, 'flop', 'player'],
      [2, 'raise', 12, 'flop', 'horse_policy'],
    ]);
    expect(w[4]).toMatchObject({ kind: 'bet', bucket: '56-80', potBefore: 4, toCall: 0 });
    expect(w[5]).toMatchObject({ kind: 'raise', toCall: 3, potBefore: 7 });
    expect(sizeBucket(1.2)).toBe('>pot');
  });
});

describe('pricing: his own cell, the each-player-once prior', () => {
  it('uses his own cell at 10 shown hands, fills a thinner cell with the prior, refuses with fewer than 4 other players', () => {
    const own = buildCells(checkRecord(10));
    expect(cellFor(own, P, false, 'nlh:river', 'check', 'any', 'x')?.source).toMatch(
      /^own cell n 10/
    );
    const thin = buildCells([
      ...checkRecord(2),
      ...['a', 'b', 'c', 'd'].flatMap((w) => checkRecord(1, `q-${w}`)),
    ]);
    const cell = cellFor(thin, P, false, 'nlh:river', 'check', 'any', 'x');
    expect(cell?.source).toMatch(/own 2 \+ prior same cell \(4 players, each once\)/);
    const none = buildCells([
      ...checkRecord(2),
      ...['a', 'b', 'c'].flatMap((w) => checkRecord(1, `q-${w}`)),
    ]);
    expect(cellFor(none, P, false, 'nlh:river', 'check', 'any', 'x')).toBeNull();
  });
  it('excludes the hand being priced from his cell', () => {
    const own = buildCells(checkRecord(10));
    expect(cellFor(own, P, false, 'nlh:river', 'check', 'any', `s${P}0`)?.own.length).toBe(9);
  });
  it('counts his responses with the same walk: checked to, facing a bet by size', () => {
    const rows = frequencyRowsOfHands(checkRecord(3).map((h) => ({ ...h, bb: 2 })));
    expect(rows).toContainEqual([P, false, 'nlh:river', 'checked_to', 'any', 'check', 3]);
    expect(rows).toContainEqual([H, true, 'nlh:flop', 'checked_to', 'any', 'check', 3]);
  });
  it('shrinks a frequency to the prior on few spots', () => {
    const rows = [
      [P, false, 'nlh:river', 'facing_bet', '56-80', 'fold', 1],
      [P, false, 'nlh:river', 'facing_bet', '56-80', 'call', 1],
      ...['a', 'b', 'c', 'd'].flatMap((w) => [
        [`q-${w}`, false, 'nlh:river', 'facing_bet', '56-80', 'fold', 8],
        [`q-${w}`, false, 'nlh:river', 'facing_bet', '56-80', 'call', 2],
      ]),
    ];
    const f = frequencyFor(buildFrequencies(rows), P, false, 'nlh:river', 'facing_bet', '56-80', [
      'fold',
    ]);
    // own 1 of 2, prior 0.8 for the 8 missing: (1 + 8 x 0.8) / 10
    expect(f?.f).toBeCloseTo(0.74, 6);
  });
  it('a call is worth eq x (pot + call) - call against his own bet cell', () => {
    const table = equityTable(c('Ac Ad'), c('2h 5c 8d Ts 3s'), 60, 't');
    const store = newCellStore();
    for (let i = 0; i < 10; i++) store.add(P, false, 'nlh:river', 'bet', '56-80', `b${i}`, 0);
    const v = lineValue({
      gv: 'nlh',
      line: 'call',
      P: 10,
      C: 6,
      A: null,
      street: 'river',
      opp: { u: P, isHorse: false },
      eqTable: table,
      betLine: 'bet',
      betBucket: '56-80',
      store,
      freq: buildFrequencies([]),
      handId: 'x',
      closes: false,
    });
    const eq = cellEquity(table, cellFor(store, P, false, 'nlh:river', 'bet', '56-80', 'x')!).eq;
    expect(eq).toBeGreaterThan(0.9); // aces beat the bottom of the holdings
    expect(v.value).toBeCloseTo(eq * 16 - 6, 6);
    // his record is kept per game: the same cell in another game is not his cell here
    expect(
      lineValue({
        gv: 'plo5',
        line: 'call',
        P: 10,
        C: 6,
        A: null,
        street: 'river',
        opp: { u: P, isHorse: false },
        eqTable: table,
        betLine: 'bet',
        betBucket: '56-80',
        store,
        freq: buildFrequencies([]),
        handId: 'x',
        closes: false,
      }).value
    ).toBeNull();
    // a hi-lo game is refused, never priced as a high-only game
    expect(
      lineValue({
        gv: 'plo8',
        line: 'call',
        P: 10,
        C: 6,
        A: null,
        street: 'river',
        opp: { u: P, isHorse: false },
        eqTable: table,
        betLine: 'bet',
        betBucket: '56-80',
        store,
        freq: buildFrequencies([]),
        handId: 'x',
        closes: false,
      }).why
    ).toMatch(/hi-lo/);
  });
  it('the table evaluator returns the reference value for every kind of hand', () => {
    const rnd = rng('eval');
    for (let i = 0; i < 20000; i++) {
      const d = Array.from({ length: 52 }, (_, k) => k);
      for (let k = 0; k < 5; k++) {
        const j = k + Math.floor(rnd() * (52 - k));
        [d[k], d[j]] = [d[j], d[k]];
      }
      expect(eval5(d[0], d[1], d[2], d[3], d[4])).toBe(
        eval5Reference(d[0], d[1], d[2], d[3], d[4])
      );
    }
    // a straight flush, the wheel, quads, a flush by its ranks
    expect(eval5(...(c('As Ks Qs Js Ts') as [number, number, number, number, number]))).toBe(
      eval5Reference(...(c('Ts Js Qs Ks As') as [number, number, number, number, number]))
    );
    expect(
      eval5(...(c('Ah 2c 3d 4s 5h') as [number, number, number, number, number]))
    ).toBeGreaterThan(eval5(...(c('Ah Ac Kd Qs Jh') as [number, number, number, number, number])));
  });
});

describe('guard v2: locating and valuing a changed decision', () => {
  // he calls 9 of 10 river bets with aces: the Horse's seven-high bet loses
  const ctx = ctxWith(1, 9);
  const bluff = (id: string, folded: boolean) =>
    riverHand(id, {
      river: [
        [1, 'check', 0, 'river', 'player'],
        [2, 'bet', 3, 'river', 'horse_policy'],
        ...(folded
          ? [
              [1, 'fold', 0, 'river', 'player'],
              [2, 'return', 3, 'river', null],
            ]
          : [[1, 'call', 3, 'river', 'player']]),
      ],
      facts: [{ u: H, inv: folded ? 2 : 5, ret: folded ? 4 : 0, ev: null }],
    });
  // the option turned a fold into a call and the call lost: both arms are real numbers, no estimate is used
  const calledAndLost = (id: string) =>
    riverHand(id, {
      receipt: 'optR:fold>call',
      river: [
        [1, 'bet', 3, 'river', 'player'],
        [2, 'call', 3, 'river', 'horse_policy'],
      ],
      facts: [{ u: H, inv: 5, ret: 0, ev: null }],
    });
  it('an estimated loss is no alarm when its lines cannot be told: NOT JUDGEABLE, exit 0', () => {
    const hands = Array.from({ length: 40 }, (_, i) => bluff(`L${i}`, i % 8 === 0));
    const out: string[] = [];
    const rc = runGuardCli(['--v2', '--until', '2026-12-11T00:00:00Z'], {
      stdout: (s: string) => out.push(s),
      stderr: () => {},
      fetchBundle: () => ({
        options: [{ option: 'optR', on_at: '2026-12-01T00:00:00Z' }],
        hands,
        shown: history(),
        freq: respRows(1, 9),
        freqDays: [['2026-11-01', respRows(1, 9)]],
      }),
      calibration: new Map(),
    });
    expect(rc).toBe(0);
    expect(out.join('\n')).toMatch(/\| optR \|.*NOT JUDGEABLE.*0 biased, 40 cannot be told/);
  });
  it('an effect within what its estimates can hide is not a loss and not a pass', () => {
    const hands = Array.from({ length: 40 }, (_, i) => bluff(`L${i}`, i % 8 === 0));
    // each side may be 0.14 pot off and the two may err apart: 0.14 pot of 2 bb hides less than the 1.15 bb lost ...
    const small = guardReportV2(hands, [{ option: 'optR', on_at: null }], ctx, key)[0];
    expect(small.verdict).toBe('ROLLBACK-CANDIDATE');
    expect(small.hides).toBeCloseTo(2 * 2 * Math.hypot(0.01, 0.01), 6);
    // ... and a loss smaller than that is not told apart from the estimates' own error
    const d = {
      group: 'person',
      value: -0.2,
      var: 0,
      hides: 0.25,
      change: 'check>bet',
      how: 'pointer',
    };
    const row = judgeOption(
      'optX',
      [],
      Array.from({ length: 40 }, () => ({ ...d })),
      key
    );
    expect(row.verdict).toBe('NOT JUDGEABLE');
    expect(row.njWhy).toMatch(/cannot be told: .* is within the 0\.3 bb its estimates can hide/);
    const gain = judgeOption(
      'optX',
      [],
      Array.from({ length: 40 }, () => ({ ...d, value: 0.2 })),
      key
    );
    expect(gain.verdict).toBe('NOT JUDGEABLE');
  });
  it('locates a river bluff by the legality of its OFF action (a check is never facing a bet)', () => {
    const loc = locateDecisions(bluff('b1', true));
    expect(loc).toEqual([{ j: 9, how: 'unique', from: 'check', to: 'bet' }]);
  });
  it('a pointer names the decision exactly', () => {
    const h = {
      ...bluff('b1', true),
      receipt: 'optR:check>bet',
      decisions: 1,
      pointers: [{ receipt: 'optR:check>bet', ord: 9, street: 'river', seat: 2, off: 'check' }],
    };
    expect(locateDecisions(h)[0]).toMatchObject({ j: 9, how: 'pointer' });
  });
  it('values check>bet with both arms estimated the same way, never the realised ON against an estimated OFF', () => {
    const [won] = valueHand(bluff('b1', true), ctx);
    expect(won.group).toBe('person');
    expect(won.onRealised).toBeCloseTo(2, 6); // this time he folded: +2 bb realised
    // ON bet: he folds 10%, else calls with aces: (0.1 x 4 + 0.9 x (0 x 10 - 3)) / 2 bb
    expect(won.onSide).toBeCloseTo(-1.15, 2);
    expect(won.offSide).toBeCloseTo(0, 2); // check through: seven high against his shown aces
    expect(won.value).toBeCloseTo(-1.15, 2);
    const [lost] = valueHand(bluff('b2', false), ctx);
    expect(lost.onRealised).toBeCloseTo(-1.5, 6);
    expect(lost.value).toBeCloseTo(won.value, 9); // the estimate does not depend on how the hand went
  });
  it('OFF fold is worth 0; a draw decided in place, a size change and a multiway spot are not judgeable', () => {
    const fold = riverHand('f1', {
      receipt: 'optR:fold>call',
      river: [
        [1, 'bet', 3, 'river', 'player'],
        [2, 'call', 3, 'river', 'horse_policy'],
      ],
      facts: [{ u: H, inv: 5, ret: 10, ev: null }],
    });
    expect(valueHand(fold, ctx)[0]).toMatchObject({ value: 3.5, model: 'OFF folds: 0 from here' });
    expect(valueHand({ ...fold, receipt: 'optR:none>call' }, ctx)[0].why).toMatch(
      /draw decided in place/
    );
    const raise = riverHand('r1', {
      receipt: 'optR:raise>raise',
      river: [
        [1, 'bet', 3, 'river', 'player'],
        [2, 'raise', 12, 'river', 'horse_policy'],
      ],
      facts: [{ u: H, inv: 14, ret: 0, ev: null }],
    });
    expect(valueHand(raise, ctx)[0].why).toMatch(/size change/);
  });
  it('flags an option whose changed decisions lose beyond 2 SE over 30, with and without the top person', () => {
    const hands = Array.from({ length: 40 }, (_, i) => bluff(`L${i}`, i % 8 === 0));
    const [row] = guardReportV2(
      hands,
      [{ option: 'optR', on_at: '2026-12-01T00:00:00Z' }],
      ctx,
      key
    );
    expect(row.valued).toBe(40);
    expect(row.verdict).toBe('ROLLBACK-CANDIDATE');
    expect(verdictV2(meanSeV([]))).toBe('NOT JUDGEABLE');
    const [nj] = guardReportV2(
      [{ ...bluff('N1', true), receipt: 'optR:none>bet' }],
      [{ option: 'optR', on_at: null }],
      ctx,
      key
    );
    expect(nj.verdict).toBe('NOT JUDGEABLE');
    expect(nj.reasons).toEqual({ 'OFF is a draw decided in place (no OFF action)': 1 });
  });
  it('reads only: every query is a read-only SELECT', () => {
    for (const sql of [
      buildReceiptHandsSql({ sinceMs: 0, untilMs: 86_400_000, options: 'all', withPointers: true }),
      buildReceiptHandsSql({ sinceMs: 0, untilMs: 86_400_000, options: 'recent', recentDays: 14 }),
      buildHistoryDaySql('2026-12-10'),
    ])
      expect(() => assertReadOnlySql(sql)).not.toThrow();
    // a person's cards come only from the showdown, never from the seat's dealt cards
    expect(buildHistoryDaySql('2026-12-10')).toContain("(sd->>'mucked')::boolean IS NOT TRUE");
    expect(buildHistoryDaySql('2026-12-10')).not.toMatch(/p->'cards'|p->>'cards'/);
  });
  it('runs end to end and exits 11 on a flag that rests on realised results (OFF folds)', () => {
    const hands = Array.from({ length: 40 }, (_, i) => calledAndLost(`L${i}`));
    const out: string[] = [];
    const rc = runGuardCli(['--v2', '--until', '2026-12-11T00:00:00Z'], {
      stdout: (s: string) => out.push(s),
      stderr: () => {},
      fetchBundle: () => ({
        options: [{ option: 'optR', on_at: '2026-12-01T00:00:00Z' }],
        hands,
        shown: history(),
        freq: respRows(1, 9),
      }),
      calibration: allCalibrated,
    });
    expect(rc).toBe(11);
    expect(out.join('\n')).toMatch(/\| optR \|.*ROLLBACK-CANDIDATE/);
  });
  it('values a replay layer decision with the same code, live arm OFF counted as minus', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guardv2-'));
    mkdirSync(join(dir, 'replay/out'), { recursive: true });
    mkdirSync(join(dir, 'full'), { recursive: true });
    const h = bluff('R1', true);
    writeFileSync(
      join(dir, 'replay/out/people-onoff.jsonl'),
      [
        JSON.stringify({ meta: {} }),
        // the replay's words: a bet is a raise, its size the street total in big blinds
        JSON.stringify({
          hand: 'R1',
          seat: 2,
          street: 'river',
          ord: 10,
          recorded: 'raise',
          potBb: 2,
          arms: {
            off: {
              kinds: { check: 3 },
              seeds: [
                { k: 'check', bb: null },
                { k: 'check', bb: null },
                { k: 'check', bb: null },
              ],
            },
            on: {
              kinds: { raise: 3 },
              seeds: [
                { k: 'raise', bb: 1.5 },
                { k: 'raise', bb: 1.5 },
                { k: 'raise', bb: 1.5 },
              ],
            },
          },
        }),
      ].join('\n')
    );
    writeFileSync(
      join(dir, 'full/f-all.jsonl.gz'),
      gzipSync(
        JSON.stringify({
          id: 'R1',
          ca: h.at,
          gv: 'nlh',
          bb: 2,
          cc: h.cc,
          pl: [
            { s: 1, u: P, h: false },
            { s: 2, u: H, h: true, cards: ['7c', '2d'] },
          ],
          act: h.acts,
          facts: h.facts,
        }) + '\n'
      )
    );
    const rp = replayHands(dir, 'optR');
    expect(rp.hands).toHaveLength(1);
    expect(rp.hands[0].receipt).toBe('optR:check>bet');
    const [row] = guardReportV2(rp.hands, [{ option: 'optR', on_at: null }], ctx, key);
    expect(row.decisions[0].value).toBeCloseTo(-1.15, 2);
    expect(row.located).toEqual({ pointer: 1 });
  });
  it('reads a replay line: a kind change, a size-only change with the OFF size, no change', () => {
    const seeds = (k: string, bb: number | null) => ({
      kinds: { [k]: 3 },
      seeds: [1, 2, 3].map(() => ({ k, bb })),
    });
    expect(
      armChange({ potBb: 10, arms: { off: seeds('fold', null), on: seeds('call', null) } })
    ).toMatchObject({ off: 'fold', on: 'call', size: false });
    expect(
      armChange({ potBb: 10, arms: { off: seeds('raise', 20), on: seeds('raise', 32) } })
    ).toMatchObject({ off: 'raise', on: 'raise', offBb: 20, onBb: 32, size: true });
    expect(
      armChange({ potBb: 10, arms: { off: seeds('raise', 20), on: seeds('raise', 20.01) } })
    ).toBeNull();
    expect(
      armChange({ potBb: 10, arms: { off: seeds('call', null), on: seeds('call', null) } })
    ).toBeNull();
  });
  it('a size change is valued when the OFF size is known from the replay, and only then', () => {
    const raise = riverHand('r2', {
      receipt: 'optR:raise>raise',
      river: [
        [1, 'bet', 3, 'river', 'player'],
        [2, 'raise', 12, 'river', 'horse_policy'],
        [1, 'fold', 0, 'river', 'player'],
        [2, 'return', 9, 'river', null],
      ],
      facts: [{ u: H, inv: 5, ret: 10, ev: null }],
    });
    expect(valueHand(raise, ctx)[0].why).toMatch(/size change/);
    const known = valueHand(
      {
        ...raise,
        pointers: [
          { receipt: 'optR:raise>raise', ord: 9, street: 'river', seat: 2, off: 'raise', offTo: 8 },
        ],
      },
      ctx
    )[0];
    // the OFF raise to 8 is priced (or refused for want of his record), never left as an unknown size
    expect(known.why ?? '').not.toMatch(/size change/);
  });
  it('judges an option from both layers and says in plain words why neither could', () => {
    const hands = Array.from({ length: 40 }, (_, i) => bluff(`L${i}`, i % 8 === 0));
    const [rec] = guardReportV2(hands, [{ option: 'optR', on_at: null }], ctx, key);
    expect(combineLayers(rec, null)).toMatchObject({
      verdict: 'ROLLBACK-CANDIDATE',
      basis: 'records',
    });
    const [empty] = guardReportV2([], [{ option: 'optR', on_at: null }], ctx, key);
    expect(
      combineLayers(empty, {
        status: { replayed: true, actedNodes: 7 },
        row: rec,
        nodes: 7,
        changed: 40,
        neither: 0,
      })
    ).toMatchObject({ verdict: 'ROLLBACK-CANDIDATE', basis: 'replay' });
    expect(
      combineLayers(rec, {
        status: { replayed: true, actedNodes: 7 },
        row: rec,
        nodes: 7,
        changed: 40,
        neither: 0,
      }).basis
    ).toBe('records + replay');
    expect(
      combineLayers(empty, {
        status: {
          replayed: false,
          actedNodes: 0,
          why: 'its acted receipt fired on no decision in the window',
        },
      })
    ).toMatchObject({
      verdict: 'NOT JUDGEABLE',
      why: 'records: none in the window / replay: its acted receipt fired on no decision in the window',
    });
    expect(
      combineLayers(empty, {
        status: { replayed: true, actedNodes: 12 },
        nodes: 12,
        changed: 0,
        neither: 0,
        row: empty,
      }).why
    ).toMatch(/acted on 12 decisions, changed none/);
    // records show changes the replay did not reproduce: never reported as "changed nothing"
    const [amb] = guardReportV2(
      [{ ...bluff('A1', true), receipt: 'optR:none>bet' }],
      [{ option: 'optR', on_at: null }],
      ctx,
      key
    );
    expect(
      combineLayers(amb, {
        status: {
          replayed: false,
          actedNodes: 0,
          why: 'its acted receipt fired on no decision in the window',
        },
      }).why
    ).toMatch(/though the records show 1 changed/);
  });
  it('a replay hand is never answered from the memo of the record hand with the same id and receipt', () => {
    const raise = riverHand('m1', {
      receipt: 'optR:raise>raise',
      river: [
        [1, 'bet', 3, 'river', 'player'],
        [2, 'raise', 12, 'river', 'horse_policy'],
        [1, 'fold', 0, 'river', 'player'],
        [2, 'return', 9, 'river', null],
      ],
      facts: [{ u: H, inv: 5, ret: 10, ev: null }],
    });
    const fresh = { ...ctxWith(1, 9), memo: new Map() };
    const opts = [{ option: 'optR', on_at: null }];
    // the record first (no size on record), then the same hand from the replay with its OFF size
    const [rec] = guardReportV2([raise], opts, fresh, key);
    expect(rec.reasons).toEqual({ 'size change: OFF raise size unknown': 1 });
    const fromReplay = {
      ...raise,
      pointers: [
        { receipt: 'optR:raise>raise', ord: 9, street: 'river', seat: 2, off: 'raise', offTo: 8 },
      ],
    };
    const [rp] = guardReportV2([fromReplay], opts, fresh, key);
    expect(rp.located).toEqual({ pointer: 1 });
    expect(Object.keys(rp.reasons).join()).not.toMatch(/size change/);
  });
});

describe('the weekly all-live-options report', () => {
  const ctx = ctxWith(1, 9);
  const bluff = (id: string, folded: boolean, at: string, receipt = 'optR:check>bet') =>
    riverHand(id, {
      at,
      receipt,
      river: [
        [1, 'check', 0, 'river', 'player'],
        [2, 'bet', 3, 'river', 'horse_policy'],
        ...(folded
          ? [
              [1, 'fold', 0, 'river', 'player'],
              [2, 'return', 3, 'river', null],
            ]
          : [[1, 'call', 3, 'river', 'player']]),
      ],
      facts: [{ u: H, inv: folded ? 2 : 5, ret: folded ? 4 : 0, ev: null }],
    });
  const until = Date.parse('2026-12-11T00:00:00Z');
  const day = (d: number) => new Date(until - d * 86_400_000).toISOString();
  const bundle = {
    options: [
      { option: 'optR', on_at: '2026-11-01T00:00:00Z' },
      { option: 'optG', on_at: '2026-11-01T00:00:00Z' },
      { option: 'optNoReceipt', on_at: '2026-11-01T00:00:00Z' },
    ],
    hands: [
      ...Array.from({ length: 36 }, (_, i) => bluff(`a${i}`, i % 9 === 0, day(1 + (i % 20)))),
      ...Array.from({ length: 12 }, (_, i) => bluff(`g${i}`, true, day(2 + i), 'optG:check>bet')),
    ],
  };
  const registry = receiptRegistry(
    `export const HAND_OPTION_RECEIPT_OPTIONS = [\n  'optR',\n  'optG',\n] as const;`
  );
  it('covers every ON option, ranks worst first and says why an option is not judgeable', () => {
    const rows = liveOptionsReport({ bundle, ctx, untilMs: until, hashKey: key, registry });
    expect(rows.map((r) => r.option)).toEqual(['optR', 'optG', 'optNoReceipt']);
    expect(rows[0].verdict).toBe('ROLLBACK-CANDIDATE');
    expect(rows[1].verdict).toBe('WATCH'); // the same losing bet on 12 decisions: 2 SE on fewer than 30
    expect(rows[2]).toMatchObject({
      verdict: 'NOT JUDGEABLE',
      basis: 'none',
      why: 'keeps no per-hand record; records: none in the window / replay: not run for this option',
    });
    expect(rows[0]).toMatchObject({ basis: 'records' });
    expect(rows[0].d28.people.n).toBe(36);
    expect(basisCounts(rows)).toMatchObject({ records: 2, replay: 0, both: 0, notJudgeable: 1 });
  });
  it('an option with no per-hand record is judged by the replay, and the page says which layer judged each', () => {
    const hands = Array.from({ length: 36 }, (_, i) =>
      bluff(`n${i}`, i % 9 === 0, day(1 + (i % 6)), 'optNoReceipt:check>bet')
    );
    const [row] = guardReportV2(hands, [{ option: 'optNoReceipt', on_at: null }], ctx, key);
    const replay = {
      optNoReceipt: {
        status: { replayed: true, actedNodes: 50, actedSource: 'ledger', why: '-' },
        nodes: 50,
        changed: 36,
        neither: 0,
        row,
      },
    };
    const rows = liveOptionsReport({ bundle, ctx, untilMs: until, hashKey: key, registry, replay });
    const r = rows.find((x) => x.option === 'optNoReceipt')!;
    expect(r).toMatchObject({ verdict: 'ROLLBACK-CANDIDATE', basis: 'replay' });
    // every changed hand is one person's: the page says so plainly, and which SE it used
    expect(r.why).toMatch(
      /^replay: RESTS ON ONE PERSON \(without the top person n 0\); SE from the decisions only/
    );
    const text = formatLiveOptionsSummary(rows, { untilMs: until });
    expect(text).toMatch(
      /Judged by per-hand records only: 2\. By replay only: 1\. By both: 0\. Not judgeable: 0/
    );
    expect(text).toMatch(/\| optNoReceipt \| ROLLBACK-CANDIDATE \| replay \|/);
  });
  it('compares a period with the one before it', () => {
    expect(trendOf({ n: 30, mean: -2, se: 0.5 }, { n: 30, mean: 1, se: 0.5 }).label).toBe('worse');
    expect(trendOf({ n: 30, mean: 0.2, se: 0.5 }, { n: 30, mean: 0, se: 0.5 }).label).toBe(
      'steady'
    );
    expect(trendOf({ n: 0 }, { n: 30, mean: 0, se: 0.5 }).label).toBe('n/a');
  });
  it('runs end to end: one page, exit 1 on a flag', () => {
    const out: string[] = [];
    const rc = runReportCli(['--until', '2026-12-11T00:00:00Z'], {
      stdout: (s: string) => out.push(s),
      stderr: () => {},
      registry,
      fetchBundle: () => ({
        ...bundle,
        hands: bundle.hands.map((h, i) =>
          h.receipt.startsWith('optR')
            ? riverHand(`q${i}`, {
                at: h.at,
                receipt: 'optR:fold>call',
                river: [
                  [1, 'bet', 3, 'river', 'player'],
                  [2, 'call', 3, 'river', 'horse_policy'],
                ],
                facts: [{ u: H, inv: 5, ret: 0, ev: null }],
              })
            : h
        ),
        shown: history(),
        freq: respRows(1, 9),
      }),
      calibration: allCalibrated,
    });
    expect(rc).toBe(1);
    const text = out.join('\n');
    expect(text).toMatch(/every Horse option ON now \(3\)/);
    expect(text).toMatch(/\| 1 \| optR \| ROLLBACK-CANDIDATE \| records \|/);
    expect(text).toMatch(/\| 3 \| optNoReceipt \| NOT JUDGEABLE \| none \|/);
  });
});

describe('the page says which bet-read record the replay read', () => {
  const root = () => {
    const dir = mkdtempSync(join(tmpdir(), 'guardv2-root-'));
    mkdirSync(join(dir, 'base/replay/out'), { recursive: true });
    mkdirSync(join(dir, 'opt-optR/replay/out'), { recursive: true });
    return dir;
  };
  const put = (dir: string, base: object, opt: object) => {
    writeFileSync(join(dir, 'base/replay/out/base.jsonl'), `${JSON.stringify({ meta: base })}\n`);
    writeFileSync(
      join(dir, 'opt-optR/replay/out/people-onoff.jsonl'),
      `${JSON.stringify({ meta: opt })}\n`
    );
  };
  it('the live record when every replay restarted it at the engine boots; the long record or a mix is named', () => {
    const a = root();
    put(a, { betReadBoots: 9 }, { betReadBoots: 9 });
    expect(replayRecordOf(a, ['optR'])).toMatchObject({ kind: 'boots', boots: 9 });
    const b = root();
    put(b, {}, {});
    expect(replayRecordOf(b, ['optR']).text).toMatch(/LONG record, never restarted/);
    const m = root();
    put(m, { betReadBoots: 9 }, {});
    expect(replayRecordOf(m, ['optR']).kind).toBe('mixed');
    // the opponent memory every output decided from is named, never assumed (replayaudit24, 2026-12-21)
    expect(replayRecordOf(a, ['optR'])).toMatchObject({ memoryArm: 'unrecorded' });
    const p = root();
    put(
      p,
      { betReadBoots: 9, memoryArm: 'per-horse' },
      { betReadBoots: 9, memoryArm: 'per-horse' }
    );
    expect(replayRecordOf(p, ['optR'])).toMatchObject({ kind: 'boots', memoryArm: 'per-horse' });
    const q = root();
    put(q, { betReadBoots: 9, memoryArm: 'per-horse' }, { betReadBoots: 9, memoryArm: 'pooled' });
    expect(replayRecordOf(q, ['optR'])).toMatchObject({ memoryArm: 'mixed' });
    expect(replayRecordOf(q, ['optR']).text).toMatch(/NOT the memory a live Horse holds/);
  });
});

describe('a replay file is read one line at a time (a whole-game replay is larger than one string)', () => {
  it('returns every line across chunk edges, skips blank lines, and reads a last line with no newline', () => {
    const d = mkdtempSync(join(tmpdir(), 'jsonl-'));
    const rows = Array.from({ length: 50 }, (_, i) => ({ i, pad: 'x'.repeat(i % 7), s: 'é' }));
    const f = join(d, 'a.jsonl');
    writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n\n'));
    for (const chunk of [1, 3, 17, 64, 1 << 20]) {
      const got: unknown[] = [];
      forEachJsonl(f, (r: unknown) => got.push(r), chunk);
      expect(got).toEqual(rows);
    }
    const g = join(d, 'a.jsonl.gz');
    writeFileSync(g, gzipSync(rows.map((r) => JSON.stringify(r)).join('\n') + '\n'));
    const got: unknown[] = [];
    forEachJsonl(g, (r: unknown) => got.push(r));
    expect(got).toEqual(rows);
  });
});

describe('the estimator prices each line type on its own record (verify19, Dec 11)', () => {
  it('a jam is priced on his responses to jams and his range continuing against a jam, a raise also on his re-raises', () => {
    const table = equityTable(c('Ac Kd'), c('2h 5c 8d Ts 3s'), 60, 'j');
    const store = newCellStore();
    for (let i = 0; i < 10; i++) {
      store.add(P, false, 'nlh:river', 'cont:open:jam:call', '>pot', `j${i}`, 0.9);
      store.add(P, false, 'nlh:river', 'cont:open:bet:call', '>pot', `b${i}`, 0.2);
    }
    const freq = buildFrequencies([
      [P, false, 'nlh:river', 'facing_bet/jam', '>pot', 'fold', 2],
      [P, false, 'nlh:river', 'facing_bet/jam', '>pot', 'call', 8],
      [P, false, 'nlh:river', 'facing_bet/bet', '>pot', 'fold', 8],
      [P, false, 'nlh:river', 'facing_bet/bet', '>pot', 'call', 2],
    ]);
    const base = {
      gv: 'nlh',
      P: 4,
      C: 0,
      A: 10,
      street: 'river',
      opp: { u: P, isHorse: false },
      eqTable: table,
      store,
      freq,
      handId: 'x',
      closes: false,
    };
    const jam = lineValue({ ...base, line: 'all_in' });
    const bet = lineValue({ ...base, line: 'bet' });
    expect(jam.model).toMatch(/as a jam: he folds 20%/);
    expect(bet.model).toMatch(/as a bet: he folds 80%/);
    expect(jam.source).toMatch(/continue own cell n 10/);
    // his calling range against a jam is his range continuing against jams, not his calls of anything else
    const ej = cellEquity(
      table,
      cellFor(store, P, false, 'nlh:river', 'cont:open:jam:call', '>pot', 'x')!
    ).eq;
    expect(jam.value).toBeCloseTo(0.2 * 4 + 0.8 * (ej * 24 - 10), 6);
    // no record of his responses to this line type: not priced, never borrowed from another line type
    expect(lineValue({ ...base, line: 'raise', C: 2 }).why).toMatch(/no fold-to-raise record/);
  });
  it('counts a response under the line type he faced, and his continuing range by that line and his role', () => {
    const h = { ...contRecord(1)[0], bb: 2 };
    expect(frequencyRowsOfHands([h])).toContainEqual([
      P,
      false,
      'nlh:river',
      'facing_bet/bet',
      '56-80',
      'call',
      1,
    ]);
    const store = buildCells([h]);
    expect(store.cells.get(`${P}|nlh:river|cont:open:bet:call|56-80`)).toHaveLength(1);
  });
  it('calibration: a biased cell and a cell that cannot be told both leave the decision unvalued, each by name', () => {
    const hand = riverHand('v1', {
      river: [
        [1, 'check', 0, 'river', 'player'],
        [2, 'bet', 3, 'river', 'horse_policy'],
        [1, 'call', 3, 'river', 'player'],
      ],
      facts: [{ u: H, inv: 5, ret: 0, ev: null }],
    });
    const withBet = (o: unknown) => {
      const m = new Map<string, unknown>(allCalibrated);
      for (const b of BANDS) m.set(calibrationKey('nlh', 'river', 'bet', b), o);
      return { ...ctxWith(8, 2), calibration: m };
    };
    const [d] = valueHand(hand, withBet(cell('biased', 0.4, 0.05)));
    expect(d).toMatchObject({ value: null, uncalibrated: 'biased' });
    expect(valueHand(hand, withBet(undefined))[0]).toMatchObject({
      value: null,
      uncalibrated: 'cannot be told',
    });
    // no calibration at all is not a pass either
    expect(valueHand(hand, { ...ctxWith(8, 2), calibration: undefined })[0].uncalibrated).toBe(
      'cannot be told'
    );
    // two calibrated sides that can err apart by more than the limit: the difference cannot be told
    const [apart] = valueHand(hand, withBet({ ...cell('calibrated', 0.1, 0.04) }));
    expect(apart.why).toMatch(/ON minus OFF can hide 0\.18 pot/);
    // an option whose changes need the uncalibrated line is NOT JUDGEABLE, never a rollback candidate
    const losing = Array.from({ length: 40 }, (_, i) => ({ ...hand, id: `u${i}` }));
    const bad = { ...withBet(cell('biased', 0.4, 0.05)), memo: new Map() };
    const [opt] = guardReportV2(losing, [{ option: 'optR', on_at: null }], bad, key);
    expect(opt).toMatchObject({ verdict: 'NOT JUDGEABLE', uncalibrated: 40, biased: 40 });
    expect(formatCalibration(bad.calibration)).toMatch(
      /\| nlh river bet s<35 \| biased \| \+0\.400/
    );
  });
});

describe('the full SE and the rollback rule (lead-19, Dec 11 6:05 PM)', () => {
  it('the arm without the top person alone never makes a rollback candidate', () => {
    const d = (v: number, withTop: boolean) => ({
      group: 'person',
      value: v,
      var: 0,
      withTop,
      change: 'check>bet',
      how: 'pointer',
    });
    const decs = [
      ...Array.from({ length: 30 }, () => d(1, true)),
      ...Array.from({ length: 30 }, (_, i) => d(i % 2 ? -1.2 : -1, false)),
    ];
    const row = judgeOption('optX', [], decs, key);
    expect(row.people.withoutTop.mean!).toBeLessThan(0);
    expect(row.verdict).toBe('WATCH');
  });
  it('a full SE replaces the decisions-only SE, and can undo a candidate', () => {
    const decs = Array.from({ length: 40 }, (_, i) => ({
      group: 'person',
      value: i % 2 ? -1 : -1.2,
      var: 0,
      withTop: true,
      change: 'check>bet',
      how: 'pointer',
    }));
    expect(judgeOption('optX', [], decs, key).verdict).toBe('ROLLBACK-CANDIDATE');
    const wide = judgeOption('optX', [], decs, key, {
      fullSe: { all: 0.6, withoutTop: null, draws: 50 },
    });
    expect(wide.people.all).toMatchObject({ se: 0.6, seBootstrap: 0.6 });
    expect(wide.verdict).toBe('WATCH');
    // a bootstrap narrower than the decisions never narrows the SE
    const narrow = judgeOption('optX', [], decs, key, {
      fullSe: { all: 0.0001, withoutTop: null, draws: 50 },
    });
    expect(narrow.people.all.se).toBeCloseTo(narrow.people.all.seDecisions!, 12);
  });
  it('the bootstrap refits the valuation in each draw and gives a spread', () => {
    const ctx = ctxWith(1, 9) as Record<string, unknown>;
    const hands = Array.from({ length: 40 }, (_, i) =>
      riverHand(`B${i}`, {
        river: [
          [1, 'check', 0, 'river', 'player'],
          [2, 'bet', 3, 'river', 'horse_policy'],
          [1, 'call', 3, 'river', 'player'],
        ],
        facts: [{ u: H, inv: 5, ret: 0, ev: null }],
      })
    );
    ctx.boot = { kgRows: [], B: 20, models: [] };
    const fs = bootstrapOption(hands, P, ctx);
    expect(fs.draws).toBe(20);
    expect(fs.all).not.toBeNull();
    expect(fs.all!).toBeGreaterThanOrEqual(0);
  });
  it('the fast equityAt returns exactly what the full sort returns', () => {
    for (let t = 0; t < 30; t++) {
      const tab = equityTable(c('Ac Kd 7h 2s'), c('2h 5c 8d Ts'), 120, `q${t}`);
      for (let q = 0; q < 50; q++) {
        const p = q < 10 ? tab[q][0] : q / 50;
        expect(equityAt(tab, p)).toBe(equityAtSlow(tab, p));
      }
    }
  });
});

describe('out of sample, own spots, and live (lead-19, Dec 11 6:50 PM)', () => {
  it('a hand is priced with earlier days only: not its own day, not a later one, nothing when its time is unknown', () => {
    const ctx = ctxWith(1, 9);
    const n = (at: string | null) =>
      cellFor(ctx.forward.at(at).store, P, false, 'nlh:river', 'check', 'any', 'x')?.own.length ??
      0;
    expect(n('2026-11-02T00:00:00Z')).toBe(20);
    expect(n('2026-11-01T23:59:00Z')).toBe(0);
    expect(n('2026-10-31T00:00:00Z')).toBe(0);
    expect(n(null)).toBe(0);
    expect(ctx.forward.at('2026-11-02T00:00:00Z').freq.by.size).toBeGreaterThan(0);
    expect(ctx.forward.at('2026-11-01T23:59:00Z').freq.by.size).toBe(0);
  });
  it('the replay does not match live when the live hand took the ON action on fewer than 80% of changes', () => {
    const hands = [
      ...Array.from({ length: 7 }, () => ({ sign: 1 })),
      ...Array.from({ length: 3 }, () => ({ sign: -1 })),
    ];
    expect(liveCheck({ hands, neither: 0 })).toMatchObject({ n: 10, on: 7, off: 3, ok: false });
    expect(
      liveCheck({
        hands: [...hands.slice(0, 7), { sign: 1 }, { sign: 1 }, { sign: -1 }],
        neither: 0,
      }).ok
    ).toBe(true); // 9 of 10
  });
  it('a flag needs calibration in its own spots: a stratum with too few known decisions is not calibrated', () => {
    const d = {
      group: 'person',
      value: -1,
      street: 'turn',
      offLine: 'bet',
      onLine: 'check',
      spot: { gv: 'plo5', band: 's50-65', pos: 'oop', tex: 'paired' },
    };
    const sc = spotCalibration([d], { knownGround: [] });
    expect(sc.ok).toBe(false);
    expect(sc.words).toMatch(/OFF arm: 1 of 1 strata have fewer than 30 known decisions/);
    // nothing to calibrate on is not a pass
    expect(spotCalibration([], { knownGround: [] }).ok).toBe(false);
  });
});
