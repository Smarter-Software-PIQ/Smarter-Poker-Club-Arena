/**
 * THE BIG-BLIND CALL PRICE WITH A REALISED SHARE THAT REPEATS (lane lead-25 worker nlh28, 2026-12-24; option
 * holdemTournamentBigBlindCallShareIsReplicated, default OFF, read `=== true`; acts only where its parent
 * holdemTournamentBigBlindCallIsPricedAtEffectiveDepth acts). Wired in HorseHoldemTournamentRaiseDefenceWiring.
 *
 * WHY. The parent multiplies the hand's equity by a realised share = base + blind against blind + 12 bb or less + a
 * HAND-SHAPE term (12 shapes), fitted on the played calls of one week (Dec 4-10). The shape terms do not repeat from
 * one week to another (lane record succ27/B/WHY.md section 3: small pairs priced 1.0 +/- 0.24 bb high on Dec 16-22;
 * nlh28/item5: fitted on Dec 4-10 and Dec 16-22 together with a term kept only as far as the two weeks repeat it, the
 * precision-weighted covariance of the weeks' twelve shape terms is -0.0013, so every shape term is 0, while blind
 * against blind (+0.026) and 12 bb or less (+0.008) repeat and are kept). The fit kept a week's spread between shapes
 * as if it were a property of the shape.
 *
 * SECOND DESIGN (lead ruling Dec 24, bars nlh28/BARS-SHAPE-2.md). The first design dropped all twelve shape terms; its
 * rehearsal showed 50 of its 52 added calls were ace-high offsuit, the one shape whose term read negative in every
 * period looked at (Dec 4-10 -0.103; Dec 16-22 -0.050; both weeks pooled -0.081 +/- 0.040). The A-off term is KEPT,
 * fixed at the pooled -0.081 (BIG_BLIND_CALL_A_OFF_SHAPE_TERM). Keeping it was chosen AFTER looking at the hands of
 * Dec 4 to Dec 23: one shape picked out of twelve, so only hands from Dec 25 on are evidence for this option.
 *
 * WHAT. The same price with the share read without the hand-shape term for eleven shapes and with -0.081 for ace-high
 * offsuit: base + blind against blind + 12 bb or less (+ the A-off term), the first three from the parent's own table
 * (no new table, no new fit). The parent's module and table are not edited: this file holds
 * a copy of its price with the share handed in, and the law holds the copy to the original. Ranges, the opener's fold,
 * the 0.7 lower share, the 0.25 bb margin and the all-in rule are the parent's. Pure arithmetic, no clock, no draw.
 */
import type { Card } from '../types.js';
import { noteDecisionRuleReceipt } from './BrainTelemetry.js';
import { HOLDEM_CLASSES, STRENGTH_ORDER, holdemClassOf } from './HorseHoldemTournamentAllInCall.js';
import { classVsClassEquity } from './HorseHoldemTournamentRaiseDefence.js';
import { BIG_BLIND_CALL_SHARE } from './HorseHoldemTournamentBigBlindCall.data.js';
import {
  BIG_BLIND_CALL_FOLD_STRESS,
  BIG_BLIND_CALL_JAM_MAX_EFF_BB,
  BIG_BLIND_CALL_LOWER_SHARE,
  BIG_BLIND_CALL_MARGIN_BB,
  bigBlindHandShape,
  bigBlindOpenRange,
  bigBlindOpenerFold,
  type BigBlindCallSpot,
  type BigBlindCallVerdict,
  type BigBlindOpenerGroup,
} from './HorseHoldemTournamentBigBlindCall.js';

export const BIG_BLIND_CALL_SHARE_REPLICATED_OPTION =
  'holdemTournamentBigBlindCallShareIsReplicated' as const;

/**
 * The one hand-shape term kept: ace-high offsuit, the pooled read of Dec 4-10 and Dec 16-22 (38,270 played calls of
 * 1,000 Horses; raw -0.08138 +/- 0.0396). A fixed constant: never refitted for this option's grade.
 */
export const BIG_BLIND_CALL_A_OFF_SHAPE_TERM = -0.081;

/**
 * The realised share this option reads: the parent's base, blind against blind and 12 bb or less; no hand-shape term
 * except ace-high offsuit (BIG_BLIND_CALL_A_OFF_SHAPE_TERM).
 */
export function bigBlindReplicatedShare(
  cls: string,
  group: BigBlindOpenerGroup,
  effBB: number
): number {
  const s = BIG_BLIND_CALL_SHARE;
  return (
    s.base +
    s.blindOpener[group === 'sb' ? 1 : 0] +
    s.short[effBB <= BIG_BLIND_CALL_JAM_MAX_EFF_BB ? 1 : 0] +
    (bigBlindHandShape(cls) === 'A-off' ? BIG_BLIND_CALL_A_OFF_SHAPE_TERM : 0)
  );
}

