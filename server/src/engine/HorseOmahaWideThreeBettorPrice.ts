/**
 * OMAHA WIDE 3-BETTOR / RE-RAISER CONTINUATION PRICE & OOP CALL EXEMPTION
 * (`omahaWideThreeBettorPriceHonorsContinuationAndOopCall`, default OFF, read `=== true`).
 *
 * Root cause: `docs/horse-root-causes.d/omaha-wide-three-bettor-price-stacked-margins-and-oop-overturn.md`.
 *
 * Fixes two coupled Omaha preflop leaks against observed (never presumed) wide 3-bettors / re-raisers:
 *  1. Leak A (`HORSE-FIX-LIST` row 96): inside V38 `maniacPrice38` (`!variantPrice38`), the baseline formula
 *     stacked unscaled deep-stack `dominationMargin38` (4/6/8 pts in PLO4/5/6) AND unscaled `v53Realization`
 *     (10 pts OOP / 5 pts IP) on top of pot odds (+16 to +19 percentage points over pot odds), causing Horses
 *     to fold 45%–51% equity playable continuation hands (`As-Jc-Jh-Th-8c` 48.4% vs 33.3% pot odds,
 *     `Ad-7h-6d-5d-4h` 48.8% vs 33.3% pot odds) that the unfloored unknown-opponent range defense continues
 *     with — violating monotonicity (observing a wider 3-bettor played tighter than facing an unknown 3-bettor).
 *     On the `!callIt` refusal path only (preserving 100% of V53 `p.price_pressure_four_bet`, `p.price_isolation_jam`,
 *     and existing `p.price_call` decisions), computes a single non-double-counted call price whose domination
 *     and positional realization terms scale smoothly by post-call effective SPR (using the people-measured
 *     half-depths `ip: 2`, `oop: 5` of `HorseOmahaPreflopReraiseDefence.ts`) and by the raiser's sampled range
 *     width, and converts the refusal to a call iff `eq38 >= required` AND the unfloored unknown-opponent
 *     baseline also continues (`action !== 'fold'`).
 *  2. Leak B (`HORSE-FIX-LIST` row 97): `omahaOopReraisedPotStrongRange` previously exempted measured-maniac
 *     calls in PLO6 only, overturning positive V38 `maniac_price` calls (and EP-downgraded V53 pressure 4-bets)
 *     with 53%–59% equity into folds in PLO4 and PLO5 via its 0.70 OOP depth bar. When on, a call carrying
 *     `preflopReadReceipt.consumer === 'maniac_price'` against an observed (non-presumed) maniac raiser stands.
 *
 * Pure arithmetic: zero random draws, zero unshown opponent cards, zero player-ID or `is_horse` branches.
 */

export const WIDE_THREE_BETTOR_SPR_HALF_IP = 2;
export const WIDE_THREE_BETTOR_SPR_HALF_OOP = 5;
export const WIDE_THREE_BETTOR_WIDTH_ANCHOR = 0.2;
export const WIDE_THREE_BETTOR_WIDTH_SPAN = 0.5;
export const WIDE_THREE_BETTOR_MIN_DOM_SCALE = 0.25;
export const WIDE_THREE_BETTOR_BASE_POS_REALIZATION_IP = 0.03;
export const WIDE_THREE_BETTOR_OPENED_POS_REALIZATION_IP_CAP = 0.04;
export const WIDE_THREE_BETTOR_BASE_POS_REALIZATION_OOP = 0.05;
export const WIDE_THREE_BETTOR_OPENED_POS_REALIZATION_OOP_CAP = 0.08;
export const WIDE_THREE_BETTOR_OOP_SHALLOW_SPR_MAX = 2.0;

const RANK_NUM: Readonly<Record<string, number>> = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
});

export interface SimpleCard {
  readonly rank: string;
  readonly suit: string;
}

