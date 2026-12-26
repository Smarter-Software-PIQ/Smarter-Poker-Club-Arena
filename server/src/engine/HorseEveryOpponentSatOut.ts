/**
 * EVERY OPPONENT STILL IN THE HAND IS A SEAT THE ENGINE IS ACTING FOR (2026-12-25, PLO lead-26 worker seat37; option
 * horseBetsWhenEveryOpponentIsSatOut, default OFF; bars seat37/BARS-ROW2.md 06c09de8, written before this code).
 *
 * A seat that is sat out is still dealt in: it posts, holds cards, and the engine checks for it when checking is free
 * and folds for it to any bet. Every opponent list of the brain leaves such a seat out (it is read as folded), which
 * is right for who can call. But when it is the ONLY opponent the brain has no opponent at all, prices no fold, and
 * folds its small blind or checks a pot it would be handed for one chip. Measured Dec 23 8 AM - Dec 25 4 AM Central,
 * No Limit Hold'em tournaments: 35 hands, 25 folds, 1.30 bb a hand given up (SE 0.15; halves 1.21 and 1.39); such a
 * seat folded to the bet in 1,369 of 1,375 seat-hands (HorseSatOutSeatFoldShare.json; 6 times the person came back
 * before the action reached him). docs/horse-root-causes.d/a-horse-folded-to-a-seat-the-engine-folds-for.md.
 *
 * THE RULE (pure; reads public state only: each seat's sit-out flag, fold flag, all-in flag and chips this hand, the
 * legal actions, the wager bounds and the pot; never a card, never who a player is):
 *   every opponent still in the hand is sat out with chips behind and not all in, AND the decision handed in is a
 *   fold, a check or a call, AND a bet or raise is legal, AND f x pot > (1 - f) x chips added, where f is the measured
 *   share of such seats that fold to the bet  ->  the SMALLEST legal bet or raise. The smallest wager is what keeps
 *   a returning player cheap: it risks the least the engine allows against the 0.4% who come back.
 *   Where the only wager the engine offers is the all-in (an All-In-Or-Fold table: the whole stack for the blinds)
 *   horseBetsWhenEveryOpponentIsSatOut STANDS DOWN. That part is its own option,
 *   horseAllInOrFoldJamsWhenEveryOpponentIsSatOut, held off-only under the owner's hold on All-In-Or-Fold (lane
 *   lead's ruling, 2026-12-25).
 * Anything else: the decision handed in, untouched (the same object).
 */
import tables from './HorseSatOutSeatFoldShare.json' with { type: 'json' };

/** The fewest seat-hands a fold share may rest on (bar B2): under it the table is refused and the rule stands down. */
export const SAT_OUT_FOLD_SHARE_MIN_N = 1000;

export interface SatOutFoldShare {
  /** seat-hands: a sat-out seat that faced a bet after a Horse decision saw it sat out */
  readonly n: number;
  readonly folds: number;
  readonly share: number;
}

/** A cell of the stored table, or null when it is missing, malformed or rests on too few seat-hands. Never throws. */
export function satOutFoldShareOf(
  cell: unknown,
  minN: number = SAT_OUT_FOLD_SHARE_MIN_N
): SatOutFoldShare | null {
  if (!cell || typeof cell !== 'object') return null;
  const c = cell as Record<string, unknown>;
  const n = c.n;
  const folds = c.folds;
  const share = c.share;
  if (
    typeof n !== 'number' ||
    typeof folds !== 'number' ||
    typeof share !== 'number' ||
    !Number.isInteger(n) ||
    !Number.isInteger(folds) ||
    n < minN ||
    folds < 0 ||
    folds > n ||
    !(share >= 0 && share <= 1) ||
    Math.abs(share - folds / n) > 5e-4
  )
    return null;
  return { n, folds, share };
}

/** The measured fold share for No Limit Hold'em tournaments (the one cell the option acts in), or null. */
export const SAT_OUT_FOLD_SHARE_NLH_TOURNAMENT: SatOutFoldShare | null = satOutFoldShareOf(
  (tables as { cells?: Record<string, unknown> }).cells?.nlh_tournament
);

export interface SatOutSeatLike {
  seat?: unknown;
  user_id?: unknown;
  is_folded?: unknown;
  is_sitting_out?: unknown;
  is_all_in?: unknown;
  stack?: unknown;
}

/** The opponents still in the hand: dealt (when the dealt census is given), not folded, not the hero. Total. */
function liveOpponents(players: unknown, heroId: unknown, dealtSeatIds: unknown): SatOutSeatLike[] {
  if (!Array.isArray(players)) return [];
  const dealt =
    Array.isArray(dealtSeatIds) && dealtSeatIds.length > 0 ? new Set<unknown>(dealtSeatIds) : null;
  return (players as Array<SatOutSeatLike | null>).filter(
    (p): p is SatOutSeatLike =>
      !!p &&
      typeof p.user_id === 'string' &&
      p.user_id !== heroId &&
      typeof p.seat === 'number' &&
      p.is_folded !== true &&
      (dealt === null || dealt.has(p.seat))
  );
}

