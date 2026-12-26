/**
 * A FOLD TO A RE-JAM IS PRICED ON THE JAMMER'S OWN SHOWN JAMS (option
 * holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams, default OFF, read `=== true`; PLO/NLH lane worker
 * rejam38, 2026-12-25). Root cause: docs/horse-root-causes.d/a-wide-re-jammer-was-priced-like-everyone-else.md.
 *
 * The stored jam-by-role table prices every re-jam, and every jam over a 3-bet, as one population. Some players jam
 * far wider (people's shown re-jams hold 19% premium hands against 36% stored), and no public frequency tells them
 * apart: what does is the hands a player SHOWED when such a jam was called. The lifetime profile keeps those as 18
 * counts (opponentHud/ShownJamRecord: role x depth band x tier of the stored cell; unmucked showdown entries only).
 *
 * THE READ (frozen before the prices: rejam38 DEFS.md sections 1-2, BARS-OPTION.md and its amendment 1).
 *   n = all his shown jams; c_i = those in tier i; e_i = what the stored cells expect of his mix of roles and depths.
 *   GATE: n >= 8, else no read (the option does nothing).
 *   SHRINK: rho_i = (c_i + K e_i / n) / (e_i + K e_i / n), K = 32 pseudo-jams at the stored cell.
 *   His range at this decision = the stored cell of the role and depth band, each class weighted by rho of its tier.
 *   Equity = the Horse's exact heads-up equity against that range (HorseHoldemPreflopExactEquity, card removal in).
 * THE PRICE: the engine's own all-in call price at that equity. The caller turns a FOLD into the call when it says
 * call, and changes nothing else: the option only adds calls.
 * One rule for every jammer: nothing here reads who a player is. No random draw. Pure.
 */
import type { Card } from '../types.js';
import {
  HOLDEM_CLASSES,
  holdemClassComboCount,
  priceAllInCall,
  type AllInCallPrice,
} from './HorseHoldemTournamentAllInCall.js';
import { holdemExactHeadsUpEquity } from './HorseHoldemPreflopExactEquity.js';
import { HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS } from './HorseHoldemTournamentJamByRole.data.js';
import {
  SHOWN_JAM_BANDS,
  SHOWN_JAM_ROLES,
  SHOWN_JAM_TIERS,
  SHOWN_JAM_TIER_COUNT,
  shownJamBandOf,
  shownJamIndex,
  validShownJams,
  type ShownJamRole,
} from './opponentHud/ShownJamRecord.js';

export const HOLDEM_TOURNAMENT_JAMMERS_SHOWN_JAMS_OPTION =
  'holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams' as const;
/** Shown jams a player needs before his record is read (the engine's corroboration minimum; fixed before the data). */
export const JAMMERS_SHOWN_JAMS_GATE = 8;
/** Pseudo-jams at the stored cell his record is shrunk with (fitted on held-out shown jams, no price read). */
export const JAMMERS_SHOWN_JAMS_SHRINK = 32;

export interface JammersShownJamsRead {
  /** his shown jams, both roles and every depth band */
  readonly n: number;
  /** his shown jams by tier (strong, middle, weak) */
  readonly tiers: readonly number[];
  /** what the stored cells expect by tier for his mix of roles and depths */
  readonly expected: readonly number[];
  /** the weight of each tier of the stored cell in his range */
  readonly rho: readonly number[];
}

