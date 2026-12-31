/**
 * LAW: A BIG-BET CELL LEAVES A CALL AT A TINY PRICE TO THE BRAIN (plain repair, PLO lane worker hetiny3 for lead-28,
 * 2026-12-28; docs/horse-root-causes.d/the-big-bet-cells-never-asked-what-the-call-costs.md).
 *
 * Hand 63185082 (PLO6 cash, river, a flush under two live ranks): 41.8 big blinds left, facing a bet of the whole pot,
 * 238 big blinds. It can win 278 with its last 41.8: a price of 13%. Its own bar was cleared, and the PLO6 big-bet cell
 * folded the call, because it reads the size of the bet and never the price of the call.
 *
 * The recorded node is decided by HorseLogic.decide with opponent memory ON (empty record) and OFF. Public table state
 * and the deciding Horse's own cards only.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { HorseMind } from './HorseMind.js';
import { pairedBoardCallablePrice } from './HorsePloPairedBoardFold.js';

const HAND = '63185082';
const FIXTURE = (
  JSON.parse(
    readFileSync(
      new URL('./aBigBetCellLeavesATinyPriceToTheBrain.fixture.json', import.meta.url),
      'utf8'
    )
  ) as Record<string, ComplaintFixture & { node: number }>
)[HAND]!;
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

/** The recorded node, the Horse's stack replaced when one is given. */
function spot(stack?: number) {
  const fx = structuredClone(FIXTURE);
  const node = fx.actions.find((a) => a.ord === fx.node)!;
  const seats = (node.publicNode as unknown as { seats: number[][] }).seats;
  if (stack !== undefined) seats.find((s) => s[0] === node.seat)![1] = stack;
  const st = stateAt(fx, node);
  const price = pairedBoardCallablePrice({
    hero: st.hero,
    players: st.gs.players ?? [],
    toCall: Number(st.gs.toCall),
    pot: st.gs.pot,
  }).price;
  return { st, price, live: replayProfiles(st.pn.mode).find((p) => p.live)! };
}
const run = (s: ReturnType<typeof spot>, mind: boolean, extra: Record<string, unknown> = {}) =>
  replayAt(s.st, s.live, SEEDS, { omahaFacingBetEv: true, mind, ...extra });

describe('a big-bet cell leaves a call at a tiny price to the brain', () => {
  afterEach(() => HorseMind.reset());

  it.each([
    ['on', true],
    ['off', false],
  ] as const)(
    'opponent memory %s: the recorded fold is the call for the last chips',
    (_name, mind) => {
      const s = spot();
      expect(s.price).toBeGreaterThan(0.12);
      expect(s.price).toBeLessThan(0.15);
      const r = run(s, mind);
      expect(r.actions).toEqual({ all_in: SEEDS.length });
      expect(r.receipts.v87_deep_dive_discipline).toBeUndefined();
    },
    120_000
  );

  it('with a second opponent still in the cell folds the same tiny price as before', () => {
    const s = spot();
    const folded = s.st.gs.players.find((p) => p.is_folded)!;
    folded.is_folded = false;
    folded.is_all_in = true;
    expect(run(s, true).actions).toEqual({ fold: SEEDS.length });
  }, 120_000);

  it('the same bet at a price of 0.15 or more is folded by the cell as before', () => {
    // 80 big blinds behind in place of 41.8: the call costs a fifth of the final pot
    const s = spot(20);
    expect(s.price).toBeGreaterThan(0.15);
    const r = run(s, true);
    expect(r.actions).toEqual({ fold: SEEDS.length });
    expect(r.receipts.v87_deep_dive_discipline).toBeGreaterThan(0);
    // and the cell is what folds it: without the rule the bar's call stands
    expect(run(s, true, { v87DeepDiveDiscipline: false }).actions.fold ?? 0).toBeLessThan(
      SEEDS.length
    );
  }, 120_000);
});
