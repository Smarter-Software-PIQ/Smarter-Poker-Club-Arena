/**
 * LAW: A CALL AT A TOKEN PRICE IS NOT FOLDED BY STACK-OFF PREMIUMS: NO-LIMIT HOLD'EM TOURNAMENTS, AND THE ALL-IN CALL
 * IN HOLD'EM AND OMAHA HIGH TOURNAMENTS (plain repair, no new option; PLO lane worker hetiny28 for lead-28, 2026-12-28).
 *
 * Root causes (docs/horse-root-causes.d/holdem-had-no-token-price-rule.md and
 * an-all-in-call-could-never-be-a-token.md):
 *  1. No-Limit Hold'em had no token-price rule: the curve of 2026-11-12 (HorseTokenCallPrice.ts) and its tournament
 *     form of 2026-12-27 both require Omaha, so a Hold'em call priced at a fraction of one percent carried the whole
 *     stack-off premium (the flat 0.02, the multiway and all-in commitment bar, the scare margin, the V61/V63/V66/V67/
 *     V87 shades). On Dec 22, 7:05 PM to midnight, 10 of the 11 folds with the Horse's own estimate above a token
 *     price were Hold'em.
 *  2. The tournament form asked the call to be under 0.15 of the stack; an all-in call can never be, whatever the
 *     stack is. First live look after the repair, hand 63633494: a heads-up PLO4 Sit & Go Horse folded its last 32
 *     chips (0.64 of a big blind) into a pot of 582 with an estimate of 6.8% against a price of 5.2%.
 *
 * The states are built by the real producer: HorseComplaintReplay.stateAt on the RECORDED public node (seats, stacks,
 * bets, pot and legal actions as the engine recorded them; the deciding Horse's own cards; no person's cards, no
 * names, no user ids), decided by HorseLogic.decide through replayAt. Law 1 fails on the code before the repair:
 * every hand is a fold there (law 2 shows it: with the rule switched off they are the recorded folds).
 *
 * OPPONENT MEMORY IS OFF HERE (replayAt's default), which no live Horse plays with. With it on some of these hands
 * have an estimate under the price and are rightly folded; aTinyBetCallStandsWithOpponentMemoryOn.law.test.ts decides
 * recorded hands as a live Horse does.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMPLAINT_SEEDS,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import {
  decisionBranchSoFar,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  HOLDEM_TOKEN_PRICE_FORMATS,
  TOKEN_CALL_PRICE,
  tokenCallFoldKeepsUnderABigBlind,
  tokenCallIsATokenOfPotAndStack,
  tokenCallNoLadderIsAtStake,
  tokenCallPriceAppliesInHoldem,
  tokenCallPriceAppliesInTournament,
  tokenCallRequiredEquity,
} from './HorseTokenCallPrice.js';

/** The rules of the Omaha hands that are ON in production (switch rows of 2026-12-27). Hold'em: the defaults. */
const OMAHA_LIVE = { omahaStrategyInTournaments: true, omahaFacingBetEv: true };

type Recorded = ComplaintFixture & { node: number; line: 'token' | 'allin' | 'crumb' | 'bubble' };
const FIXTURES = JSON.parse(
  readFileSync(
    new URL('./aTinyBetCallIsNotFoldedByStackOffPremiums.fixture.json', import.meta.url),
    'utf8'
  )
) as Record<string, Recorded>;
/** The recorded folds of laws 1 to 3; the `bubble` fixture is law 7's. */
const HANDS = Object.keys(FIXTURES).filter((h) => FIXTURES[h].line !== 'bubble');
const BUBBLE_HAND = '63041534';
const liveOf = (hand: string) => (FIXTURES[hand].variant === 'nlh' ? {} : OMAHA_LIVE);

