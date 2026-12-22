/**
 * LAW: A RIVER OPENING BET IS NOT A BLUFF BECAUSE IT WINS UNDER HALF WHEN CALLED; IT IS PRICED ON WHO CONTINUES
 * (PLO lead-24 worker omahabluff25, 2026-12-22, omahaRiverOpeningBetIsPricedOnWhoContinues, default OFF;
 * docs/horse-root-causes.d/the-river-bluff-classifier-looked-only-at-wins-under-half-when-called.md).
 *
 * The live river opening price (HorseOmahaRiverOpeningBet.ts) calls a bet a bluff whenever its model Horse wins under
 * half when called, and bets it when the model's EV clears the fold rate's sampling error. Audit omahariver25
 * (2026-12-22): 93% of the bluff rules' river bets held a pair or better; against Horse opponents with every card
 * known the middling ones lost 8.8 +/- 1.6 bb a bet to the check, the very weak ones broke even. Nothing compared
 * the model's inputs with outcomes: the fold it priced for a bet over 3/4 pot was 0.70 where 0.55 really folded.
 *
 * This law holds the option that prices such a bet on measured outcomes: (1) the table is the fit's; (2) q is the
 * exact share of holdings that beat the hand; (3) "wins under half when called" does not decide: some such bets stand
 * and some become the check, on the price; (4) strong hands and very weak hands are never touched; (5) a value bet is
 * never touched; (6) the margin holds the errors of who continues, of the check and of his fold; (7) his lifetime
 * record is shrunk hard; (8) on 57 real audited river nodes the option only ever turns a bet into the check, exactly
 * where its price says so, and the Horses keep bluffing; (9) off, and outside the spot, the decision given comes
 * back as the same object; (10) no identity, no random draw; (11) the fit reads no opponent card and no label;
 * (12) on costs under 1.5x off; (13) the weekly read of real outcomes names a band whose bets lose to the check.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  RIVER_OPENING_FIXTURE,
  cards,
  riverOpeningDecide,
  type RiverOpeningFixtureNode,
} from './HorseOmahaRiverOpeningBet.test-support.js';
import {
  OMAHA_RIVER_WHO_CONTINUES_BAND_EDGES,
  OMAHA_RIVER_WHO_CONTINUES_SIZE_EDGES,
  OMAHA_RIVER_WHO_CONTINUES_VERSION,
  omahaRiverWhoContinuesBand,
  omahaRiverWhoContinuesCells,
  omahaRiverWhoContinuesFold,
  omahaRiverWhoContinuesPrice,
  omahaRiverWhoContinuesQ,
  omahaRiverWhoContinuesRule,
  omahaRiverWhoContinuesShare,
  omahaRiverWhoContinuesSize,
  omahaRiverWhoContinuesSpot,
} from './HorseOmahaRiverWhoContinues.js';

// the fit script lives outside server/src (it is not part of the engine image): loaded by URL, typed here
interface WhoContinuesRow {
  id: string;
  gv: string;
  board: unknown[];
  pl: [number, string][];
  pre: number[];
  ra: [number, string, number | null, number | null, number | null][];
  sn: number[][] | null;
  fx: Record<string, [number, number]> | null;
  own: Record<string, unknown[]> | null;
}
interface WhoContinuesObservation {
  game: string;
  band: string;
  position: 'ip' | 'oop';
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
interface WhoContinuesFit {
  WHO_CONTINUES_BAND_EDGES: number[];
  WHO_CONTINUES_K: number;
  WHO_CONTINUES_MIN_PARENT: number;
  WHO_CONTINUES_RECORD_K: number;
  WHO_CONTINUES_SIZE_EDGES: number[];
  observationsOf: (h: WhoContinuesRow) => WhoContinuesObservation[];
  tableOf: (
    obs: WhoContinuesObservation[],
    meta: { version: string; from: string; to: string; hands: number }
  ) => {
    pop: Record<string, { n: number; folds: number }>;
    bets: Record<string, unknown>;
    source: { bets: number; betsAnyHand: number };
  };
  whoContinuesOutcomeRead: (
    obs: WhoContinuesObservation[],
    minBets?: number
  ) => {
    band: string;
    bets: number;
    fold: number;
    betMinusCheck: number;
    se: number;
    losing: boolean;
  }[];
}
const FIT_URL = new URL('../../scripts/omaha-river-who-continues-fit.ts', import.meta.url);
const {
  WHO_CONTINUES_BAND_EDGES,
  WHO_CONTINUES_K,
  WHO_CONTINUES_MIN_PARENT,
  WHO_CONTINUES_RECORD_K,
  WHO_CONTINUES_SIZE_EDGES,
  observationsOf,
  tableOf,
  whoContinuesOutcomeRead,
} = (await import(FIT_URL.href)) as WhoContinuesFit;
import TABLES from './HorseOmahaRiverWhoContinuesTables.json';

const OPTION = 'omahaRiverOpeningBetIsPricedOnWhoContinues';
const BLUFFS = {
  omahaRiverBluffIsPricedOnBlockers: true,
  omahaRiverBluffIsPricedOnPeopleFolds: true,
  omahaRiverBluffIsPricedOnRangeAdvantage: true,
};
const ON = { ...BLUFFS, [OPTION]: true };
const NODES = RIVER_OPENING_FIXTURE.nodes;
const SOURCE = readFileSync(new URL('./HorseOmahaRiverWhoContinues.ts', import.meta.url), 'utf8');
const READERS = { record: () => null, record6: () => null };
const isBet = (d: HorseDecision) => d.action === 'bet' || d.action === 'all_in';
const same = (a: HorseDecision, b: HorseDecision) =>
  a.action === b.action && (a.amount ?? null) === (b.amount ?? null);

/** The option's own verdict on the bet `d` at a fixture node (null: not its spot). */
function verdictAt(n: RiverOpeningFixtureNode, d: HorseDecision) {
  const spot = omahaRiverWhoContinuesSpot(n.player, n.gs);
  if (!spot || !isBet(d)) return null;
  const q = omahaRiverWhoContinuesQ(n.player.cards as Card[], n.gs.communityCards as Card[], []);
  if (q === null) return null;
  return omahaRiverWhoContinuesPrice({
    variant: String(n.gs.gameVariant),
    q,
    pot: n.gs.pot,
    amount: Math.min(d.amount ?? n.player.stack, n.player.stack, spot.opponent.stack),
    position: spot.position,
    record: n.record,
  });
}

