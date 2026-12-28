/**
 * LAW: IN AN OMAHA HIGH TOURNAMENT A CALL AT A TOKEN PRICE, FOR A TOKEN OF THE STACK, IS NOT FOLDED BY STACK-OFF
 * PREMIUMS OR BY THE FACING-BET VALUE RULE (plain repair, no new option; PLO lane worker tinybet28 for lead-28,
 * 2026-12-27).
 *
 * Owner, 2026-12-27 5:36 PM Chicago, hand 63596051: "THIS SHOULD NEVER EVER EVER EVER EVER HAPPEN HORSE JUST FOLDED TO
 * A 1/10 POT SIZED RIVER BET".
 *
 * Root cause (docs/horse-root-causes.d/a-tournament-tiny-bet-call-was-folded-twice.md): two rules folded it. The
 * committed bar added the flat 0.02 and the 0.05 scare margin, both sized for a stack-off, to a price of 8.5%; the
 * token-price curve that shrinks them (HorseTokenCallPrice.ts, 2026-11-12) was cash-only. And the facing-bet value rule
 * prices every bet under 40% of the pot in one size bucket, so it turned the call into a fold even when the bar was
 * cleared (hand 63556083).
 *
 * Both states are built by the real producer: HorseComplaintReplay.stateAt on the RECORDED public node (seats, stacks,
 * bets, pot and legal actions as the engine recorded them; the Horse's own cards; no person's cards or names), decided
 * by HorseLogic.decide through replayAt with the rules that are ON in production named below. Law 1 fails on the code
 * before the repair: both hands are folds there (law 2 shows it: the rule switched off is that code in a tournament).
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
import { HorseMind } from './HorseMind.js';
import {
  TOKEN_CALL_PRICE,
  tokenCallPriceApplies,
  tokenCallPriceAppliesInTournament,
  tokenCallRequiredEquity,
} from './HorseTokenCallPrice.js';

/** The rules of this law's hands that are ON in production (switch rows of 2026-12-27). */
const LIVE = {
  omahaStrategyInTournaments: true,
  omahaFacingBetEv: true,
};
const OLD = { ...LIVE, tokenCallPrice: false };

type Recorded = ComplaintFixture & { node: number };
const FIXTURES = JSON.parse(
  readFileSync(new URL('./aTournamentTinyBetCallIsNotFolded.fixture.json', import.meta.url), 'utf8')
) as Record<string, Recorded>;

function run(hand: string, opts: Record<string, unknown>, mutate?: (fx: Recorded) => void) {
  const fx = JSON.parse(JSON.stringify(FIXTURES[hand])) as Recorded;
  mutate?.(fx);
  const st = stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  return replayAt(st, live, COMPLAINT_SEEDS, opts).kinds;
}
const N = COMPLAINT_SEEDS.length;
const HANDS = ['63596051', '63556083'];

/** The recorded node with the Horse's stack cut so the same call costs 20% of it. */
const shortStack = (fx: Recorded) => {
  const node = fx.actions.find((a) => a.ord === fx.node)!;
  const pn = node.publicNode as unknown as {
    seats: number[][];
    toCall: number;
    maxRaiseTo?: number;
  };
  const seat = pn.seats.find((s) => s[0] === node.seat)!;
  seat[1] = pn.toCall * 5;
  if (pn.maxRaiseTo !== undefined) pn.maxRaiseTo = seat[1] + seat[2];
};

