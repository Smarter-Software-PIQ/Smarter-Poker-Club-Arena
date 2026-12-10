/**
 * ═══ HOLD'EM TOURNAMENT SHORT-HANDED BLINDS, PRICED (2026-12-10, PLO lead-17 worker nlh-hu; default OFF) ═══
 * Option holdemTournamentShortHandedBlindsArePriced. Pure arithmetic: no clock, no random draw, no unshown card.
 *
 * THE DEFECT (measured, nlh-hu LOG; 1,707 heads-up big-blind and 1,075 three-handed small-blind nodes, Dec 6-9):
 *   - heads-up big blind facing one non-all-in raise folded 85% at 12bb or less and 53% at 12-25bb (the price asks
 *     for about 25-30% equity). Source: HorsePreflop's short-stack node (12bb or less, the M zones, the short-handed
 *     zone) answers any faced raise with a jam over a FIXED strength bar (0.72; V77 only ever raises it) or a fold. It
 *     has no call branch and reads neither the price nor the opener's width: the same jam-or-fold shape the blind
 *     defence option replaced three-or-more-handed.
 *   - three-handed small blind first in (button folded) folded 44% at 12-20bb and 40% at 20-40bb. Source: the V70
 *     open chart's three-handed row (OPEN_TARGET_THREE, one width at every depth, a deep-stack chart) answers it once
 *     the push/fold zone ends; nothing prices the jam a 12-20bb small blind has against one big blind.
 *
 * THE PRICE (chips, relative to folding now; P the pot now, C the call, Ah / Ar the chips the Horse / the opponent
 * add all in, BF the Horse's pay-jump bubble factor where the node carries one, else 1; e(h, R) the class-table
 * equity of class h against range R, combos weighted, no card removal):
 *   heads-up big blind (a): the opener's range O = the top w of the strength order, w his measured open-raise share at
 *     this depth (each player counted once; his own first-in raise record where it is more than two standard errors
 *     from the population's). Fold 0. Call s P - BF (1 - s) C, s = the out-of-position realised share of the repo's
 *     self-play realisation table at e(h, O) and the stack-to-pot ratio after the call. Jam f P + (1 - f)(e(h, K)(P + Ar)
 *     - BF (1 - e(h, K)) Ah), K his calling hands of O, f = the share of O that folds.
 *   three-handed small blind first in (b): fold 0; jam f P + (1 - f)(e(h, K)(P + Ar) - BF (1 - e(h, K)) Ah), K the
 *     big blind's calling hands (any two dealt).
 *   His call K is his chip-EV best response to the Horse's own jam range J (a top prefix of his range along the strength
 *   order), and J is the set of classes whose jam beats folding (and calling, in (a)) against K: the fixed point,
 *   found by bisection on K (solveSpot). Pricing the
 *   jam against a call that is right against it means no fold the opponent does not have is assumed; only his own
 *   record (fold to a re-raise, more than two standard errors from the population's) moves f off the best response.
 * THE ANSWER: (a) the best of fold / call / jam where legal; the engine's non-all-in re-raise is kept. (b) an engine
 * fold becomes the jam when the jam beats folding; the engine's raise, limp and jam are kept.
 */
import {
  HOLDEM_CLASSES,
  STRENGTH_ORDER,
  holdemClassComboCount,
} from './HorseHoldemTournamentAllInCall.js';
import { classVsClassEquity } from './HorseHoldemTournamentRaiseDefence.js';
import { realisedShareOutOfPosition } from './HorseHoldemTournamentRaiseDefenceSolved.js';

export const HOLDEM_SHORT_HANDED_PRICE_VERSION =
  'holdem-tournament-short-handed-blinds-v1' as const;

/**
 * The heads-up small blind's measured first-in non-all-in raise share by effective depth (big blinds), each player
 * counted once (the mean of every player's own share, players with 3 or more opportunities), from every NLH
 * tournament hand dealt to two, 2026-12-06 06:00Z .. 2026-12-10 06:00Z (nlh-hu job/meas.py; no cards read). Cells:
 * [centre bb, share, opportunities, players, top player's share of the cell]. Linear between centres, flat outside.
 */
