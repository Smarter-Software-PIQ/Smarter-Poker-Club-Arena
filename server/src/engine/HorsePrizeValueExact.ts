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

/** What each count of finished players is worth at every node, after some of the players of the hand; the walks share it. */
interface Worth {
  readonly of: Float64Array;
  readonly players: number;
  /** the prize still to be won at each node with one more player, by his stack */
  readonly read: Map<number, Float64Array>;
  readonly next: Map<number, Worth>;
}
export class PrizeField {
  /** e^(-stack t) at every node, by stack: the players of a hand come back in every outcome */
  private readonly decay = new Map<number, Float64Array>();
  /** time nodes, and at each node the distribution of the fixed players finished before it (index = count, below paid) */
  private readonly t: number[] = [];
  private readonly base: Float64Array[] = [];
  /** columns of each node that can still hold mass */
  private readonly width: number[] = [];
  /** where each node's columns start in a Worth, and how many players of the hand it leaves room for */
  private readonly from: number[] = [];
  private root: Worth | null = null;
  private room = 0;
  private readonly paid: number;
  private readonly fixed: number;
  private readonly firstPrize: number;
  /** multiplications done, for the cost law */
  work = 0;

  /**
   * fixedStacks: every live player whose stack no outcome of this decision changes. payouts: the ladder, first place first
   * (any scale). totalChips: all live chips. smallest: the smallest stack that will be asked for. expected: how many other
   * players of the hand will be asked for (more are fine, they only cost the shared work).
   */
  constructor(
    fixedStacks: readonly number[],
    private readonly payouts: readonly number[],
    totalChips: number,
    smallest: number,
    private readonly expected = 9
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
    const left = new Float64Array(stacks.length);
    for (let x = from; x <= to; x += PRIZE_VALUE_LOG_STEP) {
      const t = Math.exp(x);
      let mean = 0;
      let variance = 0;
      for (let i = 0; i < stacks.length; i++) {
        const q = Math.exp(-stacks[i] * t);
        left[i] = q;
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
      let n = 0;
      // four players in one pass: their own count (0 to 4 of them finished) spread over the columns
      for (; n + 4 <= stacks.length; n += 4) {
        const qa = left[n];
        const qb = left[n + 1];
        const qc = left[n + 2];
        const qd = left[n + 3];
        const ab0 = qa * qb;
        const ab1 = qa * (1 - qb) + (1 - qa) * qb;
        const ab2 = (1 - qa) * (1 - qb);
        const cd0 = qc * qd;
        const cd1 = qc * (1 - qd) + (1 - qc) * qd;
        const cd2 = (1 - qc) * (1 - qd);
        const w0 = ab0 * cd0;
        const w1 = ab0 * cd1 + ab1 * cd0;
        const w2 = ab0 * cd2 + ab1 * cd1 + ab2 * cd0;
        const w3 = ab1 * cd2 + ab2 * cd1;
        const w4 = ab2 * cd2;
        const top = Math.min(width - 1, filled + 3);
        let k = top;
        for (; k > 3; k--)
          p[k] = p[k] * w0 + p[k - 1] * w1 + p[k - 2] * w2 + p[k - 3] * w3 + p[k - 4] * w4;
        for (; k > 0; k--)
          p[k] =
            p[k] * w0 + p[k - 1] * w1 + (k > 1 ? p[k - 2] * w2 : 0) + (k > 2 ? p[k - 3] * w3 : 0);
        p[0] *= w0;
        filled = Math.min(width, filled + 4);
        this.work += 5 * top;
      }
      for (; n < stacks.length; n++) {
        const q = left[n];
        const done = 1 - q;
        const top = Math.min(width - 1, filled);
        for (let k = top; k > 0; k--) p[k] = p[k] * q + p[k - 1] * done;
        p[0] *= q;
        if (filled < width) filled++;
        this.work += 2 * top;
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

  /**
   * The prize still to be won at each node, given the other players of the hand at `others` (busted ones dropped). The players
   * of the hand are read from the prize side: what a count so far is worth once they too may have finished. That is the same
   * sum as adding them to the count, and the part common to two outcomes (`others` in one order) is computed once.
   */
  curve(others: readonly number[]): PrizeCurve {
    const live = others.filter((s) => s > 0);
    const place = this.fixed + live.length + 1;
    let worth = this.worthRoot(live.length);
    const last = live.length - 1;
    for (let j = 0; j < last; j++) worth = this.worthWith(worth, live[j]);
    // the last player is read together with the count
    const key = last < 0 ? 0 : live[last];
    let g = worth.read.get(key);
    if (g === undefined) {
      const d = last < 0 ? null : this.decayOf(key);
      g = new Float64Array(this.t.length);
      for (let i = 0; i < g.length; i++) {
        const p = this.base[i];
        const from = this.from[i];
        const width = this.width[i];
        const next = Math.min(width, this.paid - 1);
        let same = 0;
        let ahead = 0;
        for (let k = 0; k < width; k++) same += p[k] * worth.of[from + k];
        if (d !== null) for (let k = 0; k < next; k++) ahead += p[k] * worth.of[from + k + 1];
        const q = d === null ? 1 : d[i];
        g[i] = same * q + ahead * (1 - q);
        this.work += 2 * width;
      }
      worth.read.set(key, g);
    }
    return { g, place };
  }

  /** The prize of every count, at every node: what the walk above starts from. */
  private worthRoot(players: number): Worth {
    if (this.root === null || players > this.room) {
      this.room = Math.max(players, this.expected);
      this.from.length = 0;
      let size = 0;
      for (const width of this.width) {
        this.from.push(size);
        size += Math.min(this.paid, width + this.room);
      }
      const of = new Float64Array(size);
      for (let i = 0; i < this.width.length; i++) {
        const columns = Math.min(this.paid, this.width[i] + this.room);
        for (let k = 0; k < columns; k++)
          of[this.from[i] + k] = this.payouts[k] > 0 ? this.payouts[k] : 0;
      }
      this.root = { of, players: 0, read: new Map(), next: new Map() };
    }
    return this.root;
  }

  /** One more player: at each node he has finished before it or not. */
  private worthWith(before: Worth, stack: number): Worth {
    const held = before.next.get(stack);
    if (held !== undefined) return held;
    const d = this.decayOf(stack);
    const of = new Float64Array(before.of.length);
    const players = before.players + 1;
    for (let i = 0; i < d.length; i++) {
      const from = this.from[i];
      const q = d[i];
      const done = 1 - q;
      // the columns the players still to come can reach; a count of `paid` or more wins nothing
      const reach = this.width[i] + this.room - players;
      const columns = Math.min(this.paid - 1, reach);
      for (let k = from; k < from + columns; k++)
        of[k] = before.of[k] * q + before.of[k + 1] * done;
      if (reach >= this.paid) of[from + this.paid - 1] = before.of[from + this.paid - 1] * q;
      this.work += 2 * columns;
    }
    const worth: Worth = { of, players, read: new Map(), next: new Map() };
    before.next.set(stack, worth);
    return worth;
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