describe('a tournament call at a token price is not folded', () => {
  afterEach(() => HorseMind.reset());

  it('law 1: the two recorded folds are calls on every seed, and never a raise', () => {
    // 63596051: one pair, river bet of 60 into 584 (price 8.5%), 728 behind
    // 63556083: the bar called (estimate 28% against 7.8%) and the facing-bet value rule folded it
    for (const hand of HANDS) expect(run(hand, LIVE)).toEqual({ call: N });
  }, 240_000);

  it('law 2: control: with the rule off both are the recorded folds, so law 1 is not vacuous', () => {
    for (const hand of HANDS) expect(run(hand, OLD)).toEqual({ fold: N });
  }, 240_000);

  it('law 3: the same call for a fifth of the stack is not a token: it is decided as before the repair', () => {
    for (const hand of HANDS)
      expect(run(hand, LIVE, shortStack)).toEqual(run(hand, OLD, shortStack));
  }, 240_000);

  it('law 4: where it applies: Omaha high tournaments, one ordinary board, under 0.15 of the pot and of the stack', () => {
    const base = {
      enabled: true,
      isOmaha: true,
      isHiLo: false,
      tournament: true,
      multiBoard: false,
      bombPot: false,
      potOdds: 0.0852,
      toCall: 60,
      stack: 728,
    };
    expect(tokenCallPriceAppliesInTournament(base)).toBe(true);
    expect(tokenCallPriceAppliesInTournament({ ...base, enabled: false })).toBe(false);
    expect(tokenCallPriceAppliesInTournament({ ...base, isOmaha: false })).toBe(false);
    expect(tokenCallPriceAppliesInTournament({ ...base, isHiLo: true })).toBe(false);
    expect(tokenCallPriceAppliesInTournament({ ...base, tournament: false })).toBe(false);
    expect(tokenCallPriceAppliesInTournament({ ...base, multiBoard: true })).toBe(false);
    expect(tokenCallPriceAppliesInTournament({ ...base, bombPot: true })).toBe(false);
    // the rule's own line, for the pot and for the stack
    expect(tokenCallPriceAppliesInTournament({ ...base, potOdds: TOKEN_CALL_PRICE })).toBe(false);
    expect(tokenCallPriceAppliesInTournament({ ...base, stack: 400 })).toBe(false); // 60 is 15% of 400
    expect(tokenCallPriceAppliesInTournament({ ...base, stack: 401 })).toBe(true);
    // DECLARED CHANGE (2026-12-28, hand 63633494; lead-28 ruling). These two lines were `.toBe(false); // all in` and
    // `.toBe(false)`: an all-in call could never be a token. All in at a true price under 0.15 is a token: when all
    // in, the stack the fold keeps against the pot it gives up is that price (tokenCallIsATokenOfPotAndStack).
    expect(tokenCallPriceAppliesInTournament({ ...base, stack: 60 })).toBe(true);
    expect(tokenCallPriceAppliesInTournament({ ...base, stack: 40 })).toBe(true);
    // an all-in call at a price of 0.15 or more is still not a token
    expect(
      tokenCallPriceAppliesInTournament({ ...base, stack: 60, potOdds: TOKEN_CALL_PRICE })
    ).toBe(false);
    expect(tokenCallPriceAppliesInTournament({ ...base, stack: 60, potOdds: 0.3 })).toBe(false);
    // an all-in call at a token price where the survival share alone exceeds the gap still folds: the hand of
    // 63633494 (estimate 0.0682, price 0.0521, premiums 0.07) with a survival share of 0.02 has a bar over its estimate
    expect(tokenCallRequiredEquity(0.0521, 0.1221 + 0.02, 0.02)).toBeGreaterThan(0.0682);
    expect(tokenCallRequiredEquity(0.0521, 0.1221 + 0.02, 0.02, true)).toBeGreaterThan(0.0682);
    expect(tokenCallPriceAppliesInTournament({ ...base, toCall: 0 })).toBe(false);
    expect(tokenCallPriceAppliesInTournament({ ...base, potOdds: Number.NaN })).toBe(false);
    // the cash rule is what it was: it never answers a tournament
    const cash = { enabled: true, isOmaha: true, isHiLo: false, multiBoard: false, bombPot: false };
    expect(tokenCallPriceApplies({ ...cash, tournament: false })).toBe(true);
    expect(tokenCallPriceApplies({ ...cash, tournament: true })).toBe(false);
  });

  it('law 5: the survival share of the bar is charged whole; the rest shrinks with the price', () => {
    const price = 0.05;
    const survival = 0.03;
    const other = 0.07;
    const full = price + survival + other;
    // cash form (nothing kept whole): unchanged, bit for bit
    expect(tokenCallRequiredEquity(price, full)).toBe(
      price + (survival + other) * (price / TOKEN_CALL_PRICE)
    );
    expect(tokenCallRequiredEquity(price, full, 0)).toBe(tokenCallRequiredEquity(price, full));
    // tournament form: the survival share is not scaled
    const bar = tokenCallRequiredEquity(price, full, survival);
    expect(bar).toBeCloseTo(price + survival + other * (price / TOKEN_CALL_PRICE), 12);
    expect(bar).toBeGreaterThan(tokenCallRequiredEquity(price, full));
    expect(bar).toBeLessThan(full);
    // a survival share as large as every premium leaves the bar whole (a satellite bubble: the chip price does not decide)
    expect(tokenCallRequiredEquity(price, full, 1)).toBeCloseTo(full, 12);
    // at 0.15 or more nothing moves
    expect(tokenCallRequiredEquity(0.15, 0.3, 0.05)).toBe(0.3);
    expect(tokenCallRequiredEquity(0.2, 0.3, 0.05)).toBe(0.3);
  });
});