function run(hand: string, opts: Record<string, unknown>, mutate?: (fx: Recorded) => void) {
  const fx = JSON.parse(JSON.stringify(FIXTURES[hand])) as Recorded;
  mutate?.(fx);
  const st = stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  return replayAt(st, live, COMPLAINT_SEEDS, opts).kinds;
}
const N = COMPLAINT_SEEDS.length;
/**
 * The price and the bar the deciding branch compared, per seed: the decision's own note (BrainTelemetry
 * noteDecisionPrice), read in a decision scope as the live worker reads it for the decision record.
 */
function bars(hand: string, opts: Record<string, unknown>, mutate?: (fx: Recorded) => void) {
  const fx = JSON.parse(JSON.stringify(FIXTURES[hand])) as Recorded;
  mutate?.(fx);
  const st = stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  enableBrainTelemetry();
  const out = COMPLAINT_SEEDS.map((seed) => {
    seedFastRandom(seed);
    HorseMind.reset();
    const note = withDecisionFireScope(() => {
      HorseLogic.decide(st.hero, st.gs, live.style, live.mods, {
        mind: false,
        telemetry: true,
        ...opts,
      } as never);
      return decisionBranchSoFar();
    }).value;
    return { code: note?.code, price: note?.price ?? Number.NaN, bar: note?.bar ?? Number.NaN };
  });
  // never vacuous: every seed reached the committed bar and recorded a finite price and bar
  for (const d of out) {
    expect(String(d.code)).toMatch(/^f\.committed_/);
    expect(Number.isFinite(d.price) && Number.isFinite(d.bar)).toBe(true);
  }
  return out;
}

type Node = {
  seats: number[][];
  toCall: number;
  maxRaiseTo?: number;
  tournamentStage?: Record<string, unknown>;
};
const nodeOf = (fx: Recorded) => {
  const node = fx.actions.find((a) => a.ord === fx.node)!;
  const pn = node.publicNode as unknown as Node;
  return { pn, seat: pn.seats.find((s) => s[0] === node.seat)! };
};
/** The recorded node with the Horse's stack cut so the same call costs a fifth of it and is not all in. */
const fifthOfTheStack = (fx: Recorded) => {
  const { pn, seat } = nodeOf(fx);
  seat[1] = pn.toCall * 5;
  if (pn.maxRaiseTo !== undefined) pn.maxRaiseTo = seat[1] + seat[2];
};
/** The recorded node one place off the money, hand for hand. */
const onTheBubble = (fx: Recorded) => {
  const { pn } = nodeOf(fx);
  const ts = pn.tournamentStage!;
  ts.playersLeft = Number(ts.spotsPaid) + 1;
  ts.nearBubble = true;
  ts.handForHand = true;
};