/** His record read at the gate and the shrink; null under the gate, on another shape, or when no tier table is held. */
export function jammersShownJamsRead(record: unknown): JammersShownJamsRead | null {
  if (!validShownJams(record)) return null;
  const tiers = new Array<number>(SHOWN_JAM_TIER_COUNT).fill(0);
  const expected = new Array<number>(SHOWN_JAM_TIER_COUNT).fill(0);
  let n = 0;
  for (let r = 0; r < SHOWN_JAM_ROLES.length; r++)
    for (let b = 0; b < SHOWN_JAM_BANDS; b++) {
      let inCell = 0;
      for (let t = 0; t < SHOWN_JAM_TIER_COUNT; t++) {
        const x = record[shownJamIndex(r, b, t)]!;
        tiers[t] = tiers[t]! + x;
        inCell += x;
      }
      if (inCell === 0) continue;
      const cell = SHOWN_JAM_TIERS[`${SHOWN_JAM_ROLES[r]}|${b}`];
      if (!cell) return null;
      for (let t = 0; t < SHOWN_JAM_TIER_COUNT; t++)
        expected[t] = expected[t]! + inCell * cell.mass[t]!;
      n += inCell;
    }
  if (n < JAMMERS_SHOWN_JAMS_GATE) return null;
  const K = JAMMERS_SHOWN_JAMS_SHRINK;
  const rho = expected.map((e, i) => (e > 0 ? (tiers[i]! + (K * e) / n) / (e + (K * e) / n) : 1));
  return { n, tiers, expected, rho };
}

/** The stored cell of a role and depth as a weight per combination of each class, each tier weighted by rho. */
function reweightedRange(
  role: ShownJamRole,
  band: number,
  rho: readonly number[]
): Float64Array | null {
  const tiers = SHOWN_JAM_TIERS[`${role}|${band}`];
  const cell =
    HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[`${role}|${band}`] ??
    HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[role];
  if (!tiers || !cell || cell.shares.length !== HOLDEM_CLASSES.length) return null;
  const range = new Float64Array(HOLDEM_CLASSES.length);
  let mass = 0;
  for (let c = 0; c < HOLDEM_CLASSES.length; c++) {
    const w = cell.shares[c]! * rho[Number(tiers.tiers[c])]!;
    if (!(w > 0) || !Number.isFinite(w)) continue;
    range[c] = w / holdemClassComboCount(HOLDEM_CLASSES[c]!);
    mass += w;
  }
  return mass > 0 ? range : null;
}

export interface JammersShownJamsPrice {
  readonly read: JammersShownJamsRead;
  readonly band: number;
  /** the Horse's exact equity against his range as his record reads it, and against the stored cell as it stands */
  readonly equity: number;
  readonly storedEquity: number;
  /** the engine's own all-in call price at each */
  readonly price: AllInCallPrice;
  readonly storedPrice: AllInCallPrice;
  /** true where the price on his record says call: a fold becomes the call */
  readonly calls: boolean;
}

/**
 * The price of the call against a lone all-in re-jam (`rejam`) or jam over the Horse's 3-bet (`over3`); null where
 * there is no read (no record, under the gate) or no price. The caller establishes the public shape of the node.
 */
export function jammersShownJamsPrice(args: {
  hero: readonly Card[];
  role: ShownJamRole;
  /** min(the Horse's total, the jammer's total) / big blind */
  depthBB: number;
  /** the jammer's shown re-jam record (18 counts), as the decision carries it */
  record: unknown;
  /** the chips the call costs (the Horse's stack at most) */
  call: number;
  /** the chips the Horse can win */
  winnable: number;
  bubbleFactor: number;
}): JammersShownJamsPrice | null {
  if (args.hero.length !== 2 || !Number.isFinite(args.depthBB) || !(args.depthBB > 0)) return null;
  const read = jammersShownJamsRead(args.record);
  if (read === null) return null;
  const band = shownJamBandOf(args.depthBB);
  const range = reweightedRange(args.role, band, read.rho);
  const stored = reweightedRange(args.role, band, [1, 1, 1]);
  if (range === null || stored === null) return null;
  const equity = holdemExactHeadsUpEquity(args.hero, range);
  const storedEquity = holdemExactHeadsUpEquity(args.hero, stored);
  if (equity === null || storedEquity === null) return null;
  const at = (eq: number) =>
    priceAllInCall({
      call: args.call,
      bubbleFactor: args.bubbleFactor,
      scenarios: [{ probability: 1, equity: eq, winnable: args.winnable }],
    });
  const price = at(equity);
  const storedPrice = at(storedEquity);
  if (price === null || storedPrice === null) return null;
  return { read, band, equity, storedEquity, price, storedPrice, calls: price.verdict === 'call' };
}
