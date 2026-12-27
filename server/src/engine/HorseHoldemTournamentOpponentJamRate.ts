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
 *       case (he folds whenever he does not move all in): (1 - rate) x pot - rate x (raise - posted). Where the open
 *       jam, priced against the top `callRate` of hands, beats that best case and the fold, the raise becomes the
 *       jam; where the best case itself loses and the jam does not win, the raise becomes the fold (the check when
 *       nothing is owed);
 *   (c) first in against him alone, the Horse's fold becomes the open jam where his record of calling all-ins is
 *       below the engine's caller width and the jam priced against the top `callRate` of hands wins chips.
 * A limp is not valued (its value is made after the flop) and is never chosen here.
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

export interface JamRateOpenPrice {
  /** chips, against folding now: the open jam; null where it could not be priced */
  readonly jamEv: number | null;
  /** chips, against folding now: the small raise at its best case (he folds whenever he does not move all in) */
  readonly raiseBestEv: number | null;
  readonly verdict: 'jam' | 'fold' | 'keep';
}

/**
 * (b) and (c): the Horse first in against one opponent. Chips are measured against folding now (0).
 *   jam   = (1 - c) x pot + c x (e x (total - risk) - BF x (1 - e) x risk), e the Horse's equity against the top c of
 *           hands, `total` the pot when both are all in, `risk` what the Horse adds to get there, BF the bubble
 *           factor; with no record of his calls it is the lower of that at the engine's caller width and at his
 *           re-jam rate (a player who re-jams that often is not assumed to call an all-in less often);
 *   raise = (1 - r) x pot - r x (raiseTo - posted) at its best case, only where the Horse folds to his re-jam.
 * `rejam` null: no read of his re-jams (the raise is kept). `callRate` is his record where there is one, else the
 * engine's caller width.
 */
export function jamRateOpenPrice(args: {
  hero: readonly Card[];
  standing: 'raise' | 'fold';
  /** the pot now, and what the Horse has posted of it */
  pot: number;
  posted: number;
  /** the raise the Horse was about to make (street total) */
  raiseTo: number;
  /** the smaller of the two whole stacks, and dead chips neither of them posted */
  effective: number;
  dead: number;
  bubbleFactor: number;
  rejamRate: number | null;
  /** true where the Horse's hand calls his re-jam at `rejamRate` (then the raise is not a raise-fold) */
  callsTheRejam: boolean;
  callRate: number;
  /** true where callRate is his own record (required for (c)) */
  callRateIsHis: boolean;
}): JamRateOpenPrice {
  const keep: JamRateOpenPrice = { jamEv: null, raiseBestEv: null, verdict: 'keep' };
  const { pot, posted, effective, dead } = args;
  if (![pot, posted, effective, dead, args.callRate].every(fin)) return keep;
  if (!(pot > 0) || !(effective > posted) || !(args.callRate > 0) || !(args.callRate <= 1))
    return keep;
  const bf = fin(args.bubbleFactor) && args.bubbleFactor >= 1 ? args.bubbleFactor : 1;
  const risk = effective - posted;
  const total = 2 * effective + Math.max(0, dead);
  const jamAt = (c: number): number | null => {
    const e = holdemExactHeadsUpEquity(args.hero, holdemTopRange(c));
    return e === null ? null : (1 - c) * pot + c * (e * (total - risk) - bf * (1 - e) * risk);
  };
  let jamEv = jamAt(args.callRate);
  if (jamEv === null) return keep;
  // Without his own record of calling all-ins, a player who re-jams `rejamRate` of the time is not assumed to call
  // an all-in less often than that: the jam is priced at the engine's caller width AND at his re-jam rate, and the
  // lower value stands.
  if (
    !args.callRateIsHis &&
    args.rejamRate !== null &&
    fin(args.rejamRate) &&
    args.rejamRate > args.callRate
  ) {
    const wide = jamAt(Math.min(1, args.rejamRate));
    if (wide === null) return keep;
    jamEv = Math.min(jamEv, wide);
  }
  if (args.standing === 'fold') {
    return {
      jamEv,
      raiseBestEv: null,
      verdict: args.callRateIsHis && jamEv > 0 ? 'jam' : 'keep',
    };
  }
  const r = args.rejamRate;
  if (r === null || !fin(r) || args.callsTheRejam || !fin(args.raiseTo) || !(args.raiseTo > posted))
    return { jamEv, raiseBestEv: null, verdict: 'keep' };
  const raiseBestEv = (1 - r) * pot - bf * r * (args.raiseTo - posted);
  if (jamEv > raiseBestEv && jamEv > 0) return { jamEv, raiseBestEv, verdict: 'jam' };
  if (raiseBestEv < 0 && !(jamEv > 0)) return { jamEv, raiseBestEv, verdict: 'fold' };
  return { jamEv, raiseBestEv, verdict: 'keep' };
}
