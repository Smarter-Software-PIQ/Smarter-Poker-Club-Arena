/**
 * THE PLO6 HAND AUDIT ASKS THE ENGINE'S QUESTIONS (2026-12-24).
 *
 * Until now scripts/ops/horse-hand-audit-omaha.mjs took four or five hole cards only, so every PLO6 hand was read by
 * eye and never priced. With --games plo6 it grades six cards. These tests are the proof that its six-card numbers are
 * the engine's:
 *   - the ORDER of any two six-card hands on a flop, turn or river board is the engine's (scoreOmahaHiPartial),
 *     ties included, so every equity the audit samples is an equity of the engine's own evaluation;
 *   - the class codes (nut class, bigger full houses above, the combo draw, the draw that may not raise out of
 *     position) are the engine's on seeded six-card holdings;
 *   - on the river the sampled equity and the pool strength agree with EXACT enumeration: every one of the C(41,6)
 *     opponent holdings counted by the engine's exact six-card counter, which is itself checked here against a plain
 *     walk over all 4,496,388 holdings.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  boatsAbove,
  comboDrawForRaise,
  drawForRaiseBar,
  holdingPool,
  nutClass,
  omaha,
  parseCard,
  rangeEquity,
  rng,
  strengthVsPool,
} from '../../scripts/ops/horse-hand-audit-omaha-lib/omaha.mjs';
import { HOLE_COUNTS, parseHand } from '../../scripts/ops/horse-hand-audit-omaha-lib/hand.mjs';
import {
  GAMES,
  JUDGE_TABLES,
  PLO6_TABLES,
  SUPPORTED_GAMES,
  buildAudit,
  loadTables,
  mergeGameTables,
  parseArgs,
} from '../../scripts/ops/horse-hand-audit-omaha.mjs';
import {
  fitGames,
  fitHoleCounts,
} from '../../scripts/ops/horse-hand-audit-omaha-lib/fit-games.mjs';
import { omahaBoatsAbove, scoreOmahaHiPartial } from '../../server/src/engine/HorseEval';
import { omahaNutClassNow } from '../../server/src/engine/HorseOmahaMadeHandDefense';
import {
  omahaComboDrawForRaise,
  omahaDrawRaiseBar,
} from '../../server/src/engine/HorseOmahaBigDrawAggression';
import { withOmahaStrategyGameScope } from '../../server/src/engine/HorseOmahaStrategyGame';
import {
  PairSet,
  countHoldingsWithout,
  withSixCardCount,
} from '../../server/src/engine/HorseOmahaFacingBetEv';

const names = (cs: number[]) =>
  cs.map((c) => ({
    rank: '23456789TJQKA'[c >> 2]!,
    suit: ['clubs', 'diamonds', 'hearts', 'spades'][c & 3]!,
  }));
const shuffled = (r: () => number) => {
  const deck = Array.from({ length: 52 }, (_, k) => k);
  for (let k = 51; k > 0; k--) {
    const j = Math.floor(r() * (k + 1));
    [deck[k], deck[j]] = [deck[j]!, deck[k]!];
  }
  return deck;
};
const C = (s: string) =>
  s
    .split(' ')
    .map(
      (x) =>
        parseCard(
          x.slice(0, -1) +
            { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' }[x.slice(-1) as 's']
        ) as number
    );

describe("six-card evaluation is the engine's", () => {
  it('orders any two six-card hands as the engine does (scoreOmahaHiPartial) on 1,500 seeded flop, turn and river boards, ties included', () => {
    const r = rng(20261224);
    let ties = 0;
    let n = 0;
    for (let i = 0; i < 1500; i++) {
      const deck = shuffled(r);
      const nb = 3 + (i % 3);
      const board = deck.slice(0, nb);
      const a = deck.slice(nb, nb + 6);
      // a third of the second hands share four cards with the first, where ties and kicker fights live
      const b =
        i % 3 === 0
          ? [...a.slice(0, 4), ...deck.slice(nb + 6, nb + 8)]
          : deck.slice(nb + 6, nb + 12);
      const mine = Math.sign(omaha(a, board) - omaha(b, board));
      const engine = Math.sign(
        scoreOmahaHiPartial(names(a) as never, names(board) as never) -
          scoreOmahaHiPartial(names(b) as never, names(board) as never)
      );
      expect(mine, `${a} v ${b} on ${board}`).toBe(engine);
      if (mine === 0) ties++;
      n++;
    }
    expect(n).toBe(1500);
    expect(ties).toBeGreaterThan(20);
  });

  it('uses exactly two of the six hole cards', () => {
    // four spades in hand and one on the board is no flush; two in hand and three on the board is
    expect(omaha(C('As Ks Qs Js 2d 3d'), C('9s 8h 7h 2c 4c'))).toBeLessThan(
      omaha(C('As Ks 2c 2d 3h 4h'), C('9s 8s 7s Jd Qd'))
    );
    // six-card pairs: 15 two-card hands, the best of them is used
    expect(omaha(C('2c 3d 4h 5s Ah Ad'), C('As Ac Kd 9h 8c'))).toBeGreaterThan(
      omaha(C('2c 3d 4h 5s Kh Kc'), C('As Ac Kd 9h 8c'))
    );
  });
});

describe("six-card class codes are the engine's", () => {
  it('nut class agrees with omahaNutClassNow on 400 seeded PLO6 turn and river holdings', () => {
    const r = rng(20261225);
    let effective = 0;
    let nuts = 0;
    for (let i = 0; i < 400; i++) {
      const deck = shuffled(r);
      if (i % 2 === 0) deck[1] = ((deck[0]! >> 2) << 2) | ((deck[0]! + 1) & 3);
      const uniq = [...new Set(deck)];
      const nb = i % 4 < 2 ? 4 : 5;
      const board = uniq.slice(0, nb);
      const hole = uniq.slice(nb, nb + 6);
      const engine = omahaNutClassNow(
        { cards: names(hole) } as never,
        {
          stage: nb === 4 ? 'turn' : 'river',
          gameVariant: 'plo6',
          communityCards: names(board),
        } as never
      );
      const mine = nutClass(hole, board);
      expect(mine !== null, `${hole} on ${board}`).toBe(engine);
      if (mine === 'effective') effective++;
      if (mine === 'nuts') nuts++;
    }
    expect(effective).toBeGreaterThan(0);
    expect(nuts).toBeGreaterThan(0);
  });

  it('bigger full houses above agree with omahaBoatsAbove on 400 seeded PLO6 holdings on paired boards', () => {
    const r = rng(20261226);
    let withBoats = 0;
    for (let i = 0; i < 400; i++) {
      const deck = shuffled(r);
      deck[1] = ((deck[0]! >> 2) << 2) | ((deck[0]! + 1) & 3);
      const uniq = [...new Set(deck)];
      const nb = 3 + (i % 3);
      const board = uniq.slice(0, nb);
      const hole = uniq.slice(nb, nb + 6);
      // half the holdings hold a board rank, so full houses are common
      if (i % 2 === 1) hole[0] = ((board[2]! >> 2) << 2) | ((board[2]! + 2) & 3);
      const h = [...new Set(hole)].filter((c) => !board.includes(c));
      if (h.length !== 6) continue;
      const mine = boatsAbove(h, board);
      expect(mine, `${h} on ${board}`).toBe(
        omahaBoatsAbove(names(h) as never, names(board) as never).boats
      );
      if (mine > 0) withBoats++;
    }
    expect(withBoats).toBeGreaterThan(5);
  });

  it('the combo draw and the draw that may not raise out of position agree with the engine on 400 seeded PLO6 flop and turn holdings', () => {
    const r = rng(20261227);
    let combos = 0;
    let draws = 0;
    for (let i = 0; i < 400; i++) {
      const deck = shuffled(r);
      const nb = i % 2 === 0 ? 3 : 4;
      const board = deck.slice(0, nb);
      const hole = deck.slice(nb, nb + 6);
      if (i % 2 === 1) {
        const s0 = board[0]! & 3;
        hole.splice(
          0,
          2,
          ...deck
            .slice(nb + 6)
            .filter((c) => (c & 3) === s0)
            .slice(0, 2)
        );
      }
      const combo = comboDrawForRaise(hole, board);
      expect(combo, `${hole} on ${board}`).toBe(
        omahaComboDrawForRaise(names(hole) as never, names(board) as never)
      );
      // the engine's rule is a PLO4/PLO5 rule that reaches PLO6 only inside the PLO6 scope (omahaStrategyInPlo6);
      // outside it the engine answers null for six cards, so the draw test is asked inside the scope
      expect(
        omahaDrawRaiseBar({
          variant: 'plo6',
          street: nb === 3 ? 'flop' : 'turn',
          hole: names(hole) as never,
          board: names(board) as never,
          inPosition: false,
          hiLo: false,
          multiBoard: false,
          bombPot: false,
          tournament: false,
          allInOrFold: false,
        })
      ).toBe(null);
      const bar = withOmahaStrategyGameScope({ plo6: true }, () =>
        omahaDrawRaiseBar({
          variant: 'plo6',
          street: nb === 3 ? 'flop' : 'turn',
          hole: names(hole) as never,
          board: names(board) as never,
          inPosition: false,
          hiLo: false,
          multiBoard: false,
          bombPot: false,
          tournament: false,
          allInOrFold: false,
        })
      );
      const draw = drawForRaiseBar(hole, board);
      expect(draw, `${hole} on ${board}`).toBe(bar === 'out_of_position');
      if (combo) combos++;
      if (draw) draws++;
    }
    expect(combos).toBeGreaterThan(0);
    expect(draws).toBeGreaterThan(0);
  });
});

describe('six-card river equity against exact enumeration', () => {
  /** exact counts over every six-card opponent holding from the 41 unseen cards, by the engine's exact counter */
  const exact = (hero: number[], board: number[]) => {
    const dead = new Set([...hero, ...board]);
    const unseen = Array.from({ length: 52 }, (_, k) => k).filter((c) => !dead.has(c));
    const m = unseen.length;
    const mine = omaha(hero, board);
    const beats = new PairSet(m);
    const beatsOrTies = new PairSet(m);
    const pair: number[][] = [];
    for (let i = 0; i < m; i++) {
      pair.push(new Array(m).fill(0));
      for (let j = i + 1; j < m; j++) {
        const v = omaha([unseen[i]!, unseen[j]!], board);
        pair[i]![j] = v;
        if (v > mine) beats.add(i, j);
        if (v >= mine) beatsOrTies.add(i, j);
      }
    }
    const total = 4496388; // C(41, 6)
    const noneBeats = withSixCardCount(() => countHoldingsWithout(m, 6, beats));
    const noneReaches = withSixCardCount(() => countHoldingsWithout(m, 6, beatsOrTies));
    const lose = total - noneBeats;
    const tie = noneBeats - noneReaches;
    return { m, pair, mine, total, lose, tie, equity: (noneReaches + tie / 2) / total };
  };

  it('the exact counter is a plain walk over all 4,496,388 holdings on one river (kings full against the field)', () => {
    const hero = C('Ks Kh 9d 8d 3c 2c');
    const board = C('Kd 7s 7h Qc 4s');
    const x = exact(hero, board);
    expect(x.m).toBe(41);
    let lose = 0;
    let tie = 0;
    let total = 0;
    const P = x.pair;
    for (let a = 0; a < 41; a++)
      for (let b = a + 1; b < 41; b++)
        for (let c = b + 1; c < 41; c++) {
          const m3 = Math.max(P[a]![b]!, P[a]![c]!, P[b]![c]!);
          for (let d = c + 1; d < 41; d++) {
            const m4 = Math.max(m3, P[a]![d]!, P[b]![d]!, P[c]![d]!);
            for (let e = d + 1; e < 41; e++) {
              const m5 = Math.max(m4, P[a]![e]!, P[b]![e]!, P[c]![e]!, P[d]![e]!);
              for (let f = e + 1; f < 41; f++) {
                const v = Math.max(m5, P[a]![f]!, P[b]![f]!, P[c]![f]!, P[d]![f]!, P[e]![f]!);
                total++;
                if (v > x.mine) lose++;
                else if (v === x.mine) tie++;
              }
            }
          }
        }
    expect(total).toBe(x.total);
    expect(lose).toBe(x.lose);
    expect(tie).toBe(x.tie);
    // quad sevens, and queens full only when it is not beaten: the walk and the counter name the same hands
    expect(lose).toBeGreaterThan(0);
  }, 120_000);

  it('the sampled equity and the pool strength sit within four standard errors of the exact figure on 24 seeded rivers', () => {
    const r = rng(20261228);
    let far = 0;
    let checked = 0;
    for (let i = 0; i < 24; i++) {
      const deck = shuffled(r);
      if (i % 3 === 0) deck[1] = ((deck[0]! >> 2) << 2) | ((deck[0]! + 1) & 3);
      const uniq = [...new Set(deck)];
      const board = uniq.slice(0, 5);
      const hero = uniq.slice(5, 11);
      const x = exact(hero, board);
      const rr = rng(1000 + i);
      const M = 4000;
      const pool = holdingPool([...hero, ...board], 6, M, rr);
      const got = rangeEquity(hero, board, [{ weights: pool.map(() => 1) }], pool, 4000, rr)!;
      const p = x.equity;
      const se = Math.sqrt((Math.max(p * (1 - p), 0.0004) * 2) / M);
      expect(Math.abs(got.eq - p), `equity ${hero} on ${board}: ${got.eq} v ${p}`).toBeLessThan(
        4 * se
      );
      const share = x.lose / x.total;
      const seS = Math.sqrt(Math.max(share * (1 - share), 0.0004) / M);
      const s = strengthVsPool(hero, pool, board);
      expect(Math.abs(s - share), `strength ${hero} on ${board}: ${s} v ${share}`).toBeLessThan(
        4 * seS
      );
      if (Math.abs(got.eq - p) > 2 * se) far++;
      checked++;
    }
    expect(checked).toBe(24);
    // unbiased: no more than a few of 24 beyond two standard errors
    expect(far).toBeLessThanOrEqual(4);
  }, 120_000);

  it("against a known six-card hand the river equity is the engine's comparison: 1, 0 or a half", () => {
    const r = rng(20261229);
    for (let i = 0; i < 200; i++) {
      const deck = shuffled(r);
      const board = deck.slice(0, 5);
      const hero = deck.slice(5, 11);
      const opp = i % 4 === 0 ? [...hero.slice(0, 0), ...deck.slice(11, 17)] : deck.slice(11, 17);
      const got = rangeEquity(hero, board, [{ known: opp }], [], 1, rng(1))!;
      const d =
        scoreOmahaHiPartial(names(hero) as never, names(board) as never) -
        scoreOmahaHiPartial(names(opp) as never, names(board) as never);
      expect(got.eq, `${hero} v ${opp} on ${board}`).toBe(d > 0 ? 1 : d < 0 ? 0 : 0.5);
    }
  });
});

