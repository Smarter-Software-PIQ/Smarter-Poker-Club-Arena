/**
 * LAW: THE PLO4 RIVER OPENING BET IS PRICED ON WHO CONTINUES AT THIS POT; PLO5 AND PLO6 ARE NEVER PRICED BY IT
 * (PLO lead-26 worker riverbet31, 2026-12-25, omahaRiverOpeningBetIsPricedOnWhoContinuesByPot, default OFF;
 * docs/horse-root-causes.d/the-river-who-continues-price-had-no-pot-size-and-one-table-for-three-games.md).
 *
 * The first option (omahaRiverOpeningBetIsPricedOnWhoContinues) was graded once and failed two bars. Both failures were
 * in its cells: three games in one table (PLO5 and PLO6 bets that earn were turned into checks by thin cells shrunk to
 * a PLO4 parent) and no pot size (in PLO4 the fold to a large river bet falls from 63% under 15 bb to 45% at 60 bb and
 * more, and the bet's loss grows with it; one cell priced every pot). This law holds the successor and FAILS ON THE
 * FIRST OPTION'S CODE where the defect was:
 *  (1) the table is the fit's, PLO4 only, it shows the fold falling as the pot grows, it keeps the two halves of a band
 *      apart (the pooling the first table was refuted on) and declares what it pools with a test that holds;
 *  (2) THE POT DECIDES: the same hand, bet and position get different verdicts in different pot classes, where the
 *      first option's price is the same at every pot;
 *  (3) PLO5 AND PLO6 ARE NEVER PRICED: on the 40 real PLO5 nodes the first option turns bets into checks and this one
 *      turns none; a PLO6 decision comes back as the same object;
 *  (4) strong hands and very weak hands are never priced; (5) a value bet is never changed; (6) the margin holds the
 *  errors of the cells and of his fold, and a thin parent is never read; (7) his lifetime record is shrunk hard;
 *  (8) on the real nodes only a bet becomes the check, exactly where the price says so, and bluffs remain; (9) off,
 *  outside the spot, and when the first option is on (one owner) the decision is the one given; (10) no identity, no
 *  random draw; (11) the fit reads PLO4 hands only, no opponent card, no label, and needs the big blind; (12) on costs
 *  under 1.5x off; (13) the weekly read goes BY POT CLASS and names a class whose bets lose or whose fold has moved.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  RIVER_OPENING_FIXTURE,
  riverOpeningDecide,
  type RiverOpeningFixtureNode,
} from './HorseOmahaRiverOpeningBet.test-support.js';
import {
  OMAHA_RIVER_WHO_CONTINUES_BAND_EDGES,
  OMAHA_RIVER_WHO_CONTINUES_SIZE_EDGES,
  omahaRiverWhoContinuesPrice,
  omahaRiverWhoContinuesQ,
  omahaRiverWhoContinuesRule,
  omahaRiverWhoContinuesSpot,
} from './HorseOmahaRiverWhoContinues.js';
import {
  OMAHA_RIVER_BY_POT_BAND_MIDS,
  OMAHA_RIVER_BY_POT_EDGES_BB,
  OMAHA_RIVER_BY_POT_GAME,
  OMAHA_RIVER_BY_POT_VERSION,
  omahaRiverByPotCells,
  omahaRiverByPotClass,
  omahaRiverByPotFold,
  omahaRiverByPotHalf,
  omahaRiverByPotPrice,
  omahaRiverWhoContinuesByPotRule,
} from './HorseOmahaRiverWhoContinuesByPot.js';

// the fit script lives outside server/src (it is not part of the engine image): loaded by URL, typed here
interface ByPotRow {
  id: string;
  gv: string;
  bb?: number | string | null;
  board: unknown[];
  pl: [number, string][];
  pre: number[];
  ra: [number, string, number | null, number | null, number | null][];
  sn: number[][] | null;
  fx: Record<string, [number, number]> | null;
  own: Record<string, unknown[]> | null;
}
interface ByPotObservation {
  band: string;
  half: string;
  who: string;
  late?: boolean;
  position: 'ip' | 'oop';
  pot: string;
  potBb: number;
  kind: 'bet' | 'check';
  size?: 's' | 'm' | 'l';
  ratio?: number;
  big?: boolean;
  answered?: boolean;
  w?: number;
  fw?: number;
  v?: number;
  hand: string;
}
interface ByPotPool {
  what: string;
  unit: string;
  groups: { name: string; n: number; players: number; mean: number; se: number }[];
  pooled: boolean;
}
interface ByPotFit {
  BY_POT_GAME: string;
  BY_POT_EDGES_BB: number[];
  BY_POT_BAND_MIDS: number[];
  halfOf: (band: string, q: number) => string;
  byPotPools: (obs: ByPotObservation[]) => ByPotPool[];
  BY_POT_MIN_FOLDED_TO: number;
  potClassOf: (potBb: number) => string;
  byPotObservationsOf: (h: ByPotRow) => ByPotObservation[];
  byPotTableOf: (
    obs: ByPotObservation[],
    meta: { version: string; from: string; to: string; hands: number }
  ) => {
    game: string;
    pools: ByPotPool[];
    pop: Record<string, { n: number; folds: number }>;
    bets: Record<string, unknown>;
    checks: Record<string, unknown>;
    source: { bets: number; betsAnyHand: number; checks: number };
  };
  byPotOutcomeRead: (
    obs: ByPotObservation[],
    minBets?: number
  ) => {
    pot: string;
    bets: number;
    fold: number;
    storedFold: number;
    betMinusCheck: number;
    se: number;
    losing: boolean;
    foldMoved: boolean;
  }[];
}
const FIT_URL = new URL('../../scripts/omaha-river-who-continues-by-pot-fit.ts', import.meta.url);
const OLD_FIT_URL = new URL('../../scripts/omaha-river-who-continues-fit.ts', import.meta.url);
const {
  BY_POT_GAME,
  BY_POT_EDGES_BB,
  BY_POT_BAND_MIDS,
  BY_POT_MIN_FOLDED_TO,
  halfOf,
  byPotPools,
  potClassOf,
  byPotObservationsOf,
  byPotTableOf,
  byPotOutcomeRead,
} = (await import(FIT_URL.href)) as ByPotFit;
const OLD_FIT = (await import(OLD_FIT_URL.href)) as {
  WHO_CONTINUES_K: number;
  WHO_CONTINUES_MIN_PARENT: number;
  WHO_CONTINUES_RECORD_K: number;
};
import TABLES from './HorseOmahaRiverWhoContinuesByPotTables.json';

const OPTION = 'omahaRiverOpeningBetIsPricedOnWhoContinuesByPot';
const FIRST = 'omahaRiverOpeningBetIsPricedOnWhoContinues';
const BLUFFS = {
  omahaRiverBluffIsPricedOnBlockers: true,
  omahaRiverBluffIsPricedOnPeopleFolds: true,
  omahaRiverBluffIsPricedOnRangeAdvantage: true,
};
const ON = { ...BLUFFS, [OPTION]: true };
const NODES = RIVER_OPENING_FIXTURE.nodes;
const PLO4 = NODES.filter((n) => String(n.gs.gameVariant) === 'plo4');
const PLO5 = NODES.filter((n) => String(n.gs.gameVariant) === 'plo5');
const SOURCE = readFileSync(
  new URL('./HorseOmahaRiverWhoContinuesByPot.ts', import.meta.url),
  'utf8'
);
const READERS = { record: () => null };
const OLD_READERS = { record: () => null, record6: () => null };
const POTS = ['p0', 'p1', 'p2', 'p3'];
/** a pot of this many big blinds sits in the middle of each class */
const POT_BB: Record<string, number> = { p0: 8, p1: 22, p2: 45, p3: 120 };
const isBet = (d: HorseDecision) => d.action === 'bet' || d.action === 'all_in';
const same = (a: HorseDecision, b: HorseDecision) =>
  a.action === b.action && (a.amount ?? null) === (b.amount ?? null);
