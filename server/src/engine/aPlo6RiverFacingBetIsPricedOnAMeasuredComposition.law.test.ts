/**
 * LAW: A PLO6 HEADS-UP RIVER ANSWER TO A WAGER IS PRICED ON A MEASURED COMPOSITION, NOT A HAND-SET RANGE
 * (PLO lead-16 worker plo6-river-v2, 2026-12-08, plo6RiverFacingBetIsCompositionPriced, default OFF;
 * docs/horse-root-causes.d/plo6-river-facing-bet-range-was-hand-set.md).
 *
 * Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play audited and improved fully; lead ruling: river only. v1
 * (plo6FacingBetIsLinePriced) priced against a hand-set value-heavy range (plo6V2Spot) and lost to bluffers. Here the
 * bettor's range is the strength histogram of people's shown river wagers, each player counted once, read from the
 * first cell that passes the dominance rule; the answer changes fold <-> call only when P(the alternative is better)
 * >= 0.75 after the equity's error (its spread over players). At the real node of hand bff7bb66 the brain folds every
 * stream without the option and calls with it; at b61ab943 it calls without and folds with it. Inside the band the
 * decision stands. Turn, multiway, PLO5 and a raise are untouched.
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
  PLO6_RIVER_FACING_COMPOSITION_VERSION,
  PLO6_RIVER_FACING_Z,
  plo6RiverFacingCell,
  plo6RiverFacingCellUsable,
  plo6RiverFacingSpot,
  plo6RiverFacingVerdict,
} from './HorsePlo6RiverFacingComposition.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import TABLES from './HorsePlo6RiverFacingCompositionTables.json';
import CALL_FX from './fixtures/horse-plo6-river-facing-composition-call-bff7bb66.json';
import FOLD_REAL from './fixtures/horse-plo6-river-facing-composition-fold-b61ab943.json';

const BASE = { plo6EquityBudgetIsMeasured: true };
const ON = { ...BASE, plo6RiverFacingBetIsCompositionPriced: true };
const SEEDS = [1, 2, 3, 4, 5, 6];
function spotOf(fx: unknown) {
  const f = structuredClone(fx) as ComplaintFixture;
  return stateAt(f, horseNodes(f).find((n) => n.ord === f.forbidden[0].ord)!);
}

describe('LAW: a PLO6 river answer to a wager is priced on a measured composition (plo6RiverFacingBetIsCompositionPriced)', () => {
  afterEach(() => HorseMind.reset());

  it('real nodes: a fold the composition prices as a call becomes the call; a call it prices as a fold becomes the fold', () => {
    const p = replayProfiles('cash')[0];
    const c = spotOf(CALL_FX);
    const offC = replayAt(c, p, SEEDS, BASE);
    const onC = replayAt(c, p, SEEDS, ON);
    expect(offC.kinds.fold).toBe(SEEDS.length);
    expect(onC.kinds.call).toBe(SEEDS.length);
    expect(onC.receipts.plo6_river_facing_composition_called).toBe(SEEDS.length);
    const f = spotOf(FOLD_REAL);
    const offF = replayAt(f, p, SEEDS, BASE);
    const onF = replayAt(f, p, SEEDS, ON);
    expect(offF.kinds.call).toBe(SEEDS.length);
    expect(onF.kinds.fold).toBe(SEEDS.length);
    expect(onF.receipts.plo6_river_facing_composition_folded).toBe(SEEDS.length);
  }, 300_000);

  it('the 0.75 rule: a price inside the equity error leaves the decision standing', () => {
    const st = spotOf(FOLD_REAL);
    const v = plo6RiverFacingVerdict(st.hero, st.gs)!;
    expect(v.foldPriced).toBe(true);
    expect(v.price - v.equity).toBeGreaterThanOrEqual(PLO6_RIVER_FACING_Z * v.se);
    // a shorter stack lowers the price without moving the cell: put it 0.3 SE over the equity
    const target = v.equity + 0.3 * v.se;
    const stack = (target * st.gs.pot) / (1 - target);
    const hero = { ...st.hero, stack };
    const inBand = plo6RiverFacingVerdict(hero as never, st.gs)!;
    expect(inBand.key).toBe(v.key);
    expect(inBand.price).toBeCloseTo(target, 6);
    expect(inBand.callPriced).toBe(false);
    expect(inBand.foldPriced).toBe(false);
  });

  it('measured, not hand-set: every cell read passes the dominance rule with players counted once', async () => {
    const T = TABLES as any;
    expect(PLO6_RIVER_FACING_COMPOSITION_VERSION).toBe(T.version);
    for (const c of Object.values(T.cells) as any[]) {
      expect(c.refused).toBe(
        c.top1 > T.refuse.top1 + 1e-9 ||
          c.top3 > T.refuse.top3 + 1e-9 ||
          c.players < T.refuse.minPlayers
      );
      expect(c.hists.length).toBe(c.players);
    }
    for (const kind of ['b', 'r'] as const)
      for (const line of ['agg', 'vsAgg', 'chk'] as const)
        for (const s of [0.2, 0.5, 0.75, 1, 1.5]) {
          const pick = plo6RiverFacingCell(kind, line, s);
          if (pick) expect(plo6RiverFacingCellUsable(T.cells[pick.key])).toBe(true);
        }
    const fitUrl = new URL(
      '../../../scripts/ops/plo6-river-facing-composition-fit.mjs',
      import.meta.url
    ).href;
    const { fitComposition } = (await import(fitUrl)) as {
      fitComposition: (ev: unknown[], v: string) => any;
    };
    // one player: 20 nut wagers; five others: one air wager each -> the cell is the mean over the six players
    const ev: unknown[] = [];
    for (let i = 0; i < 20; i++)
      ev.push({ g: 'plo6', u: 'big', kind: 'b', line: 'agg', size: 's4', bin: 0 });
    for (const u of ['a', 'b', 'c', 'd', 'e'])
      ev.push({ g: 'plo6', u, kind: 'b', line: 'agg', size: 's4', bin: 7 });
    const cell = fitComposition(ev, 't').cells['plo6|b|agg|s4'];
    expect(cell.hist[0]).toBeCloseTo(1 / 6, 6); // per-wager counting would read 20 / 25
    expect(cell.hist[7]).toBeCloseTo(5 / 6, 6);
    expect(cell.refused).toBe(true); // one player holds 20 of 25 wagers
  });

  it('river heads-up only: the turn, a third player, PLO5 and a raise are untouched', () => {
    const st = spotOf(CALL_FX);
    expect(plo6RiverFacingSpot(st.hero, st.gs)).not.toBeNull();
    expect(plo6RiverFacingSpot(st.hero, { ...st.gs, stage: 'turn' } as never)).toBeNull();
    expect(plo6RiverFacingSpot(st.hero, { ...st.gs, gameVariant: 'plo5' } as never)).toBeNull();
    const players = st.gs.players.map((x: any) => ({ ...x, is_folded: false }));
    expect(plo6RiverFacingSpot(st.hero, { ...st.gs, players } as never)).toBeNull();
    const p = replayProfiles('cash')[0];
    const offAll = replayAt(st, p, SEEDS, BASE);
    expect(offAll.kinds.raise ?? 0).toBe(0);
  }, 300_000);

  it('on costs less than 3x off at the node (measureRelativeCost)', () => {
    const st = spotOf(CALL_FX);
    const p = replayProfiles('cash')[0];
    const cost = measureRelativeCost(
      () => replayAt(st, p, [1, 2], ON),
      () => replayAt(st, p, [1, 2], BASE)
    );
    console.info(`[plo6 river facing composition] ratio ${cost.ratio.toFixed(2)} (limit 3)`);
    expect(cost.ratio).toBeLessThan(3);
  }, 300_000);
});