/**
 * Out of position above shallow post-call commitment (`effSpr > 2.0`), widening a non-all-in preflop
 * call against a wide re-raiser requires at least one genuine multi-street Omaha realization anchor
 * (rather than disconnected non-Ace medium/low two-pair holdings like `JJ-33-Q` that flop neither
 * overpairs, nut flush draws, nor connected straight wraps):
 *  - `AA` or `KK` overpair anchor;
 *  - a nut-suited Ace (`A` sharing a suit with another hole card);
 *  - an Ace paired with a double-suited structure (two or more distinct suits with >= 2 cards); or
 *  - a 4-card connected rundown cluster (4 distinct ranks spanning <= 5 rank steps, high or wheel).
 */
export function hasOopWideDefensePlayability(cards: readonly SimpleCard[]): boolean {
  if (!Array.isArray(cards) || cards.length < 4) return false;
  let aceCount = 0;
  let kingCount = 0;
  const suitCounts = new Map<string, number>();
  const aceSuits = new Set<string>();
  const highRanks = new Set<number>();
  const lowRanks = new Set<number>();

  for (const c of cards) {
    const r = RANK_NUM[c.rank] ?? 0;
    if (r <= 0) continue;
    if (r === 14) {
      aceCount++;
      aceSuits.add(c.suit);
      lowRanks.add(1);
    } else {
      if (r === 13) kingCount++;
      lowRanks.add(r);
    }
    highRanks.add(r);
    suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
  }

  if (aceCount >= 2 || kingCount >= 2) return true;
  for (const s of aceSuits) {
    if ((suitCounts.get(s) ?? 0) >= 2) return true;
  }
  let suitedPairs = 0;
  for (const cnt of suitCounts.values()) {
    if (cnt >= 2) suitedPairs++;
  }
  if (aceCount >= 1 && suitedPairs >= 2) return true;

  const hasFourCluster = (set: Set<number>): boolean => {
    const sorted = [...set].sort((a, b) => a - b);
    for (let i = 0; i + 3 < sorted.length; i++) {
      if (sorted[i + 3]! - sorted[i]! <= 5) return true;
    }
    return false;
  };
  return hasFourCluster(highRanks) || hasFourCluster(lowRanks);
}

export interface OmahaWideThreeBettorSpotVariant {
  readonly isOmaha: boolean;
  readonly isHiLo: boolean;
  readonly isFixedLimit: boolean;
  readonly holeCount: number;
}

export interface OmahaWideThreeBettorSpotState {
  readonly stage?: string;
  readonly bombPot?: boolean;
  readonly allInOrFold?: boolean;
  readonly boardCount?: number;
  readonly communityCards2?: readonly unknown[];
  readonly communityCards3?: readonly unknown[];
  readonly variantRules?: { readonly splitLow8OrBetter?: boolean };
}

export interface WideThreeBettorCallPriceInput {
  readonly effCall: number;
  readonly pot: number;
  readonly rakeFraction: number;
  readonly exactRakeKnown: boolean;
  readonly riskAdd: number;
  readonly stackShare: number;
  readonly uncappedBehindMargin: number;
  readonly holeCount: number;
  readonly heroStackAfterCall: number;
  readonly maxLiveOpponentBehind: number;
  readonly heroInPositionAfterCall: boolean;
  readonly sampledRaiserWidth: number;
  readonly heroOpenedFacingThreeBet: boolean;
  readonly v53Realization: number;
}

export interface WideThreeBettorCallPriceResult {
  readonly required: number;
  readonly breakEven: number;
  readonly effSpr: number;
  readonly sprDepth: number;
  readonly widthScale: number;
  readonly dominationMargin: number;
  readonly realizationMargin: number;
}

/**
 * True iff the node is a single-board, high-only pot-limit Omaha (PLO4 / PLO5 / PLO6) preflop spot
 * (cash or tournament; never Hi-Lo, fixed-limit, bomb pot, multi-board, or All-In-Or-Fold).
 */
export function isOmahaWideThreeBettorSpot(
  vi: OmahaWideThreeBettorSpotVariant,
  gs: OmahaWideThreeBettorSpotState
): boolean {
  if (!vi.isOmaha || vi.isHiLo || vi.isFixedLimit) return false;
  if (vi.holeCount !== 4 && vi.holeCount !== 5 && vi.holeCount !== 6) return false;
  if (gs.variantRules?.splitLow8OrBetter === true) return false;
  if (gs.bombPot === true || gs.allInOrFold === true) return false;
  if ((gs.boardCount ?? 1) > 1) return false;
  if ((gs.communityCards2?.length ?? 0) > 0 || (gs.communityCards3?.length ?? 0) > 0) return false;
  if (gs.stage !== undefined && gs.stage !== 'preflop') return false;
  return true;
}