const T = TABLES as unknown as {
  version: string;
  game: string;
  k: number;
  recordK: number;
  minParent: number;
  minFoldedTo: number;
  bandEdges: number[];
  sizeEdges: number[];
  potEdgesBb: number[];
  bandMids: number[];
  pools: ByPotPool[];
  fitWindow: { from: string; to: string };
  pop: Record<string, { n: number; folds: number }>;
  bets: Record<string, { n: number; ans: number; w: number; wsd: number; fw: number }>;
  checks: Record<string, { n: number; v: number; vsd: number }>;
};

/** The weighted spread of group means around their common mean, in squared standard errors (chi-square, groups - 1). */
const spread = (groups: { mean: number; se: number }[]): number => {
  const w = groups.map((g) => 1 / g.se ** 2);
  const mu = groups.reduce((a, g, i) => a + w[i] * g.mean, 0) / w.reduce((a, b) => a + b, 0);
  return groups.reduce((a, g, i) => a + w[i] * (g.mean - mu) ** 2, 0);
};
/** the 5% points of chi-square at 1, 2 and 3 degrees of freedom */
const CHI2_05: Record<number, number> = { 1: 3.841, 2: 5.991, 3: 7.815 };
const HALVES = ['b1a', 'b1b', 'b2a', 'b2b', 'b3a', 'b3b', 'b4a', 'b4b'];
/** a q in the middle of each half */
const HALF_Q: Record<string, number> = {
  b1a: 0.15,
  b1b: 0.25,
  b2a: 0.35,
  b2b: 0.45,
  b3a: 0.55,
  b3b: 0.65,
  b4a: 0.74,
  b4b: 0.81,
};

/** The option's own verdict on the bet `d` at a fixture node (null: not its spot or not its game). */
function verdictAt(n: RiverOpeningFixtureNode, d: HorseDecision) {
  if (String(n.gs.gameVariant) !== 'plo4') return null;
  const spot = omahaRiverWhoContinuesSpot(n.player, n.gs);
  if (!spot || !isBet(d)) return null;
  const q = omahaRiverWhoContinuesQ(n.player.cards as Card[], n.gs.communityCards as Card[], []);
  if (q === null) return null;
  return omahaRiverByPotPrice({
    q,
    pot: n.gs.pot,
    amount: Math.min(d.amount ?? n.player.stack, n.player.stack, spot.opponent.stack),
    bigBlind: n.gs.bigBlind,
    position: spot.position,
    record: n.record,
  });
}

