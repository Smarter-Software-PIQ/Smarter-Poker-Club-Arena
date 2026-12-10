/**
 * LAW: THE PLO6 RIVER BLUFF V2 BETS WHAT IT PRICED, ON A PLAYER HIS RECORD SUPPORTS, FROM PLAYERS COUNTED ONCE
 * (PLO lead-16 worker plo6-river-v2, 2026-12-08, plo6RiverBluffIsPricedOnPeopleFoldsV2, default OFF;
 * docs/horse-root-causes.d/plo6-river-bluff-v1-priced-an-amount-it-did-not-bet.md).
 *
 * Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play audited and improved fully. v1 (plo6RiverBluffIsPricedOnPeopleFolds)
 * failed its grade on B6 (89 bets of an amount the legalizer rounded, never priced) and B4b (a calling station bluffed
 * before his record built up: k = 75.9 answers), and fit people's folds with each answer counted once. This law holds
 * the three fixes: (1) only legal amounts are priced and the amount bet is the priced row's; (2) his record enters with
 * its uncertainty against the measured between-player spread, so a thin record of calls stops the bluff and a thin
 * record of folds supports it; (3) a fold cell is the mean over its players, refused when dominated. At the real node
 * of hand b38a403d (heads-up river, turn checked through, checked to the Horse) the brain checks every stream without
 * the option and bets one priced legal amount with it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import {
  horseNodes,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import {
  PLO6_RIVER_BLUFF_V2_TABLE_VERSION,
  plo6RiverBluffV2CellUsable,
  plo6RiverBluffV2PeopleFold,
  plo6RiverBluffV2Relative,
  plo6RiverBluffV2Rule,
} from './HorsePlo6RiverBluffV2.js';
import { plo6RiverBluffSpot } from './HorsePlo6RiverBluff.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import TABLES from './HorsePlo6RiverBluffV2Tables.json';
import FIXTURE from './fixtures/horse-plo6-river-check-priced-bluff-v2-b38a403d.json';
import type { HorseDecision } from '../types.js';

const BASE = { plo6EquityBudgetIsMeasured: true };
const ON = { ...BASE, plo6RiverBluffIsPricedOnPeopleFoldsV2: true };
const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);
const ORD = (FIXTURE as unknown as ComplaintFixture).forbidden[0].ord;

function spot() {
  const f = structuredClone(FIXTURE) as unknown as ComplaintFixture;
  return stateAt(f, horseNodes(f).find((n) => n.ord === ORD)!);
}
const id = (d: HorseDecision) => d;
const CHECK = { action: 'check' } as HorseDecision;
const POP = 0.6567;

describe('LAW: the PLO6 river bluff v2 bets what it priced (plo6RiverBluffIsPricedOnPeopleFoldsV2)', () => {
  afterEach(() => HorseMind.reset());

  it('the real node: off checks every stream; on bets one priced amount every stream and names the option', () => {
    const st = spot();
    expect(plo6RiverBluffSpot(st.hero, st.gs)).not.toBeNull();
    const p = replayProfiles('cash')[0];
    const off = replayAt(st, p, SEEDS, BASE);
    const on = replayAt(st, p, SEEDS, ON);
    expect(off.kinds.check).toBe(SEEDS.length);
    expect(on.kinds.raise).toBe(SEEDS.length);
    expect(new Set(on.sizesBb).size).toBe(1);
    expect(on.receipts.plo6_river_bluff_priced_v2).toBe(SEEDS.length);
  }, 300_000);

  it('fix 1: with a legalizer that rounds every amount down to 5 chips, the amount bet is a priced legal amount', () => {
    const st = spot();
    const round5 = (d: HorseDecision) =>
      d.action === 'bet'
        ? ({ ...d, amount: Math.floor((d.amount ?? 0) / 5) * 5 } as HorseDecision)
        : d;
    const folder = () => ({ folds: 2, opps: 2, prior: POP });
    const r = plo6RiverBluffV2Rule(CHECK, st.hero, st.gs, true, 0, round5, folder);
    expect(r.changed).toBe(true);
    for (const a of r.amounts!) expect(a % 5).toBe(0);
    expect(r.amounts).toContain(r.decision.amount);
    expect(r.decision.amount).toBe(r.pricedAmount);
  });

  it('fix 2: a thin record of calls stops the bluff, a thin record of folds supports it, a station is never bluffed', () => {
    const st = spot();
    const at = (rec: { folds: number; opps: number; prior: number } | null) =>
      plo6RiverBluffV2Rule(CHECK, st.hero, st.gs, true, 0, id, () => rec).changed;
    expect(at(null)).toBe(true);
    expect(at({ folds: 0, opps: 2, prior: POP })).toBe(false);
    expect(at({ folds: 2, opps: 2, prior: POP })).toBe(true);
    expect(at({ folds: 10, opps: 100, prior: POP })).toBe(false);
    // the record's weight is its own precision against the spread: two calls move him, a long record moves him more
    const s = 0.576;
    const two = plo6RiverBluffV2Relative({ folds: 0, opps: 2, prior: POP }, s);
    const many = plo6RiverBluffV2Relative({ folds: 0, opps: 50, prior: POP }, s);
    expect(two.r).toBeLessThan(0.6);
    expect(many.r).toBeLessThan(two.r);
    expect(many.sd).toBeLessThan(two.sd);
    expect(plo6RiverBluffV2Relative(null, s)).toEqual({ r: 1, sd: s, n: 0 });
  });

  it('fix 3: a cell is the mean over its players (each counted once) and a dominated cell is refused and never read', async () => {
    const fitUrl = new URL('../../../scripts/ops/plo6-river-bluff-v2-fit.mjs', import.meta.url)
      .href;
    const { fitPlo6RiverBluffV2 } = (await import(fitUrl)) as {
      fitPlo6RiverBluffV2: (rows: unknown[], v: string) => any;
    };
    // one player answers 100 times and folds every time; five others answer twice each and never fold
    const rows: unknown[][] = [['plo6', 'agg', 'c', 'big', 100, 100, 50]];
    for (const u of ['a', 'b', 'c', 'd', 'e']) rows.push(['plo6', 'agg', 'c', u, 2, 0, 1]);
    const t = fitPlo6RiverBluffV2(rows, 't');
    const c = t.cells['plo6|agg|c70-110'];
    expect(c.m).toBeCloseTo(2 / 6, 6); // per-answer counting would read 100 / 55 = 1.82
    expect(c.refused).toBe(true); // one player holds 100 of 110 answers
    const even = fitPlo6RiverBluffV2(
      ['a', 'b', 'c', 'd', 'e', 'f'].map((u, i) => ['plo4', 'chk', 'b', u, 4, i % 2 ? 2 : 1, 1.6]),
      't'
    );
    expect(even.cells['plo4|chk|b40-70'].refused).toBe(false);
    const T = TABLES as any;
    expect(PLO6_RIVER_BLUFF_V2_TABLE_VERSION).toBe(T.version);
    for (const cell of Object.values(T.cells) as any[])
      expect(cell.refused).toBe(cell.top1 > 1 / 3 || cell.top3 > 2 / 3 || cell.players < 5);
    for (const line of ['agg', 'vsAgg', 'chk'] as const)
      for (const r of [0.2, 0.33, 0.5, 0.66, 0.75, 1, 1.5]) {
        const read = plo6RiverBluffV2PeopleFold(line, r);
        if (read.key) expect(plo6RiverBluffV2CellUsable(T.cells[read.key])).toBe(true);
      }
  });

  it('off, a bet, PLO5, a bet to call and a third player: the decision given, unchanged', () => {
    const st = spot();
    expect(plo6RiverBluffV2Rule(CHECK, st.hero, st.gs, false, 0, id, () => null).decision).toBe(
      CHECK
    );
    const bet = { action: 'bet', amount: 10 } as HorseDecision;
    expect(plo6RiverBluffV2Rule(bet, st.hero, st.gs, true, 0, id, () => null).decision).toBe(bet);
    for (const gs of [
      { ...st.gs, gameVariant: 'plo5' },
      { ...st.gs, toCall: 5 },
      { ...st.gs, players: st.gs.players.map((x: any) => ({ ...x, is_folded: false })) },
    ])
      expect(
        plo6RiverBluffV2Rule(CHECK, st.hero, gs as never, true, 0, id, () => null).changed
      ).toBe(false);
  });

  it('on costs less than 3x off at the node (measureRelativeCost)', () => {
    const st = spot();
    const p = replayProfiles('cash')[0];
    const cost = measureRelativeCost(
      () => replayAt(st, p, [1, 2], ON),
      () => replayAt(st, p, [1, 2], BASE)
    );
    console.info(`[plo6 river bluff v2] ratio ${cost.ratio.toFixed(2)} (limit 3)`);
    expect(cost.ratio).toBeLessThan(3);
  }, 300_000);
});