describe('LAW: the river opening bet is priced on who continues (omahaRiverOpeningBetIsPricedOnWhoContinues)', () => {
  afterEach(() => HorseMind.reset());

  it('1. the table is the fit: its constants are the fit script, every parent the engine reads is in it', () => {
    const T = TABLES as unknown as {
      version: string;
      k: number;
      recordK: number;
      minParent: number;
      bandEdges: number[];
      sizeEdges: number[];
      fitWindow: { from: string; to: string };
      pop: Record<string, { n: number; folds: number }>;
      bets: Record<string, { n: number; ans: number; w: number; wsd: number; fw: number }>;
      checks: Record<string, { n: number; v: number; vsd: number }>;
    };
    expect(OMAHA_RIVER_WHO_CONTINUES_VERSION).toBe(T.version);
    expect([...OMAHA_RIVER_WHO_CONTINUES_BAND_EDGES]).toEqual(WHO_CONTINUES_BAND_EDGES);
    expect([...OMAHA_RIVER_WHO_CONTINUES_SIZE_EDGES]).toEqual(WHO_CONTINUES_SIZE_EDGES);
    expect(T.bandEdges).toEqual(WHO_CONTINUES_BAND_EDGES);
    expect(T.sizeEdges).toEqual(WHO_CONTINUES_SIZE_EDGES);
    expect(T.k).toBe(WHO_CONTINUES_K);
    expect(T.recordK).toBe(WHO_CONTINUES_RECORD_K);
    expect(T.minParent).toBe(WHO_CONTINUES_MIN_PARENT);
    expect(Date.parse(T.fitWindow.from)).toBeLessThan(Date.parse(T.fitWindow.to));
    for (const band of ['b1', 'b2', 'b3', 'b4']) {
      for (const size of ['s', 'm', 'l']) {
        const c = T.bets[`all|${band}|${size}`];
        expect(c, `${band}|${size}`).toBeTruthy();
        expect(c.ans).toBeLessThanOrEqual(c.n);
        expect(c.w).toBeGreaterThanOrEqual(0);
        expect(c.w).toBeLessThanOrEqual(1);
      }
      for (const pos of ['ip', 'oop']) expect(T.checks[`all|${band}|${pos}`].n).toBeGreaterThan(0);
    }
    for (const game of ['plo4', 'plo5', 'plo6'])
      for (const cls of ['small', 'big', 'all']) {
        const c = T.pop[`${game}|${cls}`];
        expect(c.folds).toBeLessThanOrEqual(c.n);
        expect(c.n).toBeGreaterThanOrEqual(T.minParent);
      }
    // the measured picture the option stands on: the weaker the band, the less a bet wins when answered
    const w = (band: string) => T.bets[`all|${band}|l`].w;
    expect(w('b1')).toBeGreaterThan(w('b2'));
    expect(w('b2')).toBeGreaterThan(w('b3'));
    expect(w('b3')).toBeGreaterThanOrEqual(w('b4'));
  });

  it('2. q is the exact share of holdings that beat the hand: the nuts 0, air near 1, six cards counted', () => {
    const board = cards('AsKsQs2d3c');
    expect(omahaRiverWhoContinuesQ(cards('JsTs9h8h'), board, [])).toBe(0);
    const air = omahaRiverWhoContinuesQ(cards('7h6h5d4c'), cards('AsKsQs9d9c'), []) as number;
    expect(air).toBeGreaterThan(0.85);
    const set = omahaRiverWhoContinuesQ(cards('AhAd7c6c'), cards('AsKd8h4c2s'), []) as number;
    expect(set).toBeGreaterThanOrEqual(0);
    expect(set).toBeLessThan(0.1);
    const six = omahaRiverWhoContinuesQ(cards('AhAd7c6c5d9s'), cards('AsKd8h4c2s'), []) as number;
    expect(six).toBeGreaterThanOrEqual(set);
    // a dead card that made a better hand lowers q; a board card in the hand, or 3 cards, is no hand
    const two = cards('KhKc7d6d');
    const b2 = cards('AsKd8h4c2s');
    const open = omahaRiverWhoContinuesQ(two, b2, []) as number;
    const dead = omahaRiverWhoContinuesQ(two, b2, cards('AhAd')) as number;
    expect(dead).toBeLessThan(open);
    expect(omahaRiverWhoContinuesQ(cards('AsKhQh'), b2, [])).toBeNull();
    expect(omahaRiverWhoContinuesQ(cards('AsKhQhJh'), b2, [])).toBeNull();
    expect(omahaRiverWhoContinuesBand(0.1)).toBeNull();
    expect(omahaRiverWhoContinuesBand(0.1001)).toBe('b1');
    expect(omahaRiverWhoContinuesBand(0.85)).toBe('b4');
    expect(omahaRiverWhoContinuesBand(0.8501)).toBeNull();
    expect(omahaRiverWhoContinuesSize(0.4)).toBe('s');
    expect(omahaRiverWhoContinuesSize(0.75)).toBe('m');
    expect(omahaRiverWhoContinuesSize(1)).toBe('l');
  });

  it('3. "wins under half when called" does not decide: of such bets some stand and some become the check', () => {
    const verdicts = new Map<string, string>();
    for (const variant of ['plo4', 'plo5', 'plo6'])
      for (const q of [0.2, 0.4, 0.6, 0.78])
        for (const ratio of [0.33, 0.6, 1])
          for (const position of ['ip', 'oop'] as const) {
            const v = omahaRiverWhoContinuesPrice({
              variant,
              q,
              pot: 100,
              amount: 100 * ratio,
              position,
            });
            if (v.verdict === 'none' || v.verdict === 'value') continue;
            expect(v.wAdj).toBeLessThanOrEqual(0.5);
            expect(v.verdict).toBe(v.gain > v.margin ? 'stands' : 'check');
            verdicts.set(`${variant}|${q}|${ratio}|${position}`, v.verdict);
          }
    const all = [...verdicts.values()];
    expect(all.filter((x) => x === 'check').length).toBeGreaterThan(5);
    expect(all.filter((x) => x === 'stands').length).toBeGreaterThan(5);
    // the audited defect itself: a PLO4 pot-size bet by a hand that half to 70% of holdings beat becomes the check
    // in position, where the check ends the hand
    expect(verdicts.get('plo4|0.6|1|ip')).toBe('check');
  });

  it('4. strong hands and very weak hands (the true bluffs) are never priced, whatever the size or his record', () => {
    const folder = { foldSmall: { folds: 0, opps: 5000 }, foldBig: { folds: 0, opps: 5000 } };
    for (const variant of ['plo4', 'plo5', 'plo6'])
      for (const q of [0, 0.05, 0.1, 0.851, 0.93, 1])
        for (const ratio of [0.33, 1])
          for (const position of ['ip', 'oop'] as const)
            expect(
              omahaRiverWhoContinuesPrice({
                variant,
                q,
                pot: 100,
                amount: 100 * ratio,
                position,
                record: folder,
                record6: { folds: 0, opps: 5000 },
              }).verdict
            ).toBe('none');
    // Hold'em, an unknown game and a missing pot are not priced either
    expect(
      omahaRiverWhoContinuesPrice({ variant: 'nlh', q: 0.6, pot: 100, amount: 100, position: 'ip' })
        .verdict
    ).toBe('none');
    expect(
      omahaRiverWhoContinuesPrice({ variant: 'plo4', q: 0.6, pot: 0, amount: 100, position: 'ip' })
        .verdict
    ).toBe('none');
  });

  it('5. a value bet (it wins over half against the hands that continue) is never changed', () => {
    let value = 0;
    for (const variant of ['plo4', 'plo5'])
      for (const ratio of [0.33, 1])
        for (const position of ['ip', 'oop'] as const) {
          const v = omahaRiverWhoContinuesPrice({
            variant,
            q: 0.15,
            pot: 100,
            amount: 100 * ratio,
            position,
          });
          if (v.verdict === 'value') {
            value++;
            expect(v.wAdj).toBeGreaterThan(0.5);
          }
        }
    expect(value).toBeGreaterThan(0);
    // who continues against HIS fold: more folds than the cell take the hands the Horse beats first; fewer folds
    // bring back the better hands first
    const cells = { w: 0.3, f0: 0.5, c: 0.4 };
    expect(omahaRiverWhoContinuesShare(cells, 0.3, 0.5)).toBeCloseTo(0.3, 9);
    expect(omahaRiverWhoContinuesShare(cells, 0.3, 0.6)).toBeCloseTo(0.05 / 0.4, 9);
    expect(omahaRiverWhoContinuesShare(cells, 0.3, 0.7)).toBe(0);
    // Bf = (1 - 0.4) - 0.5 x 0.7 = 0.25: the first 0.25 of extra continuing hands are better hands
    expect(omahaRiverWhoContinuesShare(cells, 0.3, 0.3)).toBeCloseTo(0.15 / 0.7, 9);
    expect(omahaRiverWhoContinuesShare(cells, 0.3, 0.2)).toBeCloseTo((0.15 + 0.05) / 0.8, 9);
  });

  it('6. the margin holds the errors of who continues, of the check and of his fold, not the fold alone', () => {
    const v = omahaRiverWhoContinuesPrice({
      variant: 'plo4',
      q: 0.6,
      pot: 100,
      amount: 100,
      position: 'oop',
    });
    const cells = omahaRiverWhoContinuesCells('plo4', 0.6, 1, 'oop')!;
    expect(cells.wSe).toBeGreaterThan(0);
    expect(cells.vSe).toBeGreaterThan(0);
    expect(cells.f0Se).toBeGreaterThan(0);
    // the check's error alone is inside the margin, and so is the fold's own
    expect(v.margin).toBeGreaterThanOrEqual(cells.vSe * 100 - 1e-6);
    const slope = Math.abs(cells.fw * 100 - (v.wAdj * 300 - 100));
    expect(v.margin).toBeGreaterThan(v.fSe * slope * 0.5);
    expect(v.margin).toBeGreaterThan(Math.hypot(cells.vSe * 100, 0) - 1e-6);
    // a parent too thin to read is never read (no change), and a thin game cell reads its parent
    const T = TABLES as unknown as {
      minParent: number;
      bets: Record<string, { n: number; ans: number }>;
    };
    const Q: Record<string, number> = { b1: 0.2, b2: 0.4, b3: 0.6, b4: 0.78 };
    const R: Record<string, number> = { s: 0.3, m: 0.6, l: 1 };
    for (const band of Object.keys(Q))
      for (const size of Object.keys(R)) {
        const parent = T.bets[`all|${band}|${size}`];
        for (const game of ['plo4', 'plo5', 'plo6']) {
          const read = omahaRiverWhoContinuesCells(game, Q[band], R[size], 'ip');
          if (parent.ans < T.minParent) expect(read, `${game}|${band}|${size}`).toBeNull();
          else {
            expect(read, `${game}|${band}|${size}`).toBeTruthy();
            expect(read!.ans).toBe(
              T.bets[`${game}|${band}|${size}|ip`]?.ans ??
                T.bets[`${game}|${band}|${size}`]?.ans ??
                0
            );
            expect(read!.wSe).toBeGreaterThan(0);
          }
        }
      }
  });

  it('7. his lifetime record is shrunk hard to the population of his game; no record is the cell itself', () => {
    const cells = omahaRiverWhoContinuesCells('plo4', 0.6, 1, 'oop')!;
    const none = omahaRiverWhoContinuesFold('plo4', cells, null, null);
    expect(none.m).toBe(1);
    expect(none.f).toBeCloseTo(cells.f0, 9);
    // 85 answers, 61 folds to big bets (a real stored record): the fold moves by under 2%
    const real = omahaRiverWhoContinuesFold(
      'plo4',
      cells,
      { foldSmall: { folds: 22, opps: 40 }, foldBig: { folds: 61, opps: 85 } },
      null
    );
    expect(real.m).toBeGreaterThan(1);
    expect(real.m).toBeLessThan(1.02);
    // a record as long as the prior moves it clearly, in its own direction
    const station = omahaRiverWhoContinuesFold(
      'plo4',
      cells,
      { foldSmall: null, foldBig: { folds: 0, opps: 6000 } },
      null
    );
    expect(station.m).toBeLessThan(0.6);
    expect(station.f).toBeLessThan(none.f);
    // PLO6 reads the one-class record
    const six = omahaRiverWhoContinuesCells('plo6', 0.6, 1, 'ip')!;
    expect(omahaRiverWhoContinuesFold('plo6', six, null, null).m).toBe(1);
    expect(omahaRiverWhoContinuesFold('plo6', six, null, { folds: 0, opps: 6000 }).m).toBeLessThan(
      0.6
    );
    // a calling station is not bluffed by a middling hand; an over-folder is bluffed by a weak one
    const call = { foldSmall: { folds: 0, opps: 6000 }, foldBig: { folds: 0, opps: 6000 } };
    expect(
      omahaRiverWhoContinuesPrice({
        variant: 'plo4',
        q: 0.78,
        pot: 100,
        amount: 100,
        position: 'oop',
        record: call,
      }).verdict
    ).toBe('check');
  });

  it('8. 57 real audited river nodes: only a bet becomes the check, exactly where the price says so; bluffs remain', () => {
    let offBets = 0;
    let stopped = 0;
    let keptNonValue = 0;
    let keptOutside = 0;
    for (const n of NODES) {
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
      } else {
        expect(same(on, off), n.hand).toBe(true);
        if (v?.verdict === 'stands') keptNonValue++;
        if (!v || v.verdict === 'none') keptOutside++;
      }
    }
    // the fixture's own counts on this table (it is in the law so a refit that empties the option is seen)
    expect(offBets).toBeGreaterThanOrEqual(25);
    expect(stopped).toBeGreaterThanOrEqual(5);
    expect(keptNonValue).toBeGreaterThanOrEqual(5);
    expect(keptOutside).toBeGreaterThanOrEqual(1);
    // owner ruling: zero bluffs is a bug
    expect(offBets - stopped).toBeGreaterThanOrEqual(Math.ceil(offBets / 4));
  }, 300_000);

  it('9. off, a check, and every spot outside its scope: the decision given, the same object', () => {
    const n = NODES.find(
      (x) =>
        isBet(riverOpeningDecide(x, BLUFFS)) &&
        verdictAt(x, riverOpeningDecide(x, BLUFFS))?.verdict === 'check'
    )!;
    expect(n).toBeTruthy();
    const bet = riverOpeningDecide(n, BLUFFS);
    const hero = n.player as SeatPlayer;
    const gs = n.gs as HorseGameStateV2;
    expect(omahaRiverWhoContinuesRule(bet, hero, gs, true, READERS).changed).toBe(true);
    for (const off of [false, undefined, null, 'true', 1, 'on'])
      expect(omahaRiverWhoContinuesRule(bet, hero, gs, off as never, READERS).decision).toBe(bet);
    const check = { action: 'check' } as HorseDecision;
    expect(omahaRiverWhoContinuesRule(check, hero, gs, true, READERS).decision).toBe(check);
    for (const d of [
      { action: 'call' },
      { action: 'raise', amount: 50 },
      { action: 'fold' },
    ] as HorseDecision[])
      expect(omahaRiverWhoContinuesRule(d, hero, gs, true, READERS).decision).toBe(d);
    const third = {
      ...structuredClone(gs.players.find((p) => p.seat !== hero.seat && !p.is_folded)!),
      seat: 99,
    };
    const outside: Record<string, unknown>[] = [
      { ...gs, gameMode: 'tournament' },
      { ...gs, gameVariant: 'nlh' },
      { ...gs, gameVariant: 'plo5_hilo' },
      { ...gs, stage: 'turn' },
      { ...gs, toCall: 5 },
      { ...gs, bombPot: true },
      { ...gs, boardCount: 2 },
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
      expect(omahaRiverWhoContinuesRule(bet, hero, g as never, true, READERS).decision).toBe(bet);
    // a reader that throws is no record, never an error
    const boom = {
      record: () => {
        throw new Error('x');
      },
      record6: () => {
        throw new Error('x');
      },
    };
    expect(omahaRiverWhoContinuesRule(bet, hero, gs, true, boom).changed).toBe(true);
    // decide: a truthy non-boolean switch value is off
    for (const x of NODES.slice(0, 12))
      expect(
        same(
          riverOpeningDecide(x, { ...BLUFFS, [OPTION]: 'true' as never }),
          riverOpeningDecide(x, BLUFFS)
        )
      ).toBe(true);
  }, 300_000);

  it('10. no identity and no random draw: the source reads no account, name or flag and draws nothing', () => {
    expect(SOURCE).not.toMatch(/is_?horse|isHuman|is_human|username|user_id|userId|has_human/i);
    expect(SOURCE).not.toMatch(/fastRandom|Math\.random|Date\.now|performance\.now/);
    const n = NODES.find((x) => isBet(riverOpeningDecide(x, BLUFFS)))!;
    const bet = riverOpeningDecide(n, BLUFFS);
    const renamed = structuredClone(n.gs) as HorseGameStateV2;
    for (const p of renamed.players) (p as { user_id: string }).user_id = `someone-else-${p.seat}`;
    const a = omahaRiverWhoContinuesRule(bet, n.player, n.gs, true, READERS);
    const b = omahaRiverWhoContinuesRule(bet, n.player, renamed, true, READERS);
    expect(b.changed).toBe(a.changed);
    expect(b.verdict).toEqual(a.verdict);
    expect(omahaRiverWhoContinuesRule(bet, n.player, n.gs, true, READERS).verdict).toEqual(
      a.verdict
    );
  }, 120_000);

  it('11. the fit counts outcomes of the betting Horse only: no opponent card, no label, each hand once', () => {
    const row = (over: Partial<WhoContinuesRow> = {}): WhoContinuesRow => ({
      id: 'h1',
      gv: 'plo4',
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
    const [bet] = observationsOf(row());
    expect(bet).toMatchObject({
      game: 'plo4',
      kind: 'bet',
      position: 'ip',
      size: 'l',
      big: true,
      answered: true,
      w: 0,
    });
    // the opponent's cards and any label change nothing; without the hero's own cards there is no observation
    expect(
      observationsOf(
        row({ own: { hero: ['Kh', 'Kc', '7d', '6d'], opp: ['Ah', 'Ad', '9c', '9d'] } })
      )
    ).toEqual([bet]);
    expect(observationsOf(row({ own: { opp: ['Ah', 'Ad', '9c', '9d'] } }))).toEqual([]);
    expect(observationsOf(row({ own: null }))).toEqual([]);
    // a won call: the whole final pot; a folded-to bet: the pot less the rake; a check: the river net over the pot
    expect(observationsOf(row({ fx: { hero: [150, 285] } }))[0].w).toBeCloseTo(285 / 300, 9);
    const folded = observationsOf(
      row({
        ra: [
          [2, 'check', 0, 100, 0],
          [1, 'bet', 100, 100, 0],
          [2, 'fold', 0, 200, 100],
        ],
        fx: { hero: [50, 95] },
      })
    )[0];
    expect(folded).toMatchObject({ answered: false, fw: 0.95 });
    const checked = observationsOf(
      row({
        ra: [
          [2, 'check', 0, 100, 0],
          [1, 'check', 0, 100, 0],
        ],
        fx: { hero: [50, 95] },
      })
    )[0];
    expect(checked).toMatchObject({ kind: 'check', position: 'ip', v: 0.95 });
    // first to act is out of position; a player all-in before the river, a third live player, a tournament-free
    // other game and a bet facing a wager give nothing
    expect(
      observationsOf(
        row({
          ra: [
            [1, 'bet', 40, 100, 0],
            [2, 'fold', 0, 140, 40],
          ],
          fx: { hero: [50, 95] },
        })
      )[0]
    ).toMatchObject({
      position: 'oop',
      size: 's',
      big: false,
    });
    expect(
      observationsOf(
        row({
          sn: [
            [1, 500, 0, 50],
            [2, 0, 0, 50],
            [3, 300, 0, 0],
          ],
        })
      )
    ).toEqual([]);
    expect(observationsOf(row({ pre: [] }))).toEqual([]);
    expect(observationsOf(row({ gv: 'nlh' }))).toEqual([]);
    expect(
      observationsOf(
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
    const strong = observationsOf(row({ own: { hero: ['Ah', 'Ad', '7c', '6c'] } }));
    expect(strong[0].band).toBe('x');
    const t = tableOf([...observationsOf(row()), ...strong, folded, checked], {
      version: 't',
      from: '2026-12-09T06:00:00.000Z',
      to: '2026-12-10T06:00:00.000Z',
      hands: 4,
    });
    expect(t.pop['plo4|big']).toEqual({ n: 3, folds: 1 });
    expect(Object.keys(t.bets).some((k) => k.includes('|x|'))).toBe(false);
    expect(t.source.bets).toBe(2);
    expect(t.source.betsAnyHand).toBe(3);
    expect(readFileSync(FIT_URL, 'utf8')).not.toMatch(/is_?horse|isHuman/i);
  });

  it('13. the weekly read names a band whose bets lose to the check, and stays quiet on one that does not', () => {
    const bet = (band: string, answered: boolean, w: number): WhoContinuesObservation => ({
      game: 'plo4',
      band,
      position: 'ip',
      kind: 'bet',
      size: 'l',
      ratio: 1,
      big: true,
      answered,
      ...(answered ? { w } : { fw: 0.93 }),
      hand: 'h',
    });
    const obs: WhoContinuesObservation[] = [];
    // b3: half folded to, never wins when answered: 0.5 x 0.93 - 0.5 x 1 = -0.035 before the check's value
    for (let i = 0; i < 300; i++) obs.push(bet('b3', i % 2 === 0, 0));
    // b4: folded to four times in five
    for (let i = 0; i < 300; i++) obs.push(bet('b4', i % 5 === 0, 0));
    const rows = whoContinuesOutcomeRead(obs);
    const b3 = rows.find((r) => r.band === 'b3')!;
    const b4 = rows.find((r) => r.band === 'b4')!;
    expect(b3.bets).toBe(300);
    expect(b3.fold).toBe(0.5);
    expect(b3.betMinusCheck).toBeLessThan(0);
    expect(b3.losing).toBe(true);
    expect(b4.betMinusCheck).toBeGreaterThan(0);
    expect(b4.losing).toBe(false);
    // under the minimum count nothing is called losing; a band outside the option's bands is not read
    const few: WhoContinuesObservation[] = [];
    for (let i = 0; i < 60; i++) few.push(bet('b3', i % 2 === 0, 0));
    expect(whoContinuesOutcomeRead(few).every((r) => !r.losing)).toBe(true);
    expect(whoContinuesOutcomeRead([bet('x', false, 0)])).toEqual([]);
  });

  it('12. on costs under 1.5x off on the 57 real nodes (measureRelativeCost)', () => {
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
      `[river who continues] on ${(cost.subjectMs / NODES.length).toFixed(2)} ms, off ${(cost.referenceMs / NODES.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit 1.5)`
    );
    expect(cost.ratio).toBeLessThan(1.5);
  }, 600_000);
});