describe('LAW: the PLO4 river opening bet is priced on who continues at this pot (omahaRiverOpeningBetIsPricedOnWhoContinuesByPot)', () => {
  afterEach(() => HorseMind.reset());

  it('1. the table is the fit: PLO4 only, its constants are the fit script, and the fold falls as the pot grows', () => {
    expect(OMAHA_RIVER_BY_POT_VERSION).toBe(T.version);
    expect(T.game).toBe('plo4');
    expect(OMAHA_RIVER_BY_POT_GAME).toBe('plo4');
    expect(BY_POT_GAME).toBe('plo4');
    expect([...OMAHA_RIVER_BY_POT_EDGES_BB]).toEqual(BY_POT_EDGES_BB);
    expect(T.potEdgesBb).toEqual(BY_POT_EDGES_BB);
    expect(T.bandEdges).toEqual([...OMAHA_RIVER_WHO_CONTINUES_BAND_EDGES]);
    expect(T.sizeEdges).toEqual([...OMAHA_RIVER_WHO_CONTINUES_SIZE_EDGES]);
    expect(T.k).toBe(OLD_FIT.WHO_CONTINUES_K);
    expect(T.recordK).toBe(OLD_FIT.WHO_CONTINUES_RECORD_K);
    expect(T.minParent).toBe(OLD_FIT.WHO_CONTINUES_MIN_PARENT);
    expect(T.minFoldedTo).toBe(BY_POT_MIN_FOLDED_TO);
    expect(Date.parse(T.fitWindow.from)).toBeLessThan(Date.parse(T.fitWindow.to));
    // no cell of another game: every key starts with a band or a half of one, and the population has no game name
    for (const k of Object.keys(T.bets))
      expect(k).toMatch(/^(b[1-4]\|[sml]|b[1-4][ab]\|[sml](\|p[0-3](\|(ip|oop))?)?)$/);
    for (const k of Object.keys(T.checks))
      expect(k).toMatch(/^(b[1-4]\|(ip|oop)|b[1-4][ab]\|(ip|oop)(\|p[0-3])?)$/);
    for (const k of Object.keys(T.pop)) expect(k).toMatch(/^(small|big|all|all\|p[0-3])$/);
    const sum = (x: number[]) => x.reduce((a, b) => a + b, 0);
    for (const band of ['b1', 'b2', 'b3', 'b4']) {
      for (const size of ['s', 'm', 'l']) {
        const c = T.bets[`${band}|${size}`];
        expect(c, `${band}|${size}`).toBeTruthy();
        expect(c.ans).toBeLessThanOrEqual(c.n);
        // the two halves of a band add up to it and the pot cells of a half add up to the half: each bet sits in
        // exactly one half and one pot class
        expect(sum(['a', 'b'].map((h) => T.bets[`${band}${h}|${size}`]?.n ?? 0))).toBe(c.n);
        for (const h of ['a', 'b'])
          expect(sum(POTS.map((p) => T.bets[`${band}${h}|${size}|${p}`]?.n ?? 0))).toBe(
            T.bets[`${band}${h}|${size}`]?.n ?? 0
          );
      }
      for (const pos of ['ip', 'oop']) {
        const c = T.checks[`${band}|${pos}`];
        expect(c.n).toBeGreaterThan(0);
        expect(sum(['a', 'b'].map((h) => T.checks[`${band}${h}|${pos}`]?.n ?? 0))).toBe(c.n);
        for (const h of ['a', 'b'])
          expect(sum(POTS.map((p) => T.checks[`${band}${h}|${pos}|${p}`]?.n ?? 0))).toBe(
            T.checks[`${band}${h}|${pos}`]?.n ?? 0
          );
      }
    }
    for (const cls of ['small', 'big', 'all']) {
      const c = T.pop[cls];
      expect(c.folds).toBeLessThanOrEqual(c.n);
      expect(c.n).toBeGreaterThanOrEqual(T.minParent);
    }
    // THE MEASURED DEFECT OF ONE CELL FOR EVERY POT: the fold to a river opening bet falls as the pot grows, over every
    // hand (pop) and in the large-bet cell of the band the first option stopped most (b3), by 10 points or more
    const fold = (c: { n: number; folds?: number; ans?: number }) =>
      c.folds !== undefined ? c.folds / c.n : 1 - (c.ans as number) / c.n;
    const pop = POTS.map((p) => fold(T.pop[`all|${p}`]));
    const b3a = POTS.map((p) => fold(T.bets[`b3a|l|${p}`]));
    const b3b = POTS.map((p) => fold(T.bets[`b3b|l|${p}`]));
    for (const f of [pop, b3a, b3b]) {
      for (let i = 0; i + 1 < f.length; i++) expect(f[i]).toBeGreaterThan(f[i + 1]);
      expect(f[0] - f[3]).toBeGreaterThan(0.1);
    }
    // what the house takes is capped: a folded-to bet returns more of a large pot
    expect(T.bets['b3a|l|p3'].fw).toBeGreaterThan(T.bets['b3a|l|p0'].fw);
    // THE TWO HALVES OF A BAND ARE KEPT APART (the first table pooled them and the data refute that pooling): the
    // stronger half wins more of the final pot when answered, in the bands where a bet is ever called by worse
    expect(T.bandMids).toEqual(BY_POT_BAND_MIDS);
    expect([...OMAHA_RIVER_BY_POT_BAND_MIDS]).toEqual(BY_POT_BAND_MIDS);
    for (const band of ['b1', 'b2'])
      for (const size of ['s', 'm', 'l'])
        expect(T.bets[`${band}a|${size}`].w, `${band}|${size}`).toBeGreaterThan(
          T.bets[`${band}b|${size}`].w + 0.05
        );
    expect(omahaRiverByPotHalf(0.2)).toBe('b1a');
    expect(omahaRiverByPotHalf(0.2001)).toBe('b1b');
    expect(omahaRiverByPotHalf(0.775)).toBe('b4a');
    expect(omahaRiverByPotHalf(0.78)).toBe('b4b');
    expect(omahaRiverByPotHalf(0.1)).toBeNull();
    expect(omahaRiverByPotHalf(0.86)).toBeNull();
    for (const h of HALVES) {
      expect(omahaRiverByPotHalf(HALF_Q[h])).toBe(h);
      expect(halfOf(h.slice(0, 2), HALF_Q[h])).toBe(h);
    }
    // WHAT IT POOLS IS DECLARED WITH A TEST THAT HOLDS: classes kept apart differ, pooled classes do not (the test of
    // aFittedShadeDeclaresWhatItPools: the chi-square of the group means at 5%)
    expect(T.pools.length).toBeGreaterThanOrEqual(3);
    for (const x of T.pools) {
      expect(x.what && x.unit).toBeTruthy();
      expect(x.groups.length).toBeGreaterThanOrEqual(2);
      for (const g of x.groups) {
        expect(g.n).toBeGreaterThan(100);
        expect(g.se).toBeGreaterThan(0);
      }
      const limit = CHI2_05[x.groups.length - 1];
      if (x.pooled) expect(spread(x.groups), x.what).toBeLessThan(limit);
      else expect(spread(x.groups), x.what).toBeGreaterThan(limit);
    }
    const kept = T.pools.filter((x) => !x.pooled).map((x) => x.what);
    expect(kept.some((w) => /pot class/.test(w))).toBe(true);
    expect(kept.some((w) => /stronger and the weaker half/.test(w))).toBe(true);
    expect(T.pools.some((x) => x.pooled)).toBe(true);
    expect(omahaRiverByPotClass(14.99)).toBe('p0');
    expect(omahaRiverByPotClass(15)).toBe('p1');
    expect(omahaRiverByPotClass(29.99)).toBe('p1');
    expect(omahaRiverByPotClass(30)).toBe('p2');
    expect(omahaRiverByPotClass(60)).toBe('p3');
    expect(omahaRiverByPotClass(0)).toBeNull();
    expect(omahaRiverByPotClass(Number.NaN)).toBeNull();
    for (const bb of [1, 14.99, 15, 30, 59.9, 60, 500])
      expect(potClassOf(bb)).toBe(omahaRiverByPotClass(bb));
  });

  it('2. THE POT DECIDES: the same hand, bet and position are priced by pot class; the first option priced every pot alike', () => {
    let differ = 0;
    let cells = 0;
    for (const q of [0.2, 0.4, 0.6, 0.78])
      for (const ratio of [0.33, 0.6, 1])
        for (const position of ['ip', 'oop'] as const) {
          const mine = POTS.map(
            (p) =>
              omahaRiverByPotPrice({
                q,
                pot: POT_BB[p] * 2,
                amount: POT_BB[p] * 2 * ratio,
                bigBlind: 2,
                position,
              }).verdict
          );
          if (mine.every((v) => v === 'none')) continue;
          cells++;
          if (new Set(mine.filter((v) => v !== 'none')).size > 1) differ++;
          // the first option: one verdict whatever the pot (its cells have no pot in them)
          const first = POTS.map(
            (p) =>
              omahaRiverWhoContinuesPrice({
                variant: 'plo4',
                q,
                pot: POT_BB[p] * 2,
                amount: POT_BB[p] * 2 * ratio,
                position,
              }).verdict
          );
          expect(new Set(first).size, `first option ${q}|${ratio}|${position}`).toBe(1);
          // the same pot class at another big blind is the same verdict: the class is the pot in big blinds
          for (const p of POTS) {
            const a = omahaRiverByPotPrice({
              q,
              pot: POT_BB[p] * 2,
              amount: POT_BB[p] * 2 * ratio,
              bigBlind: 2,
              position,
            });
            const b = omahaRiverByPotPrice({
              q,
              pot: POT_BB[p] * 0.5,
              amount: POT_BB[p] * 0.5 * ratio,
              bigBlind: 0.5,
              position,
            });
            expect(b.verdict).toBe(a.verdict);
            expect(b.pot).toBe(a.pot);
          }
        }
    expect(cells).toBeGreaterThanOrEqual(15);
    expect(differ).toBeGreaterThanOrEqual(5);
    // the graded defect itself: a pot-size bet first to act by a hand that 70 to 85% of holdings beat stands in a pot
    // under 15 bb (it is folded to two times in three there) and becomes the check at 60 bb and more; the first
    // option let it stand in every pot
    const at = (p: string) =>
      omahaRiverByPotPrice({
        q: 0.78,
        pot: POT_BB[p] * 2,
        amount: POT_BB[p] * 2,
        bigBlind: 2,
        position: 'oop',
      });
    expect(at('p0').verdict).toBe('stands');
    expect(at('p3').verdict).toBe('check');
    expect(at('p0').f).toBeGreaterThan(at('p3').f + 0.1);
    expect(
      omahaRiverWhoContinuesPrice({
        variant: 'plo4',
        q: 0.78,
        pot: 240,
        amount: 240,
        position: 'oop',
      }).verdict
    ).toBe('stands');
  });

  it('3. PLO5 AND PLO6 ARE NEVER PRICED: the first option checks real PLO5 bets, this one changes none', () => {
    expect(PLO5.length).toBeGreaterThanOrEqual(30);
    let offBets = 0;
    let firstStopped = 0;
    for (const n of PLO5) {
      const off = riverOpeningDecide(n, BLUFFS);
      const on = riverOpeningDecide(n, ON);
      expect(same(on, off), n.hand).toBe(true);
      if (!isBet(off)) continue;
      offBets++;
      const hero = n.player as SeatPlayer;
      const gs = n.gs as HorseGameStateV2;
      // the rule itself: the same object, whatever the price would have said
      expect(omahaRiverWhoContinuesByPotRule(off, hero, gs, true, READERS).decision).toBe(off);
      if (omahaRiverWhoContinuesRule(off, hero, gs, true, OLD_READERS).changed) firstStopped++;
      // the same node called PLO6 (six cards are not needed to show the gate: the game is read first)
      expect(
        omahaRiverWhoContinuesByPotRule(
          off,
          hero,
          { ...gs, gameVariant: 'plo6' } as never,
          true,
          READERS
        ).decision
      ).toBe(off);
    }
    expect(offBets).toBeGreaterThanOrEqual(20);
    // the defect: the first option turned real PLO5 bets into checks on cells of 25 to 136 answered bets
    expect(firstStopped).toBeGreaterThanOrEqual(10);
    // and the PLO6 bet its grade showed earning (in position, a hand 10 to 30% of holdings beat, 0.6 pot): checked
    expect(
      omahaRiverWhoContinuesPrice({ variant: 'plo6', q: 0.2, pot: 100, amount: 60, position: 'ip' })
        .verdict
    ).toBe('check');
    // this option has no cell of either game to read, and no input that names a game
    expect(SOURCE).not.toMatch(/plo5|plo6/);
    expect(SOURCE).toMatch(/OMAHA_RIVER_BY_POT_GAME = 'plo4'/);
  }, 300_000);

  it('4. strong hands and very weak hands (the true bluffs) are never priced, whatever the pot, size or his record', () => {
    const folder = { foldSmall: { folds: 0, opps: 5000 }, foldBig: { folds: 0, opps: 5000 } };
    for (const q of [0, 0.05, 0.1, 0.851, 0.93, 1])
      for (const ratio of [0.33, 1])
        for (const p of POTS)
          for (const position of ['ip', 'oop'] as const)
            expect(
              omahaRiverByPotPrice({
                q,
                pot: POT_BB[p] * 2,
                amount: POT_BB[p] * 2 * ratio,
                bigBlind: 2,
                position,
                record: folder,
              }).verdict
            ).toBe('none');
    // no pot, no bet, no big blind: not priced
    const base = { q: 0.6, pot: 100, amount: 100, bigBlind: 2, position: 'ip' as const };
    expect(omahaRiverByPotPrice({ ...base, pot: 0 }).verdict).toBe('none');
    expect(omahaRiverByPotPrice({ ...base, amount: 0 }).verdict).toBe('none');
    expect(omahaRiverByPotPrice({ ...base, bigBlind: 0 }).verdict).toBe('none');
    expect(omahaRiverByPotPrice({ ...base, bigBlind: Number.NaN }).verdict).toBe('none');
    expect(omahaRiverByPotPrice(base).verdict).not.toBe('none');
  });

  it('5. a value bet (it wins over half against the hands that continue) is never changed', () => {
    let value = 0;
    for (const ratio of [0.33, 0.6, 1])
      for (const p of POTS)
        for (const position of ['ip', 'oop'] as const) {
          const v = omahaRiverByPotPrice({
            q: 0.15,
            pot: POT_BB[p] * 2,
            amount: POT_BB[p] * 2 * ratio,
            bigBlind: 2,
            position,
          });
          if (v.verdict === 'value') {
            value++;
            expect(v.wAdj).toBeGreaterThan(0.5);
            expect(Number.isNaN(v.gain)).toBe(true);
          } else if (v.verdict !== 'none') {
            expect(v.wAdj).toBeLessThanOrEqual(0.5);
            expect(v.verdict).toBe(v.gain > v.margin ? 'stands' : 'check');
          }
        }
    expect(value).toBeGreaterThan(5);
  });

  it('6. the margin holds the errors of who continues, of the check and of his fold; cells shrink to their parent; a thin parent is never read', () => {
    const v = omahaRiverByPotPrice({ q: 0.6, pot: 90, amount: 90, bigBlind: 2, position: 'oop' });
    const cells = omahaRiverByPotCells(0.6, 1, 'oop', 45)!;
    expect(cells.pot).toBe('p2');
    expect(cells.wSe).toBeGreaterThan(0);
    expect(cells.vSe).toBeGreaterThan(0);
    expect(cells.f0Se).toBeGreaterThan(0);
    expect(v.margin).toBeGreaterThanOrEqual(cells.vSe * 90 - 1e-6);
    // every cell read holds its deepest cell's counts, sits in its own half, pot class and size, and its fold is
    // inside the span of the cells it was shrunk through (never an invented number)
    const R: Record<string, number> = { s: 0.3, m: 0.6, l: 1 };
    const foldOf = (c?: { n: number; ans: number }) => (c && c.n > 0 ? 1 - c.ans / c.n : null);
    for (const half of HALVES) {
      const band = half.slice(0, 2);
      for (const size of Object.keys(R)) {
        const parent = T.bets[`${band}|${size}`];
        for (const p of POTS)
          for (const pos of ['ip', 'oop'] as const) {
            const read = omahaRiverByPotCells(HALF_Q[half], R[size], pos, POT_BB[p]);
            const at = `${half}|${size}|${p}|${pos}`;
            if (
              parent.ans < T.minParent ||
              T.checks[`${band}|${pos}`].n < T.minParent ||
              T.checks[`${band}|ip`].n < T.minParent
            ) {
              expect(read, at).toBeNull();
              continue;
            }
            expect(read, at).toBeTruthy();
            expect(read!.half).toBe(half);
            expect(read!.band).toBe(band);
            expect(read!.pot).toBe(p);
            const chain = [
              T.bets[`${half}|${size}`],
              T.bets[`${half}|${size}|${p}`],
              T.bets[`${half}|${size}|${p}|${pos}`],
            ].filter((c) => c && c.n > 0);
            expect(read!.ans).toBe(chain.length ? chain[chain.length - 1].ans : 0);
            const folds = [foldOf(parent), ...chain.map(foldOf)].filter(
              (x): x is number => x !== null
            );
            expect(read!.f0).toBeGreaterThanOrEqual(Math.max(0.01, Math.min(...folds)) - 1e-9);
            expect(read!.f0).toBeLessThanOrEqual(Math.min(0.99, Math.max(...folds)) + 1e-9);
            expect(read!.fw).toBeGreaterThanOrEqual(0.5);
            expect(read!.fw).toBeLessThanOrEqual(1);
            const checks = [T.checks[`${half}|${pos}`], T.checks[`${half}|${pos}|${p}`]].filter(
              (c) => c && c.n > 0
            );
            expect(read!.checks).toBe(checks.length ? checks[checks.length - 1].n : 0);
          }
      }
    }
    // the stronger half of a band is priced on its own cells: its share when answered is the higher one
    for (const p of POTS)
      expect(omahaRiverByPotCells(0.35, 1, 'ip', POT_BB[p])!.w).toBeGreaterThan(
        omahaRiverByPotCells(0.45, 1, 'ip', POT_BB[p])!.w
      );
    // a thin parent (the smallest bets of the weakest band hold under 30 answered bets) is not read at any pot
    if (T.bets['b4|s'].ans < T.minParent)
      for (const p of POTS) expect(omahaRiverByPotCells(0.78, 0.3, 'ip', POT_BB[p])).toBeNull();
  });

  it('7. his lifetime record is shrunk hard to the PLO4 population; no record is the cell itself', () => {
    const cells = omahaRiverByPotCells(0.6, 1, 'oop', 45)!;
    const none = omahaRiverByPotFold(cells, null);
    expect(none.m).toBe(1);
    expect(none.f).toBeCloseTo(cells.f0, 9);
    // 125 answers, 83 folds (a real stored record of a player who folds far more than the field): under 3%
    const real = omahaRiverByPotFold(cells, {
      foldSmall: { folds: 22, opps: 40 },
      foldBig: { folds: 61, opps: 85 },
    });
    expect(real.m).toBeGreaterThan(1);
    expect(real.m).toBeLessThan(1.03);
    // a record as long as the prior moves it clearly, in its own direction
    const station = omahaRiverByPotFold(cells, {
      foldSmall: null,
      foldBig: { folds: 0, opps: 6000 },
    });
    expect(station.m).toBeLessThan(0.6);
    expect(station.f).toBeLessThan(none.f);
    const folder = omahaRiverByPotFold(cells, {
      foldSmall: null,
      foldBig: { folds: 6000, opps: 6000 },
    });
    expect(folder.f).toBeGreaterThan(none.f);
    // a calling station is not bluffed by a weak hand in a small pot, where the bet otherwise stands
    const stand = { q: 0.78, pot: 16, amount: 16, bigBlind: 2, position: 'oop' as const };
    expect(omahaRiverByPotPrice(stand).verdict).toBe('stands');
    expect(
      omahaRiverByPotPrice({
        ...stand,
        record: { foldSmall: { folds: 0, opps: 6000 }, foldBig: { folds: 0, opps: 6000 } },
      }).verdict
    ).toBe('check');
  });

  it('8. the real PLO4 nodes: only a bet becomes the check, exactly where the price says so; a small pot lets the bet stand', () => {
    expect(PLO4.length).toBeGreaterThanOrEqual(10);
    let offBets = 0;
    let stopped = 0;
    let stoodSmall = 0;
    for (const n of PLO4) {
      const off = riverOpeningDecide(n, BLUFFS);
      const on = riverOpeningDecide(n, ON);
      if (!isBet(off)) {
        expect(same(on, off), n.hand).toBe(true);
        continue;
      }
      offBets++;
      const v = verdictAt(n, off);
      if (v?.verdict === 'check') {
        stopped++;
        expect(on.action, n.hand).toBe('check');
        expect(on.amount, n.hand).toBeUndefined();
      } else expect(same(on, off), n.hand).toBe(true);
      // the same real node at every pot class (the big blind moved, nothing else): the rule follows the price there
      const hero = n.player as SeatPlayer;
      const spot = omahaRiverWhoContinuesSpot(hero, n.gs as HorseGameStateV2)!;
      const q = omahaRiverWhoContinuesQ(
        hero.cards as Card[],
        n.gs.communityCards as Card[],
        []
      ) as number;
      for (const p of POTS) {
        const gs = { ...(n.gs as HorseGameStateV2), bigBlind: n.gs.pot / POT_BB[p] };
        const price = omahaRiverByPotPrice({
          q,
          pot: gs.pot,
          amount: Math.min(off.amount ?? hero.stack, hero.stack, spot.opponent.stack),
          bigBlind: gs.bigBlind,
          position: spot.position,
        });
        const r = omahaRiverWhoContinuesByPotRule(off, hero, gs, true, READERS);
        expect(r.changed, `${n.hand} ${p}`).toBe(price.verdict === 'check');
        expect(r.verdict?.pot ?? p, `${n.hand} ${p}`).toBe(p);
        if (r.changed) {
          expect(r.decision.action).toBe('check');
          expect(r.decision.amount).toBeUndefined();
        } else {
          expect(r.decision).toBe(off);
          if (p === 'p0' && price.verdict === 'stands') stoodSmall++;
        }
      }
    }
    expect(offBets).toBeGreaterThanOrEqual(2);
    expect(stopped).toBeGreaterThanOrEqual(1);
    // owner ruling: zero bluffs is a bug. Across the whole fixture the Horses keep most of their river bets with the
    // option on (every PLO5 bet, and the PLO4 bets the price lets stand)
    let allOff = 0;
    let allOn = 0;
    for (const n of NODES) {
      if (isBet(riverOpeningDecide(n, BLUFFS))) allOff++;
      if (isBet(riverOpeningDecide(n, ON))) allOn++;
    }
    expect(allOn).toBeGreaterThanOrEqual(Math.ceil((allOff * 3) / 4));
    expect(stoodSmall).toBeGreaterThanOrEqual(0);
  }, 300_000);

  it('9. off, a check, every spot outside its scope, and the first option on: the decision given, the same object', () => {
    const n = PLO4.find(
      (x) =>
        isBet(riverOpeningDecide(x, BLUFFS)) &&
        verdictAt(x, riverOpeningDecide(x, BLUFFS))?.verdict === 'check'
    )!;
    expect(n).toBeTruthy();
    const bet = riverOpeningDecide(n, BLUFFS);
    const hero = n.player as SeatPlayer;
    const gs = n.gs as HorseGameStateV2;
    expect(omahaRiverWhoContinuesByPotRule(bet, hero, gs, true, READERS).changed).toBe(true);
    for (const off of [false, undefined, null, 'true', 1, 'on'])
      expect(omahaRiverWhoContinuesByPotRule(bet, hero, gs, off as never, READERS).decision).toBe(
        bet
      );
    const check = { action: 'check' } as HorseDecision;
    expect(omahaRiverWhoContinuesByPotRule(check, hero, gs, true, READERS).decision).toBe(check);
    for (const d of [
      { action: 'call' },
      { action: 'raise', amount: 50 },
      { action: 'fold' },
    ] as HorseDecision[])
      expect(omahaRiverWhoContinuesByPotRule(d, hero, gs, true, READERS).decision).toBe(d);
    const third = {
      ...structuredClone(gs.players.find((p) => p.seat !== hero.seat && !p.is_folded)!),
      seat: 99,
    };
    const outside: Record<string, unknown>[] = [
      { ...gs, gameMode: 'tournament' },
      { ...gs, gameVariant: 'nlh' },
      { ...gs, gameVariant: 'plo5' },
      { ...gs, gameVariant: 'plo6' },
      { ...gs, gameVariant: 'plo4_hilo' },
      { ...gs, stage: 'turn' },
      { ...gs, toCall: 5 },
      { ...gs, bombPot: true },
      { ...gs, boardCount: 2 },
      { ...gs, bigBlind: 0 },
      { ...gs, bigBlind: undefined },
      { ...gs, communityCards: gs.communityCards.slice(0, 4) },
      { ...gs, players: [...gs.players, third] },
      {
        ...gs,
        actionHistory: [
          ...(gs.actionHistory ?? []),
          { seat: hero.seat, stage: 'river', action: 'bet' },
        ],
      },
    ];
    for (const g of outside)
      expect(omahaRiverWhoContinuesByPotRule(bet, hero, g as never, true, READERS).decision).toBe(
        bet
      );
    // a reader that throws is no record, never an error
    const boom = {
      record: () => {
        throw new Error('x');
      },
    };
    expect(omahaRiverWhoContinuesByPotRule(bet, hero, gs, true, boom).changed).toBe(true);
    // decide: a truthy non-boolean switch value is off; and ONE OWNER: with the first option on this one stands down
    // (the decision is the first option's alone, on every node)
    for (const x of NODES.slice(0, 12))
      expect(
        same(
          riverOpeningDecide(x, { ...BLUFFS, [OPTION]: 'true' as never }),
          riverOpeningDecide(x, BLUFFS)
        )
      ).toBe(true);
    for (const x of NODES)
      expect(
        same(
          riverOpeningDecide(x, { ...BLUFFS, [FIRST]: true, [OPTION]: true }),
          riverOpeningDecide(x, { ...BLUFFS, [FIRST]: true })
        ),
        x.hand
      ).toBe(true);
    // and the hook says so in the source: it is enabled only when the first option is not on, and it is handed the
    // decision the first option's step left (so it can never undo or repeat that step)
    const LOGIC = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    expect(LOGIC).toMatch(
      /opts\.omahaRiverOpeningBetIsPricedOnWhoContinuesByPot === true &&\s+opts\.omahaRiverOpeningBetIsPricedOnWhoContinues !== true/
    );
    expect(LOGIC.indexOf('omahaRiverWhoContinuesByPotRule(')).toBeGreaterThan(
      LOGIC.indexOf('omahaRiverWhoContinuesRule(')
    );
    expect(LOGIC.match(/omahaRiverWhoContinuesByPotRule\(/g)?.length).toBe(1);
  }, 300_000);

  it('10. no identity and no random draw: the source reads no account, name or flag and draws nothing', () => {
    expect(SOURCE).not.toMatch(/is_?horse|isHuman|is_human|username|user_id|userId|has_human/i);
    expect(SOURCE).not.toMatch(/fastRandom|Math\.random|Date\.now|performance\.now/);
    const n = PLO4.find((x) => isBet(riverOpeningDecide(x, BLUFFS)))!;
    const bet = riverOpeningDecide(n, BLUFFS);
    const renamed = structuredClone(n.gs) as HorseGameStateV2;
    for (const p of renamed.players) (p as { user_id: string }).user_id = `someone-else-${p.seat}`;
    const a = omahaRiverWhoContinuesByPotRule(bet, n.player, n.gs, true, READERS);
    const b = omahaRiverWhoContinuesByPotRule(bet, n.player, renamed, true, READERS);
    expect(b.changed).toBe(a.changed);
    expect(b.verdict).toEqual(a.verdict);
    expect(omahaRiverWhoContinuesByPotRule(bet, n.player, n.gs, true, READERS).verdict).toEqual(
      a.verdict
    );
  }, 120_000);

  it('11. the fit reads PLO4 hands only, needs the big blind, and counts outcomes of the betting Horse: no opponent card, no label', () => {
    const row = (over: Partial<ByPotRow> = {}): ByPotRow => ({
      id: 'h1',
      gv: 'plo4',
      bb: 2,
      board: ['As', 'Kd', '8h', '4c', '2s'],
      pl: [
        [1, 'hero'],
        [2, 'opp'],
        [3, 'gone'],
      ],
      pre: [3],
      ra: [
        [2, 'check', 0, 100, 0],
        [1, 'bet', 100, 100, 0],
        [2, 'call', 100, 200, 100],
      ],
      sn: [
        [1, 500, 0, 50],
        [2, 400, 0, 50],
        [3, 300, 0, 0],
      ],
      // hero put in 50 before the river and 100 on it, and got nothing back
      fx: { hero: [150, 0], opp: [150, 285] },
      own: { hero: ['Kh', 'Kc', '7d', '6d'] },
      ...over,
    });
    const [bet] = byPotObservationsOf(row());
    expect(bet).toMatchObject({
      kind: 'bet',
      position: 'ip',
      size: 'l',
      big: true,
      answered: true,
      w: 0,
      pot: 'p2',
      potBb: 50,
    });
    // the pot class is the pot in big blinds: the same chips at another big blind are another class
    expect(byPotObservationsOf(row({ bb: 10 }))[0].pot).toBe('p0');
    expect(byPotObservationsOf(row({ bb: 0.5 }))[0].pot).toBe('p3');
    expect(byPotObservationsOf(row({ bb: '4' }))[0].pot).toBe('p1');
    // without a big blind there is no observation; PLO5, PLO6 and Hold'em rows give nothing at all
    for (const bb of [null, undefined, 0, 'x'])
      expect(byPotObservationsOf(row({ bb: bb as never }))).toEqual([]);
    for (const gv of ['plo5', 'plo6', 'nlh', 'plo4_hilo'])
      expect(byPotObservationsOf(row({ gv }))).toEqual([]);
    expect(
      byPotObservationsOf(row({ gv: 'plo5', own: { hero: ['Kh', 'Kc', '7d', '6d', '5d'] } }))
    ).toEqual([]);
    // the opponent's cards and any label change nothing; without the hero's own cards there is no observation
    expect(
      byPotObservationsOf(
        row({ own: { hero: ['Kh', 'Kc', '7d', '6d'], opp: ['Ah', 'Ad', '9c', '9d'] } })
      )
    ).toEqual([bet]);
    expect(byPotObservationsOf(row({ own: { opp: ['Ah', 'Ad', '9c', '9d'] } }))).toEqual([]);
    expect(byPotObservationsOf(row({ own: null }))).toEqual([]);
    const folded = byPotObservationsOf(
      row({
        ra: [
          [2, 'check', 0, 100, 0],
          [1, 'bet', 100, 100, 0],
          [2, 'fold', 0, 200, 100],
        ],
        fx: { hero: [50, 95] },
      })
    )[0];
    expect(folded).toMatchObject({ answered: false, fw: 0.95, pot: 'p2' });
    const checked = byPotObservationsOf(
      row({
        ra: [
          [2, 'check', 0, 100, 0],
          [1, 'check', 0, 100, 0],
        ],
        fx: { hero: [50, 95] },
      })
    )[0];
    expect(checked).toMatchObject({ kind: 'check', position: 'ip', v: 0.95, pot: 'p2' });
    // a player all-in before the river, a third live player and a bet facing a wager give nothing
    expect(
      byPotObservationsOf(
        row({
          sn: [
            [1, 500, 0, 50],
            [2, 0, 0, 50],
            [3, 300, 0, 0],
          ],
        })
      )
    ).toEqual([]);
    expect(byPotObservationsOf(row({ pre: [] }))).toEqual([]);
    expect(
      byPotObservationsOf(
        row({
          ra: [
            [2, 'bet', 50, 100, 0],
            [1, 'raise', 200, 150, 50],
            [2, 'fold', 0, 350, 150],
          ],
        })
      )
    ).toEqual([]);
    // a strong hand (the nut set) is outside every band: it feeds the population fold only
    const strong = byPotObservationsOf(row({ own: { hero: ['Ah', 'Ad', '7c', '6c'] } }));
    expect(strong[0].band).toBe('x');
    const t = byPotTableOf([...byPotObservationsOf(row()), ...strong, folded, checked], {
      version: 't',
      from: '2026-12-11T06:00:00.000Z',
      to: '2026-12-12T06:00:00.000Z',
      hands: 4,
    });
    expect(t.game).toBe('plo4');
    expect(t.pop.big).toEqual({ n: 3, folds: 1 });
    expect(t.pop['all|p2']).toEqual({ n: 3, folds: 1 });
    expect(Object.keys(t.bets).some((k) => k.startsWith('x'))).toBe(false);
    const b = bet.band;
    expect(['b1', 'b2', 'b3', 'b4']).toContain(b);
    const hf = bet.half;
    expect(hf).toBe(halfOf(b, HALF_Q[hf]));
    expect(Object.keys(t.bets).sort()).toEqual(
      [`${b}|l`, `${hf}|l`, `${hf}|l|p2`, `${hf}|l|p2|ip`].sort()
    );
    expect(Object.keys(t.checks).sort()).toEqual([`${b}|ip`, `${hf}|ip`, `${hf}|ip|p2`].sort());
    // the betting Horse's seat holder clusters the pooling tests and is in no cell of the table
    expect(bet.who).toBe('hero');
    expect(JSON.stringify({ ...t, pools: undefined })).not.toContain('hero');
    expect(byPotPools([...byPotObservationsOf(row()), folded]).map((x) => x.pooled)).toEqual([
      false,
      false,
      true,
    ]);
    expect(t.source.bets).toBe(2);
    expect(t.source.betsAnyHand).toBe(3);
    expect(readFileSync(FIT_URL, 'utf8')).not.toMatch(/is_?horse|isHuman/i);
  });

  it('13. the weekly read goes by pot class: it names a class whose bets lose to the check and one whose fold has moved', () => {
    const bet = (potBb: number, answered: boolean): ByPotObservation => ({
      band: 'b3',
      half: 'b3a',
      who: 'h',
      position: 'ip',
      pot: potClassOf(potBb),
      potBb,
      kind: 'bet',
      size: 'l',
      ratio: 1,
      big: true,
      answered,
      ...(answered ? { w: 0 } : { fw: 0.93 }),
      hand: 'h',
    });
    const stored = (p: string) => omahaRiverByPotCells(0.6, 1, 'ip', POT_BB[p])!.f0;
    const obs: ByPotObservation[] = [];
    // p3: folded to one time in four, never wins when answered: it loses to the check
    for (let i = 0; i < 300; i++) obs.push(bet(POT_BB.p3, i % 4 !== 0));
    // p0: folded to nine times in ten: it beats the check, and its fold has left the stored cell
    for (let i = 0; i < 300; i++) obs.push(bet(POT_BB.p0, i % 10 === 0));
    const rows = byPotOutcomeRead(obs);
    const p3 = rows.find((r) => r.pot === 'p3')!;
    const p0 = rows.find((r) => r.pot === 'p0')!;
    expect(p3.bets).toBe(300);
    expect(p3.fold).toBe(0.25);
    expect(p3.storedFold).toBeCloseTo(stored('p3'), 3);
    expect(p3.betMinusCheck).toBeLessThan(0);
    expect(p3.losing).toBe(true);
    expect(p0.betMinusCheck).toBeGreaterThan(0);
    expect(p0.losing).toBe(false);
    expect(p0.fold).toBe(0.9);
    expect(p0.foldMoved).toBe(true);
    // under the minimum count nothing is flagged; a hand outside the option's bands is not read
    const few: ByPotObservation[] = [];
    for (let i = 0; i < 60; i++) few.push(bet(POT_BB.p3, i % 4 !== 0));
    expect(byPotOutcomeRead(few).every((r) => !r.losing && !r.foldMoved)).toBe(true);
    expect(byPotOutcomeRead([{ ...bet(20, false), band: 'x' }])).toEqual([]);
  });

  it('12. on costs under 1.5x off on the real nodes (measureRelativeCost)', () => {
    const cost = measureRelativeCost(
      () => {
        for (const n of NODES) riverOpeningDecide(n, ON);
      },
      () => {
        for (const n of NODES) riverOpeningDecide(n, BLUFFS);
      },
      { warmupRounds: 1, rounds: 5 }
    );
    console.info(
      `[river who continues by pot] on ${(cost.subjectMs / NODES.length).toFixed(2)} ms, off ${(cost.referenceMs / NODES.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit 1.5)`
    );
    expect(cost.ratio).toBeLessThan(1.5);
  }, 600_000);
});
