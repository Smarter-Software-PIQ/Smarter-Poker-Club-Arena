/**
 * holdemThinViewBandReadsThePlatformRecord (default OFF; PLO/NLH lane worker memread28, 2026-12-24). THE FIRST CONSUMER
 * OF THE SHARED OPPONENT READ (./consumers.d/holdemThinViewBandReadsThePlatformRecord.json).
 *
 * Owner, 2026-12-23: Horses must remember the people they play. Measured Dec 23: the deciding Horse's own view held 9.4%
 * of the hands a new player had played in that game; in Hold'em tournaments a median 3 hands against 503 on the
 * platform. The preflop-line band read (HorseMind.bandFor: "a nit raised", "a maniac raised", "loose caller", "tight
 * caller") reads an opponent's raise rate and VPIP from the deciding Horse's own row, and only when that row holds 8
 * hands; under 8 it reads nothing. Since Dec 20 the own row held under 8 hands on 60% to 65% of Hold'em tournament
 * reads and 24% to 25% of Hold'em cash reads of a player with 50+ hands on the platform in that game and format.
 *
 * WHAT. Where the own row holds under THIN_VIEW_BAND_MIN_HANDS and the platform's shared row of THIS game and THIS
 * format (the exact table-size row with its sibling size, as every exploit read takes it; decayed public counts)
 * holds that many or more, the two rates are the shared read's (decisionOpponentKnowledge): the row's counts shrunk to
 * the population rate at the declared strength of `holdem.<format>.vpip` and `holdem.<format>.preflopRaise`. The live
 * rule's confidence and thresholds are applied by the caller, unchanged.
 *
 * Measured before the build (memread28/ev/JOB2.txt; Hold'em, Dec 20 8 PM to Dec 24 9 AM Central, 108 players, 8,072
 * player-hands where a deciding Horse held under 8 hands and the row held 8+, one step ahead, each player one cluster):
 * squared error against the population rate lower by 0.0314 +/- 0.0071 for VPIP and 0.0053 +/- 0.0014 for the raise
 * rate, above zero on every day and in both formats. Chosen on those hands: they are not evidence.
 *
 * NEVER: another game or the other format (the caller hands in the row of the decision's own variant and mode, and
 * this module refuses a format it has no declared statistic for); a card, shown or not (the row holds hands, VPIP
 * hands and raise hands); an identity input (a user id is a map key: the same rows give the same read for anyone); a
 * clock, a random draw, a write, a throw.
 */
import { decisionOpponentKnowledge } from './decisionOpponentKnowledge.js';

/** The live band rule's own gate (HorseMind.bandFor: `s.hands >= 8`): the read applies under it, the row at or above it. */
export const THIN_VIEW_BAND_MIN_HANDS = 8;

/**
 * The population rate of each statistic by format: every player's public actions in hands with a measured player dealt
 * in, Nov 22 to Dec 21 2026 (lane folder adapt25/out/FIT.txt: cash n 8,666, tournaments n 30,356). One prior per format
 * for every opponent; never chosen by who the opponent is.
 */
export const THIN_VIEW_BAND_PRIORS: Readonly<
  Record<'cash' | 'tournament', { readonly vpip: number; readonly preflopRaise: number }>
> = Object.freeze({
  cash: Object.freeze({ vpip: 0.481, preflopRaise: 0.122 }),
  tournament: Object.freeze({ vpip: 0.269, preflopRaise: 0.119 }),
});

/** The public counts of one row: hands dealt in, hands he put chips in by choice, hands he raised before the flop. */
export interface BandRowCounts {
  readonly hands: number;
  readonly vpip: number;
  readonly pfr: number;
}

export interface ThinViewBandRead {
  /** the hands the platform row held (the live rule's confidence is min(1, hands / 25)) */
  readonly hands: number;
  readonly vpipRate: number;
  readonly pfrRate: number;
}

const usable = (c: BandRowCounts | null | undefined): c is BandRowCounts =>
  !!c &&
  Number.isFinite(c.hands) &&
  Number.isFinite(c.vpip) &&
  Number.isFinite(c.pfr) &&
  c.hands > 0 &&
  c.vpip >= 0 &&
  c.pfr >= 0;

/**
 * The band read of a thin own view, or null (the caller then reads exactly as before).
 * `own`: the deciding Horse's own row (any size; absent when it has none). `row`: the platform's shared row of the
 * decision's own game and format. Null unless the game is Hold'em, the own row holds under the gate and the platform
 * row holds the gate or more.
 */
export function thinViewBandRead(
  opponentId: string,
  game: string | null | undefined,
  format: string | null | undefined,
  own: BandRowCounts | null | undefined,
  row: BandRowCounts | null | undefined
): ThinViewBandRead | null {
  try {
    if (game !== 'holdem') return null;
    if (format !== 'cash' && format !== 'tournament') return null;
    if (usable(own) && own.hands >= THIN_VIEW_BAND_MIN_HANDS) return null;
    if (!usable(row) || row.hands < THIN_VIEW_BAND_MIN_HANDS) return null;
    const prior = THIN_VIEW_BAND_PRIORS[format];
    const ownOf = (hits: number): readonly [number, number] | null =>
      usable(own) ? [own.hands, Math.min(own.hands, hits)] : null;
    const vpip = decisionOpponentKnowledge(opponentId, `holdem.${format}.vpip`, {
      prior: prior.vpip,
      atMs: 0,
      own: ownOf(own?.vpip ?? 0),
      platform: [row.hands, Math.min(row.hands, row.vpip)],
    });
    const pfr = decisionOpponentKnowledge(opponentId, `holdem.${format}.preflopRaise`, {
      prior: prior.preflopRaise,
      atMs: 0,
      own: ownOf(own?.pfr ?? 0),
      platform: [row.hands, Math.min(row.hands, row.pfr)],
    });
    if (!vpip || !pfr) return null;
    return Object.freeze({ hands: row.hands, vpipRate: vpip.p, pfrRate: pfr.p });
  } catch {
    return null;
  }
}
