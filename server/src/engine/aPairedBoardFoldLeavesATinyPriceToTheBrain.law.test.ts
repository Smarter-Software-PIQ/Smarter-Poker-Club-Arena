/**
 * LAW: THE PAIRED-BOARD FOLD LEAVES A CALL AT A TINY PRICE TO THE BRAIN, WHATEVER THE BET FACED (plain repair, PLO lane
 * worker hetiny3 for lead-28, 2026-12-28;
 * docs/horse-root-causes.d/the-paired-board-fold-priced-a-call-the-horse-could-not-make.md).
 *
 * Live, 2026-12-28, hand 63638953 (PLO6 cash, flop 8-8-5): the Horse has 2.93 left, 11.7 big blinds, faces a bet of
 * 17.89, and can win 46 with it: a price of 6.1%. Its estimate is 39%, its bar cleared, and the paired-board fold
 * folded the call, because it read the price of a 17.89 call the Horse could not make (23%).
 *
 * The recorded nodes are decided by HorseLogic.decide with opponent memory ON (empty), as live Horses play, and OFF.
 * Public table state and the deciding Horse's own cards only.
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
import { pairedBoardCallablePrice, ploPairedBoardMustFold } from './HorsePloPairedBoardFold.js';

type Recorded = ComplaintFixture & { node: number };
const FIXTURES = JSON.parse(
  readFileSync(
    new URL('./aPairedBoardFoldLeavesATinyPriceToTheBrain.fixture.json', import.meta.url),
    'utf8'
  )
) as Record<string, Recorded>;
const HANDS = Object.keys(FIXTURES);
/** The Omaha rules that are ON in production (switch rows of 2026-12-27). */
const LIVE = {
  omahaStrategyInTournaments: true,
  omahaFacingBetEv: true,
  omahaPairedBoardFoldRespectsPrice: true,
};
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const MEMORY = [
  ['on', true],
  ['off', false],
] as const;

function spot(hand: string, edit?: (pn: { seats: number[][]; pot: number }, seat: number) => void) {
  const fx = structuredClone(FIXTURES[hand]);
  const node = fx.actions.find((a) => a.ord === fx.node)!;
  edit?.(node.publicNode as never, node.seat);
  const st = stateAt(fx, node);
  return { st, live: replayProfiles(st.pn.mode).find((p) => p.live)! };
}
const input = ({ st }: ReturnType<typeof spot>) => ({
  gameVariant: st.gs.gameVariant,
  hiLo: false,
  multiBoard: false,
  board: st.gs.communityCards ?? [],
  hero: st.hero,
  players: st.gs.players ?? [],
  currentBet: st.gs.currentBet,
  toCall: st.gs.toCall,
  pot: st.gs.pot,
});
const priceOf = (s: ReturnType<typeof spot>) =>
  pairedBoardCallablePrice({ ...input(s), toCall: Number(s.st.gs.toCall) }).price;
const run = (s: ReturnType<typeof spot>, mind: boolean, extra: Record<string, unknown> = {}) =>
  replayAt(s.st, s.live, SEEDS, { ...LIVE, mind, ...extra });

describe('the paired-board fold leaves a call at a tiny price to the brain', () => {
  afterEach(() => HorseMind.reset());

  it.each(MEMORY)(
    'opponent memory %s: every recorded fold is the call for the last chips, never a fold',
    (_name, mind) => {
      expect(HANDS.length).toBe(4);
      for (const hand of HANDS) {
        const s = spot(hand);
        // the bet faced is bigger than the stack; priced whole it is over the line, priced as it can be paid under it
        const whole = Number(s.st.gs.toCall) / (s.st.gs.pot + Number(s.st.gs.toCall));
        expect([hand, Number(s.st.gs.toCall) > s.st.hero.stack, whole >= 0.15]).toEqual([
          hand,
          true,
          true,
        ]);
        expect(priceOf(s)).toBeLessThan(0.15);
        const r = run(s, mind);
        expect([hand, r.actions]).toEqual([hand, { all_in: SEEDS.length }]);
        expect(r.receipts.plo_paired_board_fold).toBeUndefined();
      }
    },
    300_000
  );

  it('at a price of 0.15 or more the fold runs as it always did', () => {
    for (const hand of HANDS) {
      // the same node with a pot that offers the last chips at about one in four
      const dear = spot(hand, (pn, seat) => {
        const stack = pn.seats.find((s) => s[0] === seat)![1];
        const price = priceOf(spot(hand));
        pn.pot -= stack / price - stack * 4;
      });
      expect(priceOf(dear)).toBeGreaterThan(0.15);
      expect([hand, ploPairedBoardMustFold(input(dear))]).toEqual([hand, true]);
    }
  });

  it('a bet within the stack is one price, so nothing else moves', () => {
    for (const hand of HANDS) {
      const s = spot(hand);
      const toCall = Number(s.st.gs.toCall);
      const deep = { ...input(s), hero: { ...s.st.hero, stack: toCall * 1.5 } };
      const whole = toCall / (s.st.gs.pot + toCall);
      expect(whole).toBeGreaterThanOrEqual(0.15);
      expect([hand, ploPairedBoardMustFold(deep)]).toEqual([hand, true]);
    }
  });
});