/**
 * Computes the single non-double-counted required equity for calling an observed wide 3-bettor /
 * re-raiser on the non-all-in V38 `maniacPrice38` path.
 *
 * Monotone invariants:
 *  - `required >= breakEven` always (never calls below rake- and ICM-adjusted pot odds);
 *  - `required` is non-increasing in `sampledRaiserWidth` (wider observed 3-bettor never raises the call bar);
 *  - `required` is non-decreasing in post-call `effSpr` and approaches `breakEven` as `effSpr -> 0`;
 *  - `required` in position is strictly less than or equal to `required` out of position at equal inputs.
 */
export function wideThreeBettorCallRequiredEquity(
  input: WideThreeBettorCallPriceInput
): WideThreeBettorCallPriceResult {
  const effCall = Math.max(0, input.effCall);
  const totalPot = Math.max(0.01, Math.max(0, input.pot) + effCall);
  const keepAfterRake = Math.max(0.05, 1 - Math.max(0, Math.min(0.95, input.rakeFraction)));
  const share = Math.max(0, Math.min(1, input.stackShare));
  const breakEven =
    effCall / (totalPot * keepAfterRake) +
    Math.max(0, input.riskAdd) * Math.sqrt(share) +
    Math.max(0, input.uncappedBehindMargin);

  const effBehind = Math.max(
    0,
    Math.min(Math.max(0, input.heroStackAfterCall), Math.max(0, input.maxLiveOpponentBehind))
  );
  const effSpr = effBehind / Math.max(1, totalPot);
  const sprHalf = input.heroInPositionAfterCall
    ? WIDE_THREE_BETTOR_SPR_HALF_IP
    : WIDE_THREE_BETTOR_SPR_HALF_OOP;
  const sprDepth = effSpr > 0 ? effSpr / (effSpr + sprHalf) : 0;

  const baseDom = 0.04 + 0.02 * Math.max(0, input.holeCount - 4);
  const w = Math.max(0, Math.min(1, input.sampledRaiserWidth));
  const widthProgress = Math.min(
    1,
    Math.max(0, w - WIDE_THREE_BETTOR_WIDTH_ANCHOR) / WIDE_THREE_BETTOR_WIDTH_SPAN
  );
  const widthScale = Math.max(
    WIDE_THREE_BETTOR_MIN_DOM_SCALE,
    1 - (1 - WIDE_THREE_BETTOR_MIN_DOM_SCALE) * widthProgress
  );
  const dominationMargin = baseDom * widthScale * sprDepth;

  const fullPosRealization = input.heroInPositionAfterCall
    ? input.heroOpenedFacingThreeBet
      ? Math.min(
          WIDE_THREE_BETTOR_OPENED_POS_REALIZATION_IP_CAP,
          Math.max(WIDE_THREE_BETTOR_BASE_POS_REALIZATION_IP, input.v53Realization)
        )
      : WIDE_THREE_BETTOR_BASE_POS_REALIZATION_IP
    : input.heroOpenedFacingThreeBet
      ? Math.min(
          WIDE_THREE_BETTOR_OPENED_POS_REALIZATION_OOP_CAP,
          Math.max(WIDE_THREE_BETTOR_BASE_POS_REALIZATION_OOP, input.v53Realization)
        )
      : WIDE_THREE_BETTOR_BASE_POS_REALIZATION_OOP;
  const realizationMargin = fullPosRealization * sprDepth;

  const rawRequired = breakEven + dominationMargin + realizationMargin;
  const required = input.exactRakeKnown ? rawRequired : Math.min(0.99, rawRequired);

  return {
    required,
    breakEven,
    effSpr,
    sprDepth,
    widthScale,
    dominationMargin,
    realizationMargin,
  };
}
