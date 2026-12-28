/**
 * LAW: A NO-LIMIT HOLD'EM CASH CALL AT A TOKEN PRICE, FOR A TOKEN OF THE STACK, IS NOT FOLDED BY STACK-OFF PREMIUMS
 * (the cash half of the Hold'em tiny-bet repair; plain repair, no new option; PLO lane worker hetiny28 for lead-28,
 * 2026-12-28).
 *
 * Root cause: docs/horse-root-causes.d/holdem-had-no-price-curve-for-a-tiny-bet.md. In cash the worst folds of the
 * Dec 22 evening records were hands 63180607 (a 158 big-blind river pot folded at a price of 0.37% with an estimate
 * of 15.1% against a bar of 16.4%) and 63209247 (258 big blinds at 0.06%). The tournament half shipped first; this
 * turns the same rule on in cash (HOLDEM_TOKEN_PRICE_FORMATS.cash). There is no survival share in cash and no
 * under-one-big-blind line: the premiums shrink with the price, nothing else.
 *
 * The states are the RECORDED public nodes of two cash hands dealt before the booked Hold'em cash test windows
 * (seats and chips as recorded; the deciding Horse's own cards; no person's cards, names or ids), decided by
 * HorseLogic.decide through replayAt. Opponent memory is off in a replay, so the recorded fold is not reproduced on
 * every seed even with the rule off; the laws are therefore stated on the seeds: the rule adds calls and nothing else.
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
  HOLDEM_TOKEN_PRICE_FORMATS,
  tokenCallPriceAppliesInHoldem,
} from './HorseTokenCallPrice.js';

type Recorded = ComplaintFixture & { node: number };
const FIXTURES = JSON.parse(
  readFileSync(new URL('./aHoldemCashTinyBetCallIsNotFolded.fixture.json', import.meta.url), 'utf8')
) as Record<string, Recorded>;
const OFF = { tokenCallPrice: false };
const N = COMPLAINT_SEEDS.length;

function kinds(hand: string, opts: Record<string, unknown>, mutate?: (fx: Recorded) => void) {
  const fx = JSON.parse(JSON.stringify(FIXTURES[hand])) as Recorded;
  mutate?.(fx);
  const st = stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  return replayAt(st, live, COMPLAINT_SEEDS, opts).decisions.map((d) => d.kind as string);
}
const fifthOfTheStack = (fx: Recorded) => {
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

describe("a Hold'em cash call at a token price is not folded by stack-off premiums", () => {
  afterEach(() => HorseMind.reset());

  it('law 1: 63046097 (a turn bet of a twentieth of the pot): a call on every seed; a fold on nearly every seed with the rule off', () => {
    const on = kinds('63046097', {});
    const off = kinds('63046097', OFF);
    expect(on).toEqual(Array(N).fill('call'));
    expect(off.filter((k) => k === 'fold').length).toBeGreaterThanOrEqual(N - 2);
  }, 600_000);

  it('law 2: per seed the rule gives the answer it gave before or turns a fold into a call: never a wager, never a new fold', () => {
    for (const hand of Object.keys(FIXTURES)) {
      const on = kinds(hand, {});
      const off = kinds(hand, OFF);
      let added = 0;
      on.forEach((kind, i) => {
        if (kind === off[i]) return;
        expect([hand, off[i], kind]).toEqual([hand, 'fold', 'call']);
        added++;
      });
      expect([hand, added > 0]).toEqual([hand, true]);
    }
  }, 600_000);

  it('law 3: the same call for a fifth of the stack is not a token: it is decided as before', () => {
    for (const hand of Object.keys(FIXTURES))
      expect([hand, kinds(hand, {}, fifthOfTheStack)]).toEqual([
        hand,
        kinds(hand, OFF, fifthOfTheStack),
      ]);
  }, 600_000);

  it('law 4: cash is in scope, on the same line as tournaments', () => {
    expect(HOLDEM_TOKEN_PRICE_FORMATS).toEqual({ tournament: true, cash: true });
    const base = {
      enabled: true,
      isHoldem: true,
      tournament: false,
      multiBoard: false,
      bombPot: false,
      potOdds: 0.0037,
      toCall: 0.58,
      stack: 54.59,
    };
    expect(tokenCallPriceAppliesInHoldem(base)).toBe(true); // 63180607
    expect(tokenCallPriceAppliesInHoldem({ ...base, enabled: false })).toBe(false);
    expect(tokenCallPriceAppliesInHoldem({ ...base, isHoldem: false })).toBe(false);
    expect(tokenCallPriceAppliesInHoldem({ ...base, bombPot: true })).toBe(false);
    expect(tokenCallPriceAppliesInHoldem({ ...base, multiBoard: true })).toBe(false);
    expect(tokenCallPriceAppliesInHoldem({ ...base, potOdds: 0.15 })).toBe(false);
    expect(tokenCallPriceAppliesInHoldem({ ...base, stack: 3 })).toBe(false); // 19% of the stack, not all in
  });
});
