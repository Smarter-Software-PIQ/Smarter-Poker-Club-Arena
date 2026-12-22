/**
 * PRIZE VALUE WITHOUT CLOCKS (PLO lead-24 worker shortcalls24, 2026-12-21; read only by
 * holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls, default OFF).
 *
 * The Malmuth-Harville prize equity of one player by quadrature instead of random clocks. Malmuth-Harville is the finishing
 * order of independent exponential keys with rate = stack (smallest key finishes first), so a player's equity is
 *   integral over his key t of (his density at t) x E[prize | how many of the others finished before t],
 * and the number of others who finished before t is a sum of independent yes/no terms (1 - e^(-stack t)). Both are computed,
 * not drawn: the value does not depend on the order of the field's stacks, on a seed or on a trial count, and two states of
 * the same field are compared without sampling noise (the open-jam option's clock estimate changed sides on 11% of its nodes
 * when the other tables' stacks were reordered: lane shortverify24). Pure.
 */

/** Step of the quadrature in log time. */
export const PRIZE_VALUE_LOG_STEP = 0.3;
/** Columns of the finishing-count distribution kept beyond its mean, in standard deviations. */
export const PRIZE_VALUE_COUNT_SPREAD = 5;

/** What is still to be won at each time node, given everybody but the Horse, and the place it takes if it busts. */
export interface PrizeCurve {
  readonly g: Float64Array;
  readonly place: number;
}

export class PrizeField {
  /** e^(-stack t) at every node, by stack: the players of a hand come back in every outcome */
  private readonly decay = new Map<number, Float64Array>();
  /** time nodes, and at each node the distribution of the fixed players finished before it (index = count, below paid) */
  private readonly t: number[] = [];
  private readonly base: Float64Array[] = [];
  /** columns of each node that can still hold mass */
  private readonly width: number[] = [];
  private readonly paid: number;
  private readonly fixed: number;
  private readonly firstPrize: number;
  /** multiply-adds done, for the cost law */
  work = 0;

  /**
   * fixedStacks: every live player whose stack no outcome of this decision changes. payouts: the ladder, first place first
   * (any scale). totalChips: all live chips. smallest: the smallest stack that will be asked for.
   */
  constructor(
    fixedStacks: readonly number[],
    private readonly payouts: readonly number[],
    totalChips: number,
    smallest: number
  ) {
    let paid = 0;
    for (let i = 0; i < payouts.length; i++) if (payouts[i] > 0) paid = i + 1;
    this.paid = paid;
    this.firstPrize = payouts[0] > 0 ? payouts[0] : 0;
    // sorted, so the sums are the same whatever order the field came in
    const stacks = fixedStacks.filter((s) => s > 0).sort((a, b) => a - b);
    this.fixed = stacks.length;
    const from = Math.log(1e-3 / totalChips);
    const to = Math.log(30 / Math.max(smallest, totalChips * 1e-6));
    for (let x = from; x <= to; x += PRIZE_VALUE_LOG_STEP) {
      const t = Math.exp(x);
      let mean = 0;
      let variance = 0;
      for (const s of stacks) {
        const q = Math.exp(-s * t);
        mean += 1 - q;
        variance += q * (1 - q);
      }
      const spread = PRIZE_VALUE_COUNT_SPREAD * Math.sqrt(variance) + 1;
      // everybody paid has finished before every later node: nothing is left to win
      if (mean - spread >= paid) break;
      const width = Math.min(paid, Math.ceil(mean + spread) + 1);
      const p = new Float64Array(paid);
      p[0] = 1;
      let filled = 1;
      for (const s of stacks) {
        const q = Math.exp(-s * t);
        const done = 1 - q;
        const top = Math.min(width - 1, filled);
        for (let k = top; k > 0; k--) p[k] = p[k] * q + p[k - 1] * done;
        p[0] *= q;
        if (filled < width) filled++;
        this.work += top;
      }
      this.t.push(t);
      this.base.push(p);
      this.width.push(width);
    }
  }

  private decayOf(stack: number): Float64Array {
    let d = this.decay.get(stack);
    if (d === undefined) {
      d = new Float64Array(this.t.length);
      for (let i = 0; i < d.length; i++) d[i] = Math.exp(-stack * this.t[i]);
      this.decay.set(stack, d);
    }
    return d;
  }

  /** The prize still to be won at each node, given the other players of the hand at `others` (busted ones dropped). */
  curve(others: readonly number[]): PrizeCurve {
    const live = others.filter((s) => s > 0).sort((a, b) => a - b);
    const decay = live.map((s) => this.decayOf(s));
    const g = new Float64Array(this.t.length);
    const p = new Float64Array(this.paid);
    for (let i = 0; i < this.t.length; i++) {
      p.set(this.base[i]);
      let width = this.width[i];
      for (const d of decay) {
        const q = d[i];
        const done = 1 - q;
        if (width < this.paid) width++;
        for (let k = width - 1; k > 0; k--) p[k] = p[k] * q + p[k - 1] * done;
        p[0] *= q;
        this.work += width;
      }
      let v = 0;
      for (let k = 0; k < width; k++) v += p[k] * this.payouts[k];
      g[i] = v;
    }
    return { g, place: this.fixed + live.length + 1 };
  }

  /** The Horse's prize equity holding `chips`; at 0 chips it finishes behind everyone still alive. */
  equity(chips: number, curve: PrizeCurve): number {
    if (!(chips > 0)) return this.payouts[curve.place - 1] ?? 0;
    const { g } = curve;
    const d = this.decayOf(chips);
    let v = 0;
    for (let i = 0; i < g.length; i++) v += this.t[i] * d[i] * g[i];
    v *= chips * PRIZE_VALUE_LOG_STEP;
    // before the first node nobody else has finished
    const start = this.t.length > 0 ? this.t[0] * Math.exp(-PRIZE_VALUE_LOG_STEP / 2) : 0;
    return v + (1 - Math.exp(-chips * start)) * this.firstPrize;
  }
}