describe("a call at a token price is not folded by stack-off premiums (Hold'em tournaments; the all-in call)", () => {
  afterEach(() => HorseMind.reset());

  it('law 1: with opponent memory off every recorded fold is a call on every seed, and never a wager', () => {
    for (const hand of HANDS) expect([hand, run(hand, liveOf(hand))]).toEqual([hand, { call: N }]);
  }, 600_000);

  it('law 2: control: with the rule off every one is the recorded fold, so law 1 is not vacuous', () => {
    for (const hand of HANDS)
      expect([hand, run(hand, { ...liveOf(hand), tokenCallPrice: false })]).toEqual([
        hand,
        { fold: N },
      ]);
  }, 600_000);

  it('law 3: the same call for a fifth of the stack, not all in, is not a token: it is decided as before', () => {
    for (const hand of HANDS.filter((h) => FIXTURES[h].line === 'token'))
      expect([hand, run(hand, liveOf(hand), fifthOfTheStack)]).toEqual([
        hand,
        run(hand, { ...liveOf(hand), tokenCallPrice: false }, fifthOfTheStack),
      ]);
  }, 600_000);

  it('law 4: the token line: under 0.15 of the pot and of the stack, or all in at a true price under 0.15', () => {
    expect(tokenCallIsATokenOfPotAndStack(0.05, 60, 728)).toBe(true);
    expect(tokenCallIsATokenOfPotAndStack(0.05, 60, 400)).toBe(false); // 60 is 15% of 400, not all in
    expect(tokenCallIsATokenOfPotAndStack(0.05, 60, 401)).toBe(true);
    expect(tokenCallIsATokenOfPotAndStack(0.05, 60, 100)).toBe(false); // 60% of the stack, not all in
    // all in: the stack the fold keeps against the pot it gives up is the true price itself
    expect(tokenCallIsATokenOfPotAndStack(0.0521, 32, 32)).toBe(true); // 63633494, the effective call
    expect(tokenCallIsATokenOfPotAndStack(0.0521, 550, 32)).toBe(true); // 63633494, the bet faced
    expect(tokenCallIsATokenOfPotAndStack(TOKEN_CALL_PRICE, 32, 32)).toBe(false);
    expect(tokenCallIsATokenOfPotAndStack(0.3, 550, 32)).toBe(false);
    expect(tokenCallIsATokenOfPotAndStack(0.05, 0, 32)).toBe(false);
    expect(tokenCallIsATokenOfPotAndStack(0.05, 32, 0)).toBe(false);
    expect(tokenCallIsATokenOfPotAndStack(Number.NaN, 32, 32)).toBe(false);
    expect(tokenCallIsATokenOfPotAndStack(-0.01, 32, 32)).toBe(false);
    // the fold keeps under one big blind: the stack behind against the big blind of the hand, all in only
    expect(tokenCallFoldKeepsUnderABigBlind(550, 32, 50)).toBe(true);
    expect(tokenCallFoldKeepsUnderABigBlind(32, 32, 50)).toBe(true);
    expect(tokenCallFoldKeepsUnderABigBlind(550, 50, 50)).toBe(false); // exactly one big blind is not under it
    expect(tokenCallFoldKeepsUnderABigBlind(10, 32, 50)).toBe(false); // not all in
    expect(tokenCallFoldKeepsUnderABigBlind(550, 32, 0)).toBe(false);
    expect(tokenCallFoldKeepsUnderABigBlind(550, 32, Number.NaN)).toBe(false);
  });

  it("law 5: where the Hold'em rule applies: two-card No-Limit Hold'em, one ordinary board, the formats in scope", () => {
    const base = {
      enabled: true,
      isHoldem: true,
      tournament: true,
      multiBoard: false,
      bombPot: false,
      potOdds: 0.0279,
      toCall: 148,
      stack: 1530,
    };
    expect(tokenCallPriceAppliesInHoldem(base)).toBe(true);
    expect(tokenCallPriceAppliesInHoldem({ ...base, enabled: false })).toBe(false);
    expect(tokenCallPriceAppliesInHoldem({ ...base, isHoldem: false })).toBe(false);
    expect(tokenCallPriceAppliesInHoldem({ ...base, multiBoard: true })).toBe(false);
    expect(tokenCallPriceAppliesInHoldem({ ...base, bombPot: true })).toBe(false);
    expect(tokenCallPriceAppliesInHoldem({ ...base, potOdds: TOKEN_CALL_PRICE })).toBe(false);
    expect(tokenCallPriceAppliesInHoldem({ ...base, stack: 900 })).toBe(false); // 16% of the stack
    expect(tokenCallPriceAppliesInHoldem({ ...base, stack: 148 })).toBe(true); // all in at a token price
    // the two formats are two changes: each answers only when it is in scope
    const only = (tournament: boolean, cash: boolean) => ({ tournament, cash });
    expect(tokenCallPriceAppliesInHoldem({ ...base, formats: only(true, false) })).toBe(true);
    expect(tokenCallPriceAppliesInHoldem({ ...base, formats: only(false, true) })).toBe(false);
    expect(
      tokenCallPriceAppliesInHoldem({ ...base, tournament: false, formats: only(true, false) })
    ).toBe(false);
    expect(
      tokenCallPriceAppliesInHoldem({ ...base, tournament: false, formats: only(false, true) })
    ).toBe(true);
    expect(HOLDEM_TOKEN_PRICE_FORMATS.tournament).toBe(true);
    // the Omaha tournament form reads the same line: the all-in call at a true price under 0.15 is in
    const omaha = {
      enabled: true,
      isOmaha: true,
      isHiLo: false,
      tournament: true,
      multiBoard: false,
      bombPot: false,
    };
    expect(
      tokenCallPriceAppliesInTournament({ ...omaha, potOdds: 0.0521, toCall: 32, stack: 32 })
    ).toBe(true);
    expect(
      tokenCallPriceAppliesInTournament({ ...omaha, potOdds: 0.2, toCall: 32, stack: 32 })
    ).toBe(false);
    expect(
      tokenCallPriceAppliesInTournament({ ...omaha, potOdds: 0.0521, toCall: 32, stack: 100 })
    ).toBe(false);
  });

  it('law 7: prize pressure: one place off the money, hand for hand, the survival share keeps the fold', () => {
    // 63041534: a river all-in call for 1.15 big blinds into 37 at a token price. Off the bubble (as recorded, 333
    // players left, 74 paid) the repair calls it; with the same node one place off the money the survival share,
    // which the curve never shrinks, keeps the fold on every seed.
    const asRecorded = run(BUBBLE_HAND, {});
    expect(asRecorded.call ?? 0).toBeGreaterThanOrEqual(N - 2);
    expect(run(BUBBLE_HAND, {}, onTheBubble)).toEqual({ fold: N });
    expect(run(BUBBLE_HAND, { tokenCallPrice: false })).toEqual({ fold: N });
  }, 600_000);

  it('law 8: the under-one-big-blind line applies only where no ladder is at stake', () => {
    const stage = { known: true, satellite: false, playersLeft: 333, payJumpLive: false };
    expect(tokenCallNoLadderIsAtStake(stage)).toBe(true); // far from the money
    expect(tokenCallNoLadderIsAtStake({ ...stage, payJumpLive: true })).toBe(false); // near the bubble, in the money
    // two left wins: a heads-up Sit & Go reports "near the bubble" with two left
    expect(tokenCallNoLadderIsAtStake({ ...stage, playersLeft: 2, payJumpLive: true })).toBe(true);
    expect(tokenCallNoLadderIsAtStake({ ...stage, playersLeft: 3, payJumpLive: true })).toBe(false);
    // a satellite never, two left or not; an unknown stage never
    expect(tokenCallNoLadderIsAtStake({ ...stage, satellite: true })).toBe(false);
    expect(tokenCallNoLadderIsAtStake({ ...stage, satellite: true, playersLeft: 2 })).toBe(false);
    expect(tokenCallNoLadderIsAtStake({ ...stage, known: false })).toBe(false);
    expect(tokenCallNoLadderIsAtStake({ ...stage, known: false, playersLeft: 2 })).toBe(false);
    // through decide, on the bar the branch itself recorded. 63633494 heads-up: the price plus the survival share
    // only on every seed: the estimate margins of that node (the flat 0.02 and the 0.05 scare margin, 0.0243 on
    // the curve at this price) are not in it.
    const curveMargins = (price: number) => 0.07 * (price / TOKEN_CALL_PRICE);
    const headsUp = bars('63633494', OMAHA_LIVE);
    expect(headsUp.length).toBe(N);
    for (const d of headsUp) {
      expect(d.bar).toBeGreaterThanOrEqual(d.price);
      expect(d.bar - d.price).toBeLessThan(curveMargins(d.price) / 2);
    }
    // the same node with three left and one place off the money is under one big blind with a ladder at stake:
    // the bar is the curve (the premiums times price over 0.15, the survival share whole), not the bare price
    const threeLeftOneOffTheMoney = (fx: Recorded) => {
      const ts = nodeOf(fx).pn.tournamentStage!;
      ts.format = 'sng';
      ts.entrants = 6;
      ts.playersLeft = 3;
      ts.spotsPaid = 2;
      ts.nearBubble = true;
    };
    for (const d of bars('63633494', OMAHA_LIVE, threeLeftOneOffTheMoney)) {
      expect(d.bar).toBeGreaterThanOrEqual(d.price + curveMargins(d.price) - 1e-9);
    }
    // and a satellite, two left or not, is never the bare price
    const satellite = (fx: Recorded) => {
      const ts = nodeOf(fx).pn.tournamentStage!;
      ts.satellite = true;
      ts.satelliteSeats = 1;
    };
    for (const d of bars('63633494', OMAHA_LIVE, satellite))
      expect(d.bar).toBeGreaterThanOrEqual(d.price + curveMargins(d.price) - 1e-9);
    // Hold'em, 0.48 of a big blind: 333 left with 74 paid is no ladder; the same node one place off the money
    // is on the curve, so its bar is higher on every seed
    // CHANGED INPUT (2026-12-28, lead-28 ruling): the recorded hand has an EMPTY BUTTON seat (3), and live refuses the
    // whole context there. Both arms seat the button (seat 2); the hand is adapted, not recorded. A recorded one with
    // the button dealt in replaces it when a seen set holds it.
    const buttonDealtIn = (fx: Recorded) => {
      (nodeOf(fx).pn as { dealerSeat?: number }).dealerSeat = 2;
    };
    const far = bars('63054506', {}, buttonDealtIn);
    const bubble = bars('63054506', {}, (fx) => {
      buttonDealtIn(fx);
      onTheBubble(fx);
    });
    far.forEach((d, i) => expect(bubble[i].bar - bubble[i].price).toBeGreaterThan(d.bar - d.price));
    // AS RECORDED, the button seat empty: the stage is unknown, the line never applies, and the two bars are EQUAL. This
    // is what live does today, not correct play: the repair of the empty button is meant to turn this line round.
    const recorded = bars('63054506', {});
    const recordedBubble = bars('63054506', {}, onTheBubble);
    expect(recordedBubble.length).toBe(recorded.length);
    recorded.forEach((d, i) =>
      expect(recordedBubble[i].bar - recordedBubble[i].price).toBe(d.bar - d.price)
    );
  }, 600_000);

  it('law 6: the fold keeps under one big blind: the bar is the price plus the survival share, which stays whole', () => {
    const price = 0.0521;
    const full = 0.1221; // 63633494: the flat 0.02 and the 0.05 scare margin
    // no survival share (heads-up, winner take all): the price alone
    expect(tokenCallRequiredEquity(price, full, 0, true)).toBe(price);
    expect(0.0682).toBeGreaterThanOrEqual(tokenCallRequiredEquity(price, full, 0, true));
    // the curve alone left that hand a fold: this is why the line exists
    expect(tokenCallRequiredEquity(price, full, 0)).toBeGreaterThan(0.0682);
    // prize pressure: the survival share is charged in full and the estimate margins are not
    expect(tokenCallRequiredEquity(price, full + 0.06, 0.06, true)).toBeCloseTo(price + 0.06, 12);
    // a survival share as large as every premium keeps the whole bar: near a satellite bubble a crumb still folds
    expect(tokenCallRequiredEquity(price, full, 1, true)).toBeCloseTo(full, 12);
    expect(0.0682).toBeLessThan(tokenCallRequiredEquity(price, full, 1, true));
    // at 0.15 or more nothing moves, crumb or not
    expect(tokenCallRequiredEquity(0.15, 0.3, 0.05, true)).toBe(0.3);
    // the cash and tournament forms without the line are what they were, bit for bit
    expect(tokenCallRequiredEquity(price, full)).toBe(
      price + (full - price) * (price / TOKEN_CALL_PRICE)
    );
    expect(tokenCallRequiredEquity(price, full, 0.03, false)).toBe(
      tokenCallRequiredEquity(price, full, 0.03)
    );
  });
});
