/**
 * THE SHORT HEADS-UP BIG BLIND'S FOLD TO A SMALL OPEN, PRICED AS A CALL (2026-12-28, PLO lane worker huopen3 for lead-28)
 * holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice, default OFF. Wired in
 * HorseHoldemTournamentRaiseDefenceWiring (headsUpShortBigBlindCallAnswer).
 *
 * WHY. Heads-up under 15 big blinds the node of HorsePreflop that faces a raise is jam-or-fold: it has no call branch.
 * Of 615 such decisions of Nov 14 to Dec 13 2026 against an open to 2.1 big blinds, 502 were folds and one was a call,
 * where the call asks 1.1 to win 3.1 or more. The repo's own solved tables call about 30% there without an ante and
 * about 40% with one (docs/horse-root-causes.d/the-short-heads-up-big-blind-had-no-call.md).
 *
 * WHAT. Only a FOLD is replaced, and only by the CALL. No all-in is added: four earlier options re-decided the whole node
 * and added all-ins priced on a fold rate, and each failed its test. Every input is public or the Horse's own two cards;
 * no random draw, no clock, nobody's identity.
 *
 *   q x P - (1 - q) x C > 0.10 big blinds
 *     P  every chip in the pot now, the antes in;  C  the chips to call;
 *     e  the Horse's equity against the strongest W of hands (the fixed 169 x 169 table, the Horse's cards removed);
 *     W  the opener's own heads-up first-in raise share where his record is past two standard errors from the
 *        population's (10 chances or more), else the measured heads-up open share at the stack in play;
 *     q  the share of the pot won: the lower of 0.7 e and the measured out-of-position line at the stack-to-pot ratio
 *        the call leaves.
 */
import type { Card } from '../types.js';
import { holdemTopRange } from './HorseHoldemTournamentAllInCall.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import { realisedShareOutOfPosition } from './HorseHoldemTournamentRaiseDefenceSolved.js';
import { huOpenRaiseShare, openerWidthFromRecord } from './HorseHoldemTournamentShortHanded.js';

export const HU_SHORT_BB_CALL_OPTION =
  'holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice' as const;
/** The stack in play (big blinds) UNDER which the rule acts; from here huBbDefendsUnreadToPrice answers. */
export const HU_SHORT_BB_CALL_BELOW_BB = 20;
/** The largest open (raised to, big blinds) the rule prices. */
export const HU_SHORT_BB_CALL_MAX_OPEN_BB = 3;
/** The least value (big blinds over folding) that replaces a fold. */
export const HU_SHORT_BB_CALL_MARGIN_BB = 0.1;
/** The most of its equity a called hand is given. */
export const HU_SHORT_BB_CALL_SHARE = 0.7;

export interface HeadsUpShortBigBlindSpot {
  readonly cards: readonly Card[];
  /** Big blinds: every chip in the pot now, the chips to call, the open (raised to), the stack in play (the smaller
   *  whole stack of the two, chips already in included). */
  readonly potBB: number;
  readonly callBB: number;
  readonly openBB: number;
  readonly inPlayBB: number;
  /** The opener's own record of heads-up first-in raises, null where there is none. */
  readonly record: { readonly rfi: number; readonly rfiOpp: number } | null;
}
export interface HeadsUpShortBigBlindVerdict {
  readonly action: 'fold' | 'call';
  /** The value of the call over the fold, big blinds. */
  readonly call: number;
  readonly equity: number;
  /** The share of the pot the called hand is given. */
  readonly won: number;
  readonly width: number;
  readonly ownRecord: boolean;
}

/** The priced answer that replaces a fold ('fold': the fold stands); null where the hand cannot be priced. */
export function priceHeadsUpShortBigBlindCall(
  s: HeadsUpShortBigBlindSpot
): HeadsUpShortBigBlindVerdict | null {
  const nums = [s.potBB, s.callBB, s.openBB, s.inPlayBB];
  if (!nums.every(Number.isFinite) || !(s.callBB > 0) || !(s.potBB > 0)) return null;
  if (!(s.inPlayBB > s.openBB)) return null;
  const { width, own } = openerWidthFromRecord(
    s.record ? { rfi: s.record.rfi, rfiOpp: s.record.rfiOpp } : null,
    huOpenRaiseShare(s.inPlayBB)
  );
  const equity = equityVsRange(s.cards, holdemTopRange(width));
  if (equity === null) return null;
  const spr = (s.inPlayBB - s.openBB) / (s.potBB + s.callBB);
  const won = Math.min(HU_SHORT_BB_CALL_SHARE * equity, realisedShareOutOfPosition(equity, spr));
  const call = won * s.potBB - (1 - won) * s.callBB;
  return {
    action: call > HU_SHORT_BB_CALL_MARGIN_BB ? 'call' : 'fold',
    call,
    equity,
    won,
    width,
    ownRecord: own,
  };
}