/** The hero class's equity against the strongest `top` part (0..1) of a range given as per-class shares. */
function equityVsTop(hero: number, shares: readonly number[], top: number): number {
  let left = Number.POSITIVE_INFINITY;
  if (top < 1) {
    left = 0;
    for (let i = 0; i < 169; i++) left += shares[i];
    left *= Math.max(1e-9, top);
  }
  let num = 0;
  let den = 0;
  for (const v of STRENGTH_ORDER) {
    const w = Math.min(shares[v], left);
    if (w > 0) {
      num += w * classVsClassEquity(hero, v);
      den += w;
      left -= w;
      if (!(left > 1e-12)) break;
    }
  }
  return den > 0 ? num / den : 0;
}

/**
 * The parent's price with the realised share handed in: a line-for-line copy of priceBigBlindCall (the law holds the
 * copy to the original on every class, seat group and depth when it is handed the original share).
 */
export function priceBigBlindCallWith(
  s: BigBlindCallSpot,
  shareOf: (cls: string, group: BigBlindOpenerGroup, effBB: number) => number
): BigBlindCallVerdict | null {
  const cls = s.cards.length === 2 ? holdemClassOf(s.cards[0] as Card, s.cards[1] as Card) : null;
  const h = cls === null ? -1 : HOLDEM_CLASSES.indexOf(cls);
  if (cls === null || h < 0) return null;
  const nums = [s.potBB, s.callBB, s.heroBB, s.raiserBB, s.heroBetBB, s.openBB];
  if (!nums.every(Number.isFinite) || !(s.callBB > 0)) return null;
  const effBB = Math.min(s.heroBB, s.raiserBB);
  const range = bigBlindOpenRange(s.group, s.raiserBB);
  const equity = equityVsTop(h, range.shares, 1);
  const share = shareOf(cls, s.group, effBB);
  const callAt = (r: number, f: number) => {
    const q = Math.max(0, Math.min(1, r * equity));
    return q * s.potBB - f * (1 - q) * s.callBB;
  };
  // the all in: the opener folds at his measured rate, else he holds the top of his range
  const add = effBB - s.openBB;
  const jams = s.canShove && effBB <= BIG_BLIND_CALL_JAM_MAX_EFF_BB && add > 0;
  const of = jams ? bigBlindOpenerFold(s.group, add) : null;
  const risk = effBB - s.heroBetBB;
  const called = (p: number) => equityVsTop(h, range.shares, 1 - p);
  const low = of ? Math.max(0, of.fold - BIG_BLIND_CALL_FOLD_STRESS) : 0;
  const parts = of ? [of.fold, low].map((p) => ({ p, e: called(p) })) : [];
  const jamAt = (f: number): number | null =>
    of
      ? Math.min(
          ...parts.map(
            ({ p, e }) => p * s.potBB + (1 - p) * (e * (s.potBB + add) - f * (1 - e) * risk)
          )
        )
      : null;
  const answer = (f: number): BigBlindCallVerdict => {
    const call = callAt(share, f);
    const lowerCall = callAt(Math.min(share, BIG_BLIND_CALL_LOWER_SHARE), f);
    const allIn = jamAt(f);
    const M = BIG_BLIND_CALL_MARGIN_BB;
    // The all in only takes the place of a call worth making: a hand not worth the call stays folded, however often the
    // opener folds today (against late opens at 8-12 bb the all in alone would price in any two cards).
    const action = !(lowerCall > M)
      ? 'fold'
      : allIn !== null && allIn > call + M
        ? 'all_in'
        : 'call';
    return {
      action,
      call,
      lowerCall,
      allIn,
      equity,
      share,
      fold: of?.fold ?? null,
      bubble: f,
      rangeCell: range.cell,
      foldCell: of?.cell ?? null,
    };
  };
  const chips = answer(1);
  // A bubble factor only lowers a price, so a fold in chips stands without asking for one.
  if (chips.action === 'fold') return chips;
  const f = s.bubbleFactor();
  return f !== null && Number.isFinite(f) && f > 1 ? answer(f) : chips;
}

/** The option's price: the parent's, the share read with no hand-shape term but ace-high offsuit's. */
export function priceBigBlindCallReplicated(s: BigBlindCallSpot): BigBlindCallVerdict | null {
  return priceBigBlindCallWith(s, bigBlindReplicatedShare);
}

/**
 * The per-hand record of a decision this option changed: before = the parent's answer, after = this
 * option's. Recorded here (the source this option's declaration names), called by the wiring only
 * where the two answers differ.
 */
export function noteBigBlindCallShareReplicatedChange(
  before: 'fold' | 'call' | 'all_in',
  after: 'fold' | 'call' | 'all_in',
  toCall: number
): void {
  const as = (a: 'fold' | 'call' | 'all_in') =>
    a === 'call' ? { action: 'call', amount: toCall } : { action: a, amount: null };
  noteDecisionRuleReceipt(
    'holdem_tournament_big_blind_call_share_replicated_changed',
    as(before),
    as(after)
  );
}
