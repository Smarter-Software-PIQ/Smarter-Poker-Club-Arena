/**
 * A FREQUENT JAMMER IS PRICED ON HIS OWN JAM RATE (option holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate,
 * default OFF, read `=== true`; PLO/NLH lane worker maniacjam28, 2026-12-27). Root cause:
 * docs/horse-root-causes.d/a-player-who-moves-all-in-every-hand-was-priced-like-everyone-else.md.
 *
 * The owner's order of 2026-10-22: a player who moves all in every hand is recognised in real time, called lighter,
 * and never raised into with the intention of folding. The layer built for it reads a RAISE width from the decayed
 * exploit counters and, since 2026-11-15, only behind a gate of 15 decayed hands with PFR credibly above the table
 * size's regular line. A 20 big blind heads-up Sit & Go ends before that gate opens, and where the width did exist
 * the all-in call price (holdemTournamentAllInCallIsPriced, on) priced his re-jam at its one fixed width again.
 * Nothing counted what the complaint is about: how often THIS player moves all in when he can.
 *
 * THE RECORD AND THE READ are the shared, game-neutral HorseOpponentJamRate.ts (HorseMind.jamRecordOf); this file
 * is no-limit hold'em's use of them: the prior it passes is the width the hold'em all-in price assumes today.
 * Per player, from his FIRST voluntary preflop action of each hand:
 *   open      chances with no raise before him;           openJams  those he answered by moving all in
 *   faced     chances facing a raise that is not all in;  reJams    those he answered by moving all in
 *   facedJam  chances facing an all-in raise;             jamCalls  those he called
 * Jams are kept by their size (his whole street total in big blinds) and the all-ins he faced by theirs, in
 * JAM_SIZE_EDGES_BB bands, because a 4 big blind all-in says nothing about a 20 big blind one.
 *
 * THE READ. At a decision of effective depth D, a past jam counts only when its band starts at half of D or more
 * (JAM_DEPTH_SHARE); every chance counts. So the rate can only be UNDER-read by a change of depth, never over-read.
 *   rate = (jams counted + K x w0) / (chances + K)
 * w0 is the width the engine prices that all-in at today (the Nash open-jam range, or the re-jam width of the all-in
 * call price) and K the opponent read's own prior strength (EXPLOIT_PRIOR_STRENGTH pseudo-chances). With no counted
 * jam there is no read, and a rate at or under w0 is no read: the option only widens, from the first counted jam, by
 * as much as the count allows. No hand floor, no step.
 *
 * WHAT IT PRICES (HorseLogic.holdemOpponentJamRateReference, after the all-in call prices):
 *   (a) the Horse's fold facing his lone all-in (an open jam, or a re-jam over the Horse's open) is priced against
 *       the top `rate` of hands in the engine's strength order by the engine's own all-in call price, and becomes
 *       the call where that says call;
 *   (b) first in against him alone, the Horse's small raise that it would fold to his re-jam is valued at its BEST
 *       case (he folds whenever he does not move all in): (1 - rate) x pot - rate x (raise - posted). Where even
 *       that loses, the raise becomes the fold (the check when nothing is owed). A hand that calls his re-jam keeps
 *       its raise.
 * Not priced here, and so never chosen: a limp (its value is made after the flop) and the open jam as the
 * alternative to that raise (a first build priced it on a top-of-range caller and it disagreed with the solved
 * push chart on hands the chart folds; the chart keeps the open jam).
 *
 * One rule for every player: nothing here reads who he is. Pure: no clock, no random draw, no identity, no card of
 * his. The functions below take counts and chips and return numbers.
 */
import type { Card } from '../types.js';
import {
  holdemTopRange,
  priceAllInCall,
  type AllInCallPrice,
} from './HorseHoldemTournamentAllInCall.js';
import { holdemExactHeadsUpEquity } from './HorseHoldemPreflopExactEquity.js';
import type { JamRateRead } from './HorseOpponentJamRate.js';

export const OPPONENT_JAM_RATE_OPTION =
  'holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate' as const;
/** The read is used at this effective depth or less (the all-in call price's own preflop limit). */
export const JAM_RATE_MAX_BB = 25;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export interface JamRateCallPrice {
  readonly read: JamRateRead;
  readonly equity: number;
  readonly price: AllInCallPrice;
  readonly calls: boolean;
}

/** (a) The price of calling his lone all-in against the top `rate` of hands. */
export function jamRateCallPrice(args: {
  hero: readonly Card[];
  read: JamRateRead;
  call: number;
  winnable: number;
  bubbleFactor: number;
}): JamRateCallPrice | null {
  if (args.hero.length !== 2) return null;
  const equity = holdemExactHeadsUpEquity(args.hero, holdemTopRange(args.read.rate));
  if (equity === null) return null;
  const price = priceAllInCall({
    call: args.call,
    bubbleFactor: args.bubbleFactor,
    scenarios: [{ probability: 1, equity, winnable: args.winnable }],
  });
  if (price === null) return null;
  return { read: args.read, equity, price, calls: price.verdict === 'call' };
}

export interface RaiseFoldPrice {
  /** chips, against folding now: the small raise at its best case (he folds whenever he does not move all in) */
  readonly raiseBestEv: number;
  readonly verdict: 'fold' | 'keep';
}

/**
 * (b) The Horse first in against one opponent, about to make a small raise it would fold to his re-jam. Chips are
 * measured against folding now (0). The raise at its BEST case, where he folds every time he does not move all in:
 *   (1 - r) x pot - BF x r x (raiseTo - posted),   r his re-jam rate, BF the bubble factor.
 * Where even that loses, the raise is removed. Null where the figures are not usable (the raise is kept).
 */
export function raiseFoldPrice(args: {
  /** the pot now, and what the Horse has posted of it */
  pot: number;
  posted: number;
  /** the raise the Horse was about to make (street total) */
  raiseTo: number;
  bubbleFactor: number;
  rejamRate: number;
}): RaiseFoldPrice | null {
  const { pot, posted, raiseTo, rejamRate: r } = args;
  if (![pot, posted, raiseTo, r].every(fin)) return null;
  if (!(pot > 0) || !(raiseTo > posted) || !(r > 0) || !(r <= 1)) return null;
  const bf = fin(args.bubbleFactor) && args.bubbleFactor >= 1 ? args.bubbleFactor : 1;
  const raiseBestEv = (1 - r) * pot - bf * r * (raiseTo - posted);
  return { raiseBestEv, verdict: raiseBestEv < 0 ? 'fold' : 'keep' };
}
