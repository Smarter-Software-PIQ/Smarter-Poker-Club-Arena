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
import {
  HOLDEM_RAISE_DEFENCE_SOLVED_INDEX,
  realisedShareOutOfPosition,
  solvedKind,
  solvedNode,
} from './HorseHoldemTournamentRaiseDefenceSolved.js';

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

// ═══ SUCCESSOR (2026-12-10, PLO lead-17 nlh-hu2; option holdemTournamentShortHandedBlindsReadTheOpener, default OFF) ═══
// Two causes of the first build's failures, each fixed at its source (nlh-hu2 LOG):
//  (1) A tight opener read as wide. On the premiums-only opener card (18bb, 2,000 pairs) all 70 priced heads-up big
//      blind nodes had NO opponent read (HorseMind.opponentRead returns null unless a statistic is engaged, and rfi
//      engages only on the high side), so every one priced against the population's 56% open width while he opened
//      8%. Now his own record of opens is read directly (raw rfi / rfiOpp, HorseMind.openRecordOf): the population
//      width at this depth (each player counted once) is the prior, and his own rate replaces it once it is more than
//      two standard errors (binomial at the population share, on his opportunities) away from it.
//  (2) The three-handed small blind over-jammed. The first build turned the engine's fold into a jam wherever the
//      jam beat folding, at every depth, though past the jam-or-fold depths the best non-jam action (the open) beats
//      the jam. Now the jam is taken only where the repo's chip-EV equilibrium of the open / defend / re-raise game
//      (server/scripts/holdem-tournament-raise-defence-solve, the solved tables) says jam-or-fold is the structure:
//      the depth is the crossing where the solved small blind's jam mass falls below its open mass (derived from the
//      tables at the node's ante, at both solved open sizes, the smaller crossing), and the class's own solved jam
//      share must exceed its open share at the node's depth (the jam beats the best non-jam action) as well as the
//      live price's jam beating folding.

export const HOLDEM_SHORT_HANDED_READS_OPENER_VERSION =
  'holdem-tournament-short-handed-blinds-reads-opener-v1' as const;

/**
 * The opener's open-raise width: the population share at this depth as the prior, his own raw rate once it is more
 * than two standard errors from it (on 10 or more opportunities). Width clamped to [0.03, 1].
 */
export function openerWidthFromRecord(
  record: { rfi: number; rfiOpp: number } | null,
  popShare: number
): { width: number; own: boolean } {
  const p0 = Math.max(0.03, Math.min(1, popShare));
  if (!record || !(record.rfiOpp >= 10) || !Number.isFinite(record.rfi))
    return { width: p0, own: false };
  const n = record.rfiOpp;
  const r = Math.max(0, Math.min(1, record.rfi / n));
  const q = Math.min(0.999, Math.max(0.001, p0));
  const se = Math.sqrt((q * (1 - q)) / n);
  if (!(Math.abs(r - p0) > 2 * se)) return { width: p0, own: false };
  return { width: Math.max(0.03, Math.min(1, r)), own: true };
}

const ROOT_KIND = solvedKind(3, 1, 'bb');
/** The solved depths and open sizes of the small blind's first-in game (from the solved index itself). */
const SOLVED_DEPTHS: readonly number[] = [
  ...new Set(HOLDEM_RAISE_DEFENCE_SOLVED_INDEX.filter((x) => x.kind === ROOT_KIND).map((x) => x.S)),
].sort((a, b) => a - b);
const SOLVED_OPENS: readonly number[] = [
  ...new Set(HOLDEM_RAISE_DEFENCE_SOLVED_INDEX.filter((x) => x.kind === ROOT_KIND).map((x) => x.o)),
].sort((a, b) => a - b);

/** The solved small blind's (jam mass - open mass) at a depth, ante and open size (combo-weighted), or null. */
function rootJamMinusOpen(depthBB: number, anteBB: number, openBB: number): number | null {
  const n = solvedNode({ kind: ROOT_KIND, depthBB, openBB, anteBB }, 'o_root');
  if (!n) return null;
  const io = n.actions.indexOf('open');
  const ij = n.actions.indexOf('jam');
  let d = 0;
  for (let c = 0; c < N; c++)
    d += CC[c] * ((ij >= 0 ? n.p[ij][c] : 0) - (io >= 0 ? n.p[io][c] : 0));
  return d / TOTAL_COMBOS;
}

const regionMemo = new Map<number, number>();
/**
 * The deepest effective depth (big blinds) at which jam-or-fold is the small blind's structure first in against one
 * big blind: the crossing, along the solved depth grid at this ante, where the solved jam mass falls below the solved
 * open mass (linear between grid depths, as the tables mix), the smaller crossing of the two solved open sizes.
 * Derived from the chip-EV equilibrium; memoised by ante (0.01bb).
 */
export function sbJamOrFoldMaxDepthBB(anteBB: number): number {
  const a = Math.round((Number.isFinite(anteBB) ? Math.max(0, anteBB) : 0) * 100) / 100;
  const hit = regionMemo.get(a);
  if (hit !== undefined) return hit;
  let best = Infinity;
  for (const o of SOLVED_OPENS) {
    let cross = SOLVED_DEPTHS[0];
    let prev: number | null = null;
    let prevD = SOLVED_DEPTHS[0];
    let found = false;
    for (const d of SOLVED_DEPTHS) {
      const v = rootJamMinusOpen(d, a, o);
      if (v === null) continue;
      if (v < 0) {
        cross = prev === null ? d : prevD + ((d - prevD) * prev) / (prev - v);
        found = true;
        break;
      }
      prev = v;
      prevD = d;
    }
    if (!found) cross = prevD;
    best = Math.min(best, cross);
  }
  if (regionMemo.size > 256) regionMemo.clear();
  regionMemo.set(a, best);
  return best;
}

/**
 * Whether the small blind's jam with this class beats the best non-jam action in the chip-EV equilibrium at this
 * depth and ante: its solved jam share exceeds its solved open share at every solved open size.
 */
export function sbJamBeatsOpenSolved(hero: number, depthBB: number, anteBB: number): boolean {
  if (!(hero >= 0 && hero < N)) return false;
  for (const o of SOLVED_OPENS) {
    const n = solvedNode({ kind: ROOT_KIND, depthBB, openBB: o, anteBB }, 'o_root');
    if (!n) return false;
    const io = n.actions.indexOf('open');
    const ij = n.actions.indexOf('jam');
    const pj = ij >= 0 ? n.p[ij][hero] : 0;
    const po = io >= 0 ? n.p[io][hero] : 0;
    if (!(pj > po)) return false;
  }
  return true;
}