/** A seat the engine is acting for with something to lose: sat out, chips behind, not all in. */
const isSatOutWithChips = (p: SatOutSeatLike): boolean =>
  p.is_sitting_out === true &&
  p.is_all_in !== true &&
  typeof p.stack === 'number' &&
  Number.isFinite(p.stack) &&
  p.stack > 0;

/**
 * RECORD ONLY (the decision record's `so`): the seats of the opponents still in the hand that are sat out with chips
 * behind and not all in, ascending; [] when none. Public state of the hand; never read to decide. Total.
 */
export function satOutOpponentSeats(
  players: unknown,
  heroId: unknown,
  dealtSeatIds: unknown
): number[] {
  try {
    return liveOpponents(players, heroId, dealtSeatIds)
      .filter(isSatOutWithChips)
      .map((p) => p.seat as number)
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

/** True when there is at least one opponent still in the hand and every one of them is sat out with chips behind. */
export function everyOpponentIsSatOut(
  players: unknown,
  heroId: unknown,
  dealtSeatIds: unknown
): boolean {
  const live = liveOpponents(players, heroId, dealtSeatIds);
  return live.length > 0 && live.every(isSatOutWithChips);
}

export type EveryOpponentSatOutVerdict =
  | { readonly kind: 'not_the_spot' }
  | {
      readonly kind: 'kept';
      readonly why:
        | 'already_wagers'
        | 'no_legal_wager'
        | 'all_in_only'
        | 'priced_out'
        | 'unmeasured';
    }
  | {
      readonly kind: 'wager';
      readonly action: 'bet' | 'raise' | 'all_in';
      /** the absolute street wager for a bet or raise (the engine's minRaiseTo); undefined for the all-in */
      readonly amount: number | undefined;
      readonly chipsAdded: number;
      readonly foldShare: number;
    };

export interface EveryOpponentSatOutInput {
  readonly players: unknown;
  readonly heroId: unknown;
  readonly dealtSeatIds: unknown;
  /** the action handed in */
  readonly action: string;
  readonly legalActions: readonly string[] | null | undefined;
  readonly minRaiseTo: number | null | undefined;
  readonly maxRaiseTo: number | null | undefined;
  readonly toCall: number;
  readonly pot: number;
  readonly heroBet: number;
  readonly heroStack: number;
  readonly foldShare: SatOutFoldShare | null;
  /**
   * Whether the all-in may be the wager where the engine offers no other raise. False for
   * horseBetsWhenEveryOpponentIsSatOut (it acts only where a smallest bet or raise other than the all-in exists);
   * true only for horseAllInOrFoldJamsWhenEveryOpponentIsSatOut at an All-In-Or-Fold table (owner hold: off-only).
   */
  readonly allowAllIn: boolean;
}

/** The rule above, as a verdict. Pure, total, no random draw. */
export function everyOpponentSatOutVerdict(
  i: EveryOpponentSatOutInput
): EveryOpponentSatOutVerdict {
  if (!everyOpponentIsSatOut(i.players, i.heroId, i.dealtSeatIds)) return { kind: 'not_the_spot' };
  if (i.action !== 'fold' && i.action !== 'check' && i.action !== 'call')
    return { kind: 'kept', why: 'already_wagers' };
  if (i.foldShare === null) return { kind: 'kept', why: 'unmeasured' };
  const legal = Array.isArray(i.legalActions) ? i.legalActions : [];
  const heroBet = Number.isFinite(i.heroBet) ? Math.max(0, i.heroBet) : 0;
  const stack = Number.isFinite(i.heroStack) ? Math.max(0, i.heroStack) : 0;
  const pot = Number.isFinite(i.pot) ? Math.max(0, i.pot) : 0;
  const allIn = heroBet + stack;
  const min = i.minRaiseTo;
  const max = i.maxRaiseTo;
  const sized = i.toCall > 0 || !legal.includes('bet') ? 'raise' : 'bet';
  let wager: { action: 'bet' | 'raise' | 'all_in'; amount: number | undefined; to: number } | null =
    null;
  if (
    legal.includes(sized) &&
    typeof min === 'number' &&
    Number.isFinite(min) &&
    min > heroBet &&
    min <= allIn + 1e-9 &&
    (typeof max !== 'number' || !Number.isFinite(max) || max + 1e-9 >= min)
  )
    wager = { action: sized, amount: min, to: min };
  else if (legal.includes('all_in') && stack > 0)
    wager = { action: 'all_in', amount: undefined, to: allIn };
  if (wager === null) return { kind: 'kept', why: 'no_legal_wager' };
  if (wager.action === 'all_in' && !i.allowAllIn) return { kind: 'kept', why: 'all_in_only' };
  const chipsAdded = wager.to - heroBet;
  const f = i.foldShare.share;
  if (!(chipsAdded > 0) || !(f * pot > (1 - f) * chipsAdded))
    return { kind: 'kept', why: 'priced_out' };
  return {
    kind: 'wager',
    action: wager.action,
    amount: wager.amount,
    chipsAdded,
    foldShare: f,
  };
}