export const HU_OPEN_RAISE_SHARE: ReadonlyArray<readonly [number, number, number, number, number]> =
  Object.freeze([
    [8, 0.345, 629, 146, 0.027],
    [16, 0.535, 1075, 195, 0.018],
    [25, 0.786, 561, 151, 0.025],
    [40, 0.803, 509, 118, 0.035],
  ] as const);

/** The population open-raise share at this depth. */
export function huOpenRaiseShare(depthBB: number): number {
  const c = HU_OPEN_RAISE_SHARE;
  const x = Number.isFinite(depthBB) ? depthBB : c[c.length - 1][0];
  if (x <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++)
    if (x <= c[i][0]) {
      const t = (x - c[i - 1][0]) / (c[i][0] - c[i - 1][0]);
      return c[i - 1][1] + t * (c[i][1] - c[i - 1][1]);
    }
  return c[c.length - 1][1];
}

/**
 * His own record of one share against the population's: the ratio of his posterior mean to the population mean,
 * only where it is more than two standard errors (binomial, at the population mean, on his decayed opportunities)
 * from it, on 10 opportunities or more. Null otherwise: the population stands.
 */
export function ownRecordRatio(
  own: { mean: number; n: number } | null,
  popMean: number | null
): number | null {
  if (!own || popMean === null || !(popMean > 0 && popMean < 1)) return null;
  if (!(own.n >= 10) || !Number.isFinite(own.mean)) return null;
  const se = Math.sqrt((popMean * (1 - popMean)) / own.n);
  if (!(Math.abs(own.mean - popMean) > 2 * se)) return null;
  return own.mean / popMean;
}

const N = 169;
const CC: Float64Array = (() => {
  const a = new Float64Array(N);
  for (let i = 0; i < N; i++) a[i] = holdemClassComboCount(HOLDEM_CLASSES[i]);
  return a;
})();
/** E[h * 169 + v]: class-table equity of h against v. */
const E: Float64Array = (() => {
  const a = new Float64Array(N * N);
  for (let h = 0; h < N; h++) for (let v = 0; v < N; v++) a[h * N + v] = classVsClassEquity(h, v);
  return a;
})();

/** Prefix tables along the strength order (built once at load): CUM[k] the combos of its first k classes, PNUM[h * 170
 *  + k] the combo-weighted equity numerator of class h against them. Every range the price reads on HIS side (his
 *  open range, his call of the jam) is a top prefix of this order, so its equity is one table read. */
const ORDER: readonly number[] = STRENGTH_ORDER;
const CUM: Float64Array = (() => {
  const a = new Float64Array(N + 1);
  for (let k = 0; k < N; k++) a[k + 1] = a[k] + CC[ORDER[k]];
  return a;
})();
const PNUM: Float64Array = (() => {
  const a = new Float64Array(N * (N + 1));
  for (let h = 0; h < N; h++) {
    const row = h * (N + 1);
    for (let k = 0; k < N; k++) a[row + k + 1] = a[row + k] + CC[ORDER[k]] * E[h * N + ORDER[k]];
  }
  return a;
})();
const TOTAL_COMBOS = CUM[N];
/** The prefix of x combos: its last whole class index k and the combos taken from class ORDER[k]. */
function prefixAt(x: number): { k: number; part: number } {
  const v = Math.max(0, Math.min(TOTAL_COMBOS, x));
  let lo = 0;
  let hi = N;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (CUM[mid] <= v) lo = mid;
    else hi = mid - 1;
  }
  return { k: lo, part: lo < N ? v - CUM[lo] : 0 };
}
/** Class h's equity numerator against the top x combos (x > 0). */
function prefixNum(h: number, at: { k: number; part: number }): number {
  const base = PNUM[h * (N + 1) + at.k];
  return at.k < N && at.part > 0 ? base + at.part * E[h * N + ORDER[at.k]] : base;
}