describe('the audit grades PLO6 only when it is named', () => {
  const cards = (s: string) =>
    s.split(' ').map((x) => ({
      rank: x.slice(0, -1),
      suit: { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' }[x.slice(-1) as 's'],
    }));
  const hand = (id: string, horse: string, sdHorseMucked = false) => ({
    id,
    created_at: '2026-12-10 10:00:00.000000+00',
    gv: 'plo6',
    bb: '1.00',
    btn: '1',
    build: 'testbuild0000',
    hh: true,
    rake: '0',
    bbj: '0',
    pot: '6.00',
    tid: 't1',
    cc: ['Aspades', 'Kspades', 'Qspades', '2diamonds', '3clubs'],
    cc2: null,
    rit: null,
    bomb: false,
    pl: [
      [1, 'h1', 103, 'TestHorse', true],
      [2, 'p1', 97, 'TestPerson', false],
    ],
    ac: [
      [1, 'preflop', 'sb', 0.5, 'forced', false, null, null, 'h1'],
      [2, 'preflop', 'bb', 1, 'forced', false, null, null, 'p1'],
      [1, 'preflop', 'call', 0.5, 'horse_policy', null, 1.5, 0.5, 'h1'],
      [2, 'preflop', 'check', 0, 'human', null, 2, 0, 'p1'],
      [2, 'flop', 'check', 0, 'human', null, 2, 0, 'p1'],
      [1, 'flop', 'check', 0, 'horse_policy', null, 2, 0, 'h1'],
      [2, 'turn', 'check', 0, 'human', null, 2, 0, 'p1'],
      [1, 'turn', 'check', 0, 'horse_policy', null, 2, 0, 'h1'],
      [2, 'river', 'bet', 2, 'human', null, 2, 0, 'p1'],
      [1, 'river', 'call', 2, 'horse_policy', null, 4, 2, 'h1'],
    ],
    w: [{ userId: 'h1', amount: 6, potIndex: 0 }],
    pots: [{ amount: 6, eligible: ['h1', 'p1'] }],
    sd: [
      [1, 'h1', sdHorseMucked],
      [2, 'p1', false],
    ],
    hc: { h1: cards(horse), p1: cards('Ad Kd 7c 8c 9d 9h') },
    hoc: { h1: cards(horse), p1: cards('Ad Kd 7c 8c 9d 9h') },
  });
  const rows = [
    hand('00000000-0000-4000-8000-000000000061', 'Js Ts 4h 5h 6c 6d'),
    hand('00000000-0000-4000-8000-000000000062', '6h 7h 8c 9d Td 4c'),
  ];
  const base = JSON.parse(
    readFileSync(
      resolve(__dirname, '../../scripts/ops/horse-hand-audit-omaha-lib/range-tables.json'),
      'utf8'
    )
  );
  const plo6 = JSON.parse(readFileSync(PLO6_TABLES, 'utf8'));
  const FAST = { M: 400, N: 600, seed: 7 };

  it("six cards are a hand the parser keeps: shown cards, and a Horse seat's own cards only", () => {
    expect(HOLE_COUNTS).toEqual([4, 5, 6]);
    const h = parseHand(rows[0]);
    expect(h.gv).toBe('plo6');
    expect(h.shown.get('h1')).toHaveLength(6);
    expect(h.shown.get('p1')).toHaveLength(6);
    expect(h.own.get('h1')).toHaveLength(6);
    // a person's cards never come in through the own-cards column
    expect(h.own.has('p1')).toBe(false);
    const seven = { ...rows[0], hc: { h1: [...cards('Js Ts 4h 5h 6c 6d'), ...cards('2h')] } };
    expect(parseHand(seven).shown.has('h1')).toBe(false);
  });

  it('the default run is unchanged: PLO4/PLO5, no PLO6 hand graded, the base tables alone', () => {
    expect(GAMES).toEqual(['plo4', 'plo5']);
    expect(parseArgs([]).games).toEqual(['plo4', 'plo5']);
    expect(buildAudit(rows, { tables: base, opts: FAST }).summary.hands).toBe(0);
    const read = (f: string) => {
      if (f === PLO6_TABLES) throw new Error('the default run must not read the PLO6 tables');
      return f === JUDGE_TABLES ? { games: ['plo4', 'plo5'], preflop: {} } : base;
    };
    const { judge, ...ranges } = loadTables(parseArgs([]), read);
    expect(ranges).toEqual(base);
    expect(judge.plo6).toBeUndefined();
  });

  it('--games plo6 is accepted, reads the six-card tables and grades the river with them', () => {
    expect(SUPPORTED_GAMES).toEqual(['plo4', 'plo5', 'plo6']);
    const o = parseArgs(['--games', 'plo6']);
    expect(o.games).toEqual(['plo6']);
    expect(() => parseArgs(['--games', 'plo7'])).toThrow(/--games takes/);
    const tables = loadTables(o);
    expect(Object.keys(tables.bettor).some((k) => k.startsWith('plo6|'))).toBe(true);
    expect(tables.bettor['plo4|flop|agg|mid|hu']).toEqual(base.bettor['plo4|flop|agg|mid|hu']);
    const out = buildAudit(rows, { tables, games: o.games, opts: FAST });
    expect(out.summary.hands).toBe(2);
    const river = (id: string) =>
      out.decisions.find(
        (d: { hand_id: string; street: string }) => d.hand_id === id && d.street === 'river'
      );
    const nuts = river('00000000-0000-4000-8000-000000000061');
    expect(nuts.tier).toBe('A');
    expect(nuts.game).toBe('plo6');
    expect(nuts.act_taken).toBe('call');
    expect(nuts.ev_taken_bb).toBeGreaterThan(0);
    expect(nuts.mtype === 'called too light' || nuts.mtype === 'paid off (river call)').toBe(false);
    const nine = river('00000000-0000-4000-8000-000000000062');
    // priced below folding, and still no verdict: nobody has measured a judge for six cards (2026-12-25)
    expect(nine.ev_taken_bb).toBeLessThan(0);
    expect(nine.verdict).toBe('CANNOT BE TOLD');
    expect(nine.cost_bb).toBe(0);
    // the opponent's range at the river came from a measured PLO6 cell, not from the uniform fallback
    expect(String(nine.opp_ranges ?? nine.ranges ?? JSON.stringify(nine))).toContain('plo6|river');
  });

  it('the bundled PLO6 tables hold every bettor and caller cell the grader can ask for, on the base scale', () => {
    expect(plo6.binEdges).toEqual(base.binEdges);
    expect(plo6.weakEdge).toBe(base.weakEdge);
    for (const st of ['flop', 'turn', 'river'])
      for (const into of ['hu', 'mw']) {
        for (const size of ['under40', 'mid', 'big', 'over']) {
          for (const line of ['agg', 'non'])
            expect(
              plo6.bettor[`plo6|${st}|${line}|${size}|${into}`],
              `${st} ${line} ${size} ${into}`
            ).toBeTruthy();
          expect(
            plo6.caller[`plo6|${st}|${size}|${into}`],
            `caller ${st} ${size} ${into}`
          ).toBeTruthy();
        }
        expect(plo6.bettor[`plo6|${st}|raise|any|${into}`], `raise ${st} ${into}`).toBeTruthy();
      }
    for (const section of ['bettor', 'caller'])
      for (const [k, c] of Object.entries(plo6[section] as Record<string, { hist: number[] }>)) {
        expect(k.startsWith('plo6|')).toBe(true);
        expect(c.hist).toHaveLength(base.binEdges.length - 1);
        expect(c.hist.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 3);
      }
  });

  it('a PLO6 table file can only add plo6 cells', () => {
    expect(() =>
      mergeGameTables(base, { ...plo6, bettor: { 'plo4|flop|agg|mid|hu': { hist: [] } } })
    ).toThrow(/another game/);
    expect(() => mergeGameTables(base, { ...plo6, binEdges: [0, 0.5, 1] })).toThrow(
      /strength bins/
    );
    const merged = mergeGameTables(base, plo6);
    for (const k of Object.keys(base.bettor)) expect(merged.bettor[k]).toBe(base.bettor[k]);
    expect(merged.version).toBe(`${base.version}+${plo6.version}`);
    // the base object is not written to
    expect(Object.keys(base.bettor).some((k) => k.startsWith('plo6|'))).toBe(false);
  });

  it('the fit names its games: PLO4/PLO5 unless told, six cards only for plo6', () => {
    expect(fitGames(undefined)).toEqual(['plo4', 'plo5']);
    expect(fitGames('plo6')).toEqual(['plo6']);
    expect(fitHoleCounts(['plo4', 'plo5'])).toEqual([4, 5]);
    expect(fitHoleCounts(['plo6'])).toEqual([6]);
    expect(() => fitGames('nlh')).toThrow(/--games takes/);
  });
});
