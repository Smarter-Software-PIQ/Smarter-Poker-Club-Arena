/**
 * ═══ HOLD'EM TOURNAMENT BLIND DEFENCE, ROBUSTLY PRICED (2026-12-10, PLO lead-17 nlh-bd2) ════════
 *
 * The successor of holdemTournamentBlindDefenceIsPriced (its code stays as its record). Same node: three or more
 * dealt, the Horse a blind facing the first raise, that raise not all in, nobody else in, effective <= 25 big blinds,
 * preflop, not All-In-Or-Fold (HorseHoldemTournamentRaiseDefenceWiring decides the scope).
 *
 * WHY (DISAGREEMENT.md of the lane, node by node on the 66 scored HVH48-E nodes, both hands known, the raiser's range
 * measured on 15,183 later hands with each player counted once): BlindDefence's changes facing a non-all-in open were
 * worth -0.07 +/- 0.08 bb (n 33, at the solved realisation; -0.16 +/- 0.08 at a flat 0.72) where it flipped a fold or
 * a call, because it played the equilibrium mix by a random draw (indifferent only against the equilibrium opponent)
 * or the equilibrium's pure action, with no margin over the decision it replaced; it replaced non-all-in raises it does
 * not price against the measured opponent (raise -> jam -0.63 +/- 0.40, real hands -1.48 +/- 1.01, n 9); and it
 * switched the all-in call price to the solved re-jam range, a decision outside its node (the calls it made lose on
 * real hands). This option keeps what was right (short committed calls, jams that beat a call by a margin) and drops
 * the rest by one rule:
 *
 * THE RULE. Fold, call and all in are each priced (big blinds, relative to folding) under three models the code
 * already has: m1 the equilibrium-anchored opponent moved by the measured population and his own record, at the solved
 * realisation, losses weighted by the live bubble factor; m2 the solution's own opponent at the same realisation,
 * chip EV; m3 the v1 price (the measured open width and fold-to-jam priors, the stated v1 realisation, squeeze and
 * overcall of the players behind). The reference decision (the answer with the option off) is kept unless another
 * action beats it under EVERY model: gain(a) = min over the models of EV(a) - EV(reference); the action of largest
 * gain is played only when that gain is at least ROBUST_MARGIN_BB. A reference that is not one of the three (a
 * non-all-in raise) or an action a model cannot price is never replaced. No random number is drawn.
 */

/** The least gain (big blinds) under every model for which a priced action replaces the reference decision. */
export const ROBUST_MARGIN_BB = 0.1;
export const ROBUST_ACTIONS = ['fold', 'call', 'all_in'] as const;
export type RobustAction = (typeof ROBUST_ACTIONS)[number];
export const HOLDEM_BLIND_DEFENCE_ROBUST_VERSION =
  'holdem-tournament-blind-defence-robust-v1' as const;

/** One model's expected values (big blinds, relative to folding); null where the model cannot price the action. */
export interface RobustModelEvs {
  readonly name: 'anchored_moved' | 'anchored_solution' | 'v1_measured';
  readonly call: number | null;
  readonly all_in: number | null;
}

export interface RobustVerdict {
  /** The reference decision's shape, null when it is not one of the three priced actions. */
  readonly reference: RobustAction | null;
  /** The action to play instead of the reference; null keeps the reference. */
  readonly action: RobustAction | null;
  /** The largest least gain over the models (big blinds); -Infinity when nothing can be compared. */
  readonly gain: number;
  readonly gains: Readonly<Record<RobustAction, number>>;
  readonly models: readonly RobustModelEvs[];
  readonly margin: number;
  readonly version: typeof HOLDEM_BLIND_DEFENCE_ROBUST_VERSION;
}

const evOf = (m: RobustModelEvs, a: RobustAction): number | null =>
  a === 'fold' ? 0 : a === 'call' ? m.call : m.all_in;

/**
 * The robust answer: keep the reference unless an action beats it by at least `margin` under every model. Ties of the
 * largest gain are broken by the fixed order fold, call, all in (the earlier one kept). Pure arithmetic.
 */
export function robustBlindDefence(
  reference: string,
  models: readonly RobustModelEvs[],
  margin: number = ROBUST_MARGIN_BB
): RobustVerdict {
  const ref = (ROBUST_ACTIONS as readonly string[]).includes(reference)
    ? (reference as RobustAction)
    : null;
  const gains: Record<RobustAction, number> = {
    fold: -Infinity,
    call: -Infinity,
    all_in: -Infinity,
  };
  let best: RobustAction | null = null;
  let bestGain = -Infinity;
  if (ref !== null && models.length > 0) {
    for (const a of ROBUST_ACTIONS) {
      if (a === ref) continue;
      let g = Infinity;
      for (const m of models) {
        const ea = evOf(m, a);
        const er = evOf(m, ref);
        if (ea === null || er === null || !Number.isFinite(ea) || !Number.isFinite(er)) {
          g = -Infinity;
          break;
        }
        g = Math.min(g, ea - er);
      }
      gains[a] = g;
      if (g > bestGain + 1e-12) {
        bestGain = g;
        best = a;
      }
    }
  }
  const play = best !== null && bestGain >= margin - 1e-12 ? best : null;
  return {
    reference: ref,
    action: play,
    gain: bestGain,
    gains,
    models,
    margin,
    version: HOLDEM_BLIND_DEFENCE_ROBUST_VERSION,
  };
}