export interface ShortHandedSpot {
  /** 'hu_bb': the heads-up big blind facing the raise; 'sb3': the three-handed small blind first in. */
  node: 'hu_bb' | 'sb3';
  /** The Horse's class index (HOLDEM_CLASSES). */
  hero: number;
  /** Chips in the middle now (antes, blinds, the raise). */
  pot: number;
  /** The Horse's call now. */
  toCall: number;
  /** Chips the Horse / the opponent add when the Horse is all in and called. */
  heroAdds: number;
  oppAdds: number;
  /** Stack-to-pot after a call (hu_bb), for the realisation table. */
  sprAfterCall: number;
  /** The opener's range width (hu_bb); ignored for sb3 (the big blind holds any two). */
  openWidth: number;
  /** His own fold-to-re-raise ratio past two standard errors (fold share x ratio), or null. */
  foldRatio: number | null;
  bubbleFactor: number;
  canCall: boolean;
  canJam: boolean;
}

export interface ShortHandedVerdict {
  readonly version: typeof HOLDEM_SHORT_HANDED_PRICE_VERSION;
  readonly node: 'hu_bb' | 'sb3';
  readonly action: 'fold' | 'call' | 'jam';
  readonly ev: { readonly fold: 0; readonly call: number | null; readonly jam: number | null };
  /** The opponent's range width, his fold to the jam, the Horse's jam range width, bisection steps used. */
  readonly openWidth: number;
  readonly oppFold: number;
  readonly jamWidth: number;
  readonly iterations: number;
  readonly ownRecord: boolean;
}

/** Bisection steps on his call (combos along the strength order). */
const STEPS = 24;
interface Solved {
  readonly callEv: Float64Array;
  readonly jamEv: Float64Array;
  readonly oppFold: number;
  readonly jamWidth: number;
  readonly steps: number;
}
let memoKey = '';
let memoSolved: Solved | null = null;
/** Forget the memoised spot (timing harnesses and tests: the next read solves from scratch). */
export function resetShortHandedPriceMemo(): void {
  memoKey = '';
  memoSolved = null;
}

/**
 * The spot's fixed point (independent of the Horse's own class; memoised for repeat reads of one spot). His call is a
 * top prefix of his range of x combos. For a given x the Horse's best response J(x) is every class whose jam beats
 * folding (and calling); his best response to J(x) is the prefix g(x) down to the last class whose equity against J(x)
 * pays the price. Calling wider makes the Horse jam a stronger range, which makes him call narrower: g falls as x
 * rises, so the crossing x = g(x) is found by bisection. His own record (fold to a re-raise past two standard errors)
 * scales his fold off the best response before the crossing is taken.
 */
function solveSpot(s: ShortHandedSpot): Solved | null {
  const key = [
    s.node,
    s.pot,
    s.toCall,
    s.heroAdds,
    s.oppAdds,
    s.sprAfterCall,
    s.openWidth,
    s.foldRatio,
    s.bubbleFactor,
    s.canCall,
    s.canJam,
  ].join('|');
  if (key === memoKey && memoSolved) return memoSolved;
  const bf = Number.isFinite(s.bubbleFactor) && s.bubbleFactor > 0 ? s.bubbleFactor : 1;
  const P = s.pot;
  const Ah = s.heroAdds;
  const Ar = s.oppAdds;
  const price = Ar / (P + Ah + Ar);
  // His range: the opener's top w (hu_bb), any two (sb3: the big blind). xO its combos.
  const xO =
    s.node === 'hu_bb' ? Math.max(0.03, Math.min(1, s.openWidth)) * TOTAL_COMBOS : TOTAL_COMBOS;
  const atO = prefixAt(xO);
  const kO = atO.part > 0 ? atO.k : atO.k - 1; // the last class (even partly) in his range
  // Call value of every class (hu_bb only): realised share of the pot against his range.
  const callEv = new Float64Array(N).fill(-Infinity);
  if (s.node === 'hu_bb' && s.canCall && s.toCall > 0) {
    for (let h = 0; h < N; h++) {
      const sh = realisedShareOutOfPosition(prefixNum(h, atO) / xO, s.sprAfterCall);
      callEv[h] = sh * P - bf * (1 - sh) * s.toCall;
    }
  }
  const ratio =
    s.foldRatio !== null && Number.isFinite(s.foldRatio) && (s.foldRatio as number) > 0
      ? (s.foldRatio as number)
      : null;
  const jamEv = new Float64Array(N);
  const J = new Uint8Array(N);
  /** The Horse's jam values and jam set against his call of the top x combos. */
  const horseAgainst = (x: number): void => {
    const f = 1 - x / xO;
    const at = x > 0 ? prefixAt(x) : null;
    for (let h = 0; h < N; h++) {
      const winCalled = at ? prefixNum(h, at) / xO : 0; // (1 - f) e(h, K)
      jamEv[h] = f * P + winCalled * (P + Ar + bf * Ah) - (1 - f) * bf * Ah;
      J[h] = s.canJam && jamEv[h] > 0 && jamEv[h] > callEv[h] ? 1 : 0;
    }
  };
  /** His response (combos) to the Horse's current jam set: best response, then his own record. */
  const hisCall = (): number => {
    let den = 0;
    for (let h = 0; h < N; h++) if (J[h]) den += CC[h];
    if (!(den > 0)) return 0;
    const eJ = (v: number): number => {
      let num = 0;
      const row = v * N;
      for (let h = 0; h < N; h++) if (J[h]) num += CC[h] * E[row + h];
      return num / den;
    };
    let lo = -1;
    let hi = kO;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (eJ(ORDER[mid]) >= price) lo = mid;
      else hi = mid - 1;
    }
    let x = lo < 0 ? 0 : Math.min(xO, CUM[lo + 1]);
    if (ratio !== null) x = (1 - Math.max(0, Math.min(0.97, (1 - x / xO) * ratio))) * xO;
    return x;
  };
  let lo = 0;
  let hi = xO;
  let steps = 0;
  for (let i = 0; i < STEPS && hi - lo > 1e-6 * xO; i++) {
    steps = i + 1;
    const mid = (lo + hi) / 2;
    horseAgainst(mid);
    if (hisCall() > mid) lo = mid;
    else hi = mid;
  }
  const x = (lo + hi) / 2;
  horseAgainst(x);
  let jw = 0;
  for (let c = 0; c < N; c++) if (J[c]) jw += CC[c];
  const solved: Solved = {
    callEv,
    jamEv: Float64Array.from(jamEv),
    oppFold: 1 - x / xO,
    jamWidth: jw / TOTAL_COMBOS,
    steps,
  };
  memoKey = key;
  memoSolved = solved;
  return solved;
}

/** The priced fold / call / jam of the spot for the Horse's class (deterministic). */
export function priceShortHanded(s: ShortHandedSpot): ShortHandedVerdict | null {
  if (!(s.hero >= 0 && s.hero < N) || !(s.pot > 0) || !(s.heroAdds > 0) || !(s.oppAdds >= 0))
    return null;
  if (!s.canJam && !(s.node === 'hu_bb' && s.canCall)) return null;
  const sol = solveSpot(s);
  if (!sol) return null;
  const h = s.hero;
  const call = Number.isFinite(sol.callEv[h]) ? sol.callEv[h] : null;
  const jam = s.canJam ? sol.jamEv[h] : null;
  let action: 'fold' | 'call' | 'jam' = 'fold';
  let best = 0;
  if (call !== null && call > best) {
    action = 'call';
    best = call;
  }
  if (jam !== null && jam > best) action = 'jam';
  return Object.freeze({
    version: HOLDEM_SHORT_HANDED_PRICE_VERSION,
    node: s.node,
    action,
    ev: Object.freeze({ fold: 0 as const, call, jam }),
    openWidth: s.node === 'hu_bb' ? s.openWidth : 1,
    oppFold: sol.oppFold,
    jamWidth: sol.jamWidth,
    iterations: sol.steps,
    ownRecord: s.foldRatio !== null && Number.isFinite(s.foldRatio) && (s.foldRatio as number) > 0,
  });
}
