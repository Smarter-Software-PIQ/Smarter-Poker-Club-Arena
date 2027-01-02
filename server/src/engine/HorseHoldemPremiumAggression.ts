/**
 * HOLD'EM: PREMIUMS ARE NEVER PLAYED PASSIVELY, AND DOMINATED HANDS FOLD TO A
 * 3-BET (Dan 2026-10-25, BINDING).
 *
 * The recorded hand (2026-10-26 02:02 UTC, mystery-bounty MTT, 150/300 + BB
 * ante, about 77bb deep): a human opened KQo under the gun to 600, a horse
 * 3-bet AA to 2,746, a second horse COLD-CALLED the 3-bet with KQo, the human
 * folded, and on 9h 5s 3s 9s 6c the two horses checked every street. AA won a
 * pot it never bet into.
 *
 * Dan, verbatim:
 *   "HORSES CAN NOT EVER BE PLAYING PASSIVELY WITH PREMIUM HANDS."
 *   "THE ONE HORSE SHOULD BE FOLDING TO A HUGE THREE BET WITH KQO."
 *   "THE ACES SHOULD BE FIRING ON A SMALL FLOP AND TAKING COMMAND OF THE HAND!
 *    NEVER CHECKING IT DOWN!!"
 *   "MAKE THESE FIXES NOW FOR THE HORSE BRAIN AND UPDATE ALL 1000 HORSES"
 *
 * Measured before the fix (the 90 minutes up to 2026-10-26 02:15 UTC, NLH):
 * horses holding QQ/KK/AA saw 472 flops and fully checked down 30 of those
 * pots, and horses flat-called preflop 3-bets with KK, QQ and AK instead of
 * re-raising.
 *
 * These are rules, not equity caps: a cap is a number the next tweak moves.
 * Applied to the final decision after every other layer (HorseLogic.decide)
 * and again at commit (ServerTableEngineTurns), so no strategy owner, policy
 * pack or withdrawn selection can put the passive line back.
 *
 * Scope: no-limit hold'em, one board, cash and tournaments, every horse.
 * Omaha, short deck, pineapple and fixed limit have their own brains.
 *
 *  1. DOMINATED HANDS FOLD TO A 3-BET. Facing a real 3-bet or more preflop
 *     (the last raise at least 2.5x the level it raised), an offsuit
 *     unpaired hand other than AKo folds instead of calling or raising.
 *     A horse that has not yet put money in voluntarily (a cold caller) also
 *     folds AQo. Short stacks (20bb effective or less) are push/fold and are
 *     left to the brain, as are token prices under 15% required equity, and
 *     a 3-bet from a seat the brain reads as a maniac (Dan's maniac law:
 *     against a player who re-raises every hand, KQo is a call-off).
 *
 *  2. PREMIUMS RAISE PREFLOP, NEVER FLAT. AA and KK never limp, never check
 *     the big-blind option and never flat a raise: they raise. QQ, AKs and
 *     AKo raise over limps, a single raise and a 3-bet; over a 4-bet or more
 *     they are left to the brain. A raise is a standard size (unopened: the
 *     table's own V74 open draw, the same one every hand gets, so the size
 *     never marks a premium; 3x plus one per caller over one raise, 2.3x over
 *     a 3-bet); only a size that
 *     reaches the horse's whole stack becomes an all-in. The tournament shove
 *     discipline still runs after this rule.
 *
 *  3. PREMIUMS KEEP BETTING POSTFLOP. When a horse with an overpair (QQ+
 *     above every board card), a set of QQ+ or AK with top pair or better is checked to,
 *     or is first to act, it bets instead of checking: half pot on the flop
 *     (two-thirds on a wet flop), two-thirds on the turn and river, all in
 *     once the bet would be 60% of its stack. Facing a bet, the brain still
 *     chooses between calling and raising. The only checks left are boards
 *     that have plainly passed the hand: four to a flush the horse does not
 *     hold, or four to a straight on the board.
 *
 *  4. NO 4-BET IS EVER MADE TO FOLD (Dan 2026-10-31, BINDING). Dan, verbatim:
 *     "HORSES KEEP MAKING THESE WEIRD 4 BETS ANYTIME I 3 BET, THEN FOLD 100%
 *     OF THE TIME TO A FIVE BET. YOU NEED TO FIX THIS AND STOP 4 BETTING POTS
 *     IF THEY ARE FOLDING. ITS SPEWING CHIPS."
 *     The recorded hand (2026-11-01 02:03 UTC, Saturday Mystery, about 107bb
 *     deep): a horse opened QQ, Dan 3-bet, the horse 4-bet QQ, Dan moved all
 *     in, and the horse folded QQ. The 4-bet came from rule 2 (QQ must
 *     re-raise a 3-bet); the fold came from the brain's deep-tournament 5-bet
 *     bar, which keeps only AA and KK. Two halves, both applied here, after
 *     every owner and again at commit:
 *       a. A sized re-raise over a 3-bet or more (a 4-bet, a non-all-in
 *          5-bet) is made only with a hand that can call the 5-bet jam it
 *          invites: QQ+ or AK, and only where the price allows (below).
 *          Any other hand the brain wanted to re-raise with calls instead;
 *          QQ/AK too deep to call a jam flat the 3-bet rather than 4-bet and
 *          fold. An all-in re-raise is left alone: nothing is left to fold
 *          to. Push/fold depth (20bb effective or less) is left to the brain.
 *       b. A horse whose own 4-bet has been re-raised calls (AA/KK put the
 *          rest in through rule 2) whenever the price allows - which, by a,
 *          is every 4-bet it made unless the re-raise came from a deeper
 *          stack than the one it 4-bet into.
 *
 *     THE PRICE (2026-11-01 refinement; Dan asked that #9065's "always call"
 *     be reconciled with depth, sizing, pot odds and tournament context).
 *     Facing a jam for the effective stack S after a 4-bet to F, with D dead
 *     chips (blinds, antes, callers), a call needs (S - F) / (D + 2S) of the
 *     pot. The hand's equity is read against a solver-style 5-bet jam range
 *     (AA, KK, some QQ, AK, A5s/A4s): AA 0.85, KK 0.65, AKs 0.45, QQ 0.44,
 *     AKo 0.43, JJ 0.42, TT 0.40, anything else 0.35. Tournaments add 0.03
 *     for the chips a bust costs more than it wins; a raiser read as a maniac
 *     adds 0.10 to the hand's equity (a wider jam range). Over a 9bb 3-bet
 *     (4-bet to 2.3x) that lets QQ 4-bet and call off to about 178bb in cash
 *     and 120bb in a tournament, AKo to about 152bb / 108bb and AKs to about
 *     214bb / 136bb (the recorded 107bb QQ hand needs 0.41 and calls); deeper
 *     they
 *     flat. AA and KK always qualify. The range is opponent-blind: the same
 *     for every player, adjusted only by the public-play maniac read.
 */
import type { Card, CardRank, SeatPlayer } from '../types.js';
import { nlhNutStatus, scoreHoldem } from './HorseEval.js';
import { holdemDecisionTimestampOf } from './HorseHoldemSharedAggressorWidth.js';
import { horseOptionActsInMode } from './HorseOptionModeEvidence.js';
import { peopleAverageOf } from './HorseOpponentPeopleAverages.js';
import { actsAfterOnLaterStreets, seatRing } from './HorseSeatRoles.js';
import { isW4cOptionActive } from './HorseSmallProbeValueRaise.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';

const RANK_VALUE: Readonly<Record<CardRank, number>> = {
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
};

export const HOLDEM_PREMIUM_VARIANTS: ReadonlySet<string> = new Set(['nlh']);
/** A 3-bet is "huge" (Dan) once it at least 2.5x's the level it raised. */
export const BIG_RERAISE_MULTIPLE = 2.5;
/** Under shared discipline, OOP easily dominated offsuit broadways fold to >= 2.0x 3-bets. */
export const OOP_DOMINATED_THREE_BET_MIN_MULTIPLE = 2.0;
/** Multiway (>= 3 active non-folded players) 3-bet pot stack floor (>= 90 bb) suppressing non-AA/KK call -> 4-bet overrides. */
export const PREMIUM_MULTIWAY_THREE_BET_FLAT_MIN_EFF_BB = 90;
/** At or under this effective depth, preflop is push/fold: left to the brain. */
export const PUSH_FOLD_EFFECTIVE_BB = 20;
/** Rule 2's standard 4-bet: 2.3x the 3-bet plus one per caller. */
export const FOUR_BET_MULTIPLE = 2.3;
const TOKEN_CALL_REQUIRED_EQUITY = 0.15;
const POSTFLOP_JAM_STACK_SHARE = 0.6;
/** Verified wide 3-bettor floor (`>= 11%`) preserving priced IP calls with strong broadways. */
export const PREMIUM_WIDE_THREE_BET_MIN_RATE = 0.11;
/** Verified tight 3-bettor/4-bettor ceiling (`<= 4.5%`) preventing unpriced `AKo`/`QQ` 4-bet/5-bet overrides. */
export const PREMIUM_TIGHT_THREE_BET_MAX_RATE = 0.045;
/** Maximum pot odds (`<= 0.33`) for IP strong-broadway `call` retention vs verified wide 3-bettors. */
export const PREMIUM_WIDE_THREE_BET_IP_MAX_POT_ODDS = 0.33;
/** Minimum effective stack (`>= 30 bb`) for IP strong-broadway `call` retention vs verified wide 3-bettors. */
export const PREMIUM_WIDE_THREE_BET_IP_MIN_EFF_BB = 30;
/** Deep effective-stack threshold (`>= 140 bb`) preserving reference `call` over forced `AKo`/`QQ` 4-bet override. */
export const PREMIUM_DEEP_FLAT_THREE_BET_MIN_EFF_BB = 140;
/** Deep effective-stack threshold (`>= 150 bb`) preventing bare 1-pair OOP donk-leads in 3-bet+ pots and 5-bet stack-offs. */
export const PREMIUM_DEEP_POSTFLOP_ONE_PAIR_OOP_MIN_EFF_BB = 150;
/** Fallback Hold'em 3-bet prior when `peopleAverageOf` returns null. */
export const PREMIUM_DEFAULT_THREE_BET_PRIOR = 0.07;
/** Fallback Hold'em cash PFR prior when `peopleAverageOf` returns null. */
export const PREMIUM_DEFAULT_CASH_PFR_PRIOR = 0.16;
/** Fallback Hold'em cash VPIP prior when `peopleAverageOf` returns null. */
export const PREMIUM_DEFAULT_CASH_VPIP_PRIOR = 0.35;
/** Deep NLH cash 5-bet call-off discipline floor (`>= 135 bb`) blocking `< QQ / AKs` re-promotion on `>= 90bb` / `>= 50%` 5-bets. */
export const PREMIUM_CASH_DEEP_5BET_MIN_EFF_BB = 135;
/** Very-deep NLH cash nit 5-bet floor (`>= 165 bb`) blocking `QQ` / `AKs` re-promotion vs `<= 5.5%` 3-bet or `<= 13%` PFR nits. */
export const PREMIUM_CASH_NIT_DEEP_5BET_MIN_EFF_BB = 165;
/** Minimum 5-bet wager in big blinds (`>= 90 bb`) triggering cash deep 5-bet re-promotion suppression. */
export const PREMIUM_CASH_DEEP_5BET_MIN_WAGER_BB = 90;
/** Minimum call share of Hero total stack (`>= 50%`) triggering cash deep 5-bet re-promotion suppression. */
export const PREMIUM_CASH_DEEP_5BET_MIN_HERO_STACK_SHARE = 0.5;
/** Verified cash 5-bet maniac `threeBet` floor (`>= 16%`) when paired with `>= 35%` PFR. */
export const PREMIUM_CASH_DEEP_5BET_MANIAC_MIN_3BET = 0.16;
/** Verified cash 5-bet maniac `preflopRaise` floor (`>= 35%`) when paired with `>= 16%` 3-bet. */
export const PREMIUM_CASH_DEEP_5BET_MANIAC_MIN_PFR = 0.35;
/** Verified cash deep 5-bet nit `threeBet` ceiling (`<= 5.5%`). */
export const PREMIUM_CASH_DEEP_5BET_NIT_MAX_3BET = 0.055;
/** Verified cash deep 5-bet nit `preflopRaise` ceiling (`<= 13%`). */
export const PREMIUM_CASH_DEEP_5BET_NIT_MAX_PFR = 0.13;
/** Verified cash limp-trapper `preflopRaise` ceiling (`<= 10%`) when `limpers >= 1` and `vpip >= 28%`. */
export const PREMIUM_CASH_LIMP_TRAPPER_MAX_PFR = 0.1;
/** Verified cash limp-trapper `vpip` floor (`>= 28%`) when `limpers >= 1` and `preflopRaise <= 10%`. */
export const PREMIUM_CASH_LIMP_TRAPPER_MIN_VPIP = 0.28;
/** Minimum cash effective stack (`>= 100 bb`) withholding `AKo` / `QQ` 4-bet overrides into limp-reraise traps. */
export const PREMIUM_CASH_LIMP_RERAISE_NO_OVERRIDE_MIN_EFF_BB = 100;
/** Maximum NLH cash effective stack ceiling (`105 bb`) for forced `AKo` 5-bet shove call-offs and unbacked 4-bet overrides (#63661988). */
export const PREMIUM_CASH_AKO_FIVE_BET_CALL_CAP_BB = 105;
/** Maximum river OOP SPR (`<= 1.2`) above which postflop `check -> bet` premium overrides yield to the reference check. */
export const PREMIUM_POSTFLOP_RIVER_OOP_MAX_SPR = 1.2;

/** The option that owns the two behaviours #12873 added under the one-size option (default OFF, ungraded). */
export const HOLDEM_JAM_OVER_THREE_BET_OPTION = 'holdemJamOverThreeBetIsPricedOneSize' as const;

/** The option that reads a raise putting every live opponent all in as the all-in it is (default OFF, ungraded). */
export const HOLDEM_COVERING_SHOVE_OPTION = 'holdemTournamentCoveringShoveIsAnAllIn' as const;

/**
 * True when holdemPremiumFourBetIsOneSize is on AND this decision's mode is one its evidence is met for
 * (HorseOptionModeEvidence.ts, held equal to the option's authority doc by a law). In a mode that is not MET the
 * option decides exactly as if it were off.
 */
export function premiumFourBetOneSizeActs(i: {
  fourBetIsOneSize?: boolean;
  tournament?: boolean;
}): boolean {
  return (
    i.fourBetIsOneSize === true &&
    horseOptionActsInMode('holdemPremiumFourBetIsOneSize', i.tournament === true)
  );
}

export type HoldemPremiumRule =
  | 'dominated_3bet_fold'
  | 'premium_preflop_raise'
  | 'premium_postflop_bet'
  | 'no_four_bet_bluff'
  | 'premium_flat_deep_three_bet'
  | 'four_bettor_continues'
  | 'premium_four_bet_one_size'
  | 'covering_shove_stands'
  | 'cold_covering_shove_folds';

export interface HoldemPremiumDecision {
  action: string;
  amount?: number;
  thinkTime?: number;
}

export interface HoldemPremiumActionRecord {
  seat: number;
  userId?: string;
  action: string;
  amount: number;
  stage: string;
  isFullRaise?: boolean;
  timestamp?: number;
}

export interface HoldemPremiumInput {
  gameVariant: string | undefined;
  bettingStructure?: string;
  multiBoard: boolean;
  bombPot?: boolean;
  stage: string;
  board: Card[];
  hero: Pick<SeatPlayer, 'seat' | 'user_id' | 'cards' | 'stack' | 'bet'> & {
    totalInvested?: number;
  };
  players: Array<
    Pick<SeatPlayer, 'seat' | 'user_id' | 'is_folded' | 'is_all_in' | 'stack' | 'bet'> & {
      totalInvested?: number;
    }
  >;
  dealerSeat?: number;
  sharedDisciplineActive?: boolean;
  decisionTimeMs?: number;
  mindEnabled?: boolean;
  pot: number;
  currentBet: number;
  bigBlind: number;
  toCall?: number;
  /**
   * The controller's menu. Absent (an offline caller: the league, the audit
   * harness, a replay without a schema-1 snapshot), the menu is derived from
   * the state by `legalMenu` below, so the owner rules hold for every caller.
   */
  legalActions?: readonly string[];
  minRaiseTo?: number | null;
  maxRaiseTo?: number | null;
  /** The size of the last full raise this street (the state's lastRaise, else
   *  its minRaise); derives the minimum raise only when no menu was given. */
  lastRaise?: number;
  actionHistory?: readonly HoldemPremiumActionRecord[];
  /**
   * True when the brain reads the seat that made the last preflop raise as a
   * maniac (HorseOpponentExploit). Against a player who 3-bets or shoves every
   * hand, KQo is ahead of his range: Dan's maniac law ("call off lighter")
   * keeps that spot, so the dominated-hand fold stands aside.
   */
  raiserIsManiac?: (seat: number) => boolean;
  /**
   * The table's settlement unit: 1 for tournament chips and whole Diamonds,
   * 0.01 for cash. A wager is rounded to it, or the table refuses it.
   */
  chipUnit?: number;
  /** False skips rule 1 (the commit-time recheck has no opponent reads). */
  dominatedFold?: boolean;
  /**
   * holdemPremiumFourBetIsOneSize (FIND15, default OFF): a sized premium 4-bet over a 3-bet is priced by rule 4a
   * AND made at the one rule-2 size (FOUR_BET_MULTIPLE x the 3-bet + one per caller), whichever layer proposed it.
   */
  fourBetIsOneSize?: boolean;
  /**
   * holdemJamOverThreeBetIsPricedOneSize (default OFF, ungraded; split out of holdemPremiumFourBetIsOneSize on
   * 2026-12-08, where #12873 had added it after that option's grade). Two things, neither of them in the one-size
   * option's graded scope: (1) the "raise over a 3-bet or more" block is entered when ANY live opponent is deeper
   * than push/fold, not only the last raiser, so a sized re-raise over a short 3-bet with a deeper player live is
   * flatted by every non-premium hand (a blanket flat: no price is read); (2) a premium all-in over exactly a 3-bet
   * is made the one rule-2 size, or a flat when that size does not commit. Calls it makes carry their amount.
   */
  jamOverThreeBetIsPricedOneSize?: boolean;
  /**
   * holdemTournamentCoveringShoveIsAnAllIn (default OFF, ungraded): the most chips any live opponent can reach this
   * street, as the tournament shove discipline reads it, given only in a tournament within that rule's line for a
   * shove over a 3-bet. A raise to at least this much is an all-in for every one of them, not a 4-bet that could
   * fold: it stands where the Horse had already entered the pot by choice; where he had not, he folds.
   */
  coveringShoveTo?: number | null;
  /** Tournament chips: rule 4's call price carries the bust premium. */
  tournament?: boolean;
  /**
   * The table's own unopened open size (V74, HorseNlhOpenSize), drawn without
   * reading the cards. Rule 2 uses it when it turns a premium's limp or check
   * into an open, so a premium open is sized exactly like every other open
   * (a fixed 3bb would mark the hand). Null or absent keeps 3bb + 1 per limper.
   */
  openRaiseTo?: () => number | null;
  /** Same card-blind cash sizing as the ordinary 3-bet and squeeze paths. */
  threeBetRaiseTo?: (callers: number) => number | null;
  /**
   * Owner-authorized early-position limp-reraise trap (2026-11-10): when true,
   * an intentional unopened first-in 1bb trap limp with QQ/KK/AA
   * (`v87_ep_limp_trap`) stands unchanged, while facing any raise behind
   * (`read.raises >= 1`) still triggers a mandatory limp-3-bet.
   */
  epLimpTrap?: boolean;
  /**
   * True when an explicit priced slowplay / tournament-aggression option
   * (`horseSlowplayIsPriced` or `holdemTournamentAggressionIsPriced`) priced
   * this postflop `check`. Rule 3 (`postflopVerdict`) respects an explicitly
   * priced check instead of flipping it back into a bet. Default false.
   */
  slowplayPricedCheck?: boolean;
  /**
   * True when the reference postflop decision deliberately chose `o.strong_danger_check`
   * (or its dangered check twin) on a dangered runout. Rule 3 yields and keeps `check`.
   */
  strongDangerCheck?: boolean;
}

export interface HoldemPremiumVerdict<D extends HoldemPremiumDecision = HoldemPremiumDecision> {
  rule: HoldemPremiumRule;
  decision: D;
  /**
   * Set when this verdict exists only because holdemJamOverThreeBetIsPricedOneSize is on (the deep-field entry
   * into rule 4a, or the premium all-in made the one size). The caller writes that option's own receipt instead
   * of the rule's, so nothing it does is counted under another option or under the legacy rule.
   */
  byOption?: typeof HOLDEM_JAM_OVER_THREE_BET_OPTION | typeof HOLDEM_COVERING_SHOVE_OPTION;
}

const rv = (c: Card | undefined): number => (c ? (RANK_VALUE[c.rank] ?? 0) : 0);
const finite = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0);

export interface HoleShape {
  hi: number;
  lo: number;
  pair: boolean;
  suited: boolean;
}

function holeShape(cards: Card[] | undefined): HoleShape | null {
  if (!Array.isArray(cards) || cards.length !== 2) return null;
  const a = rv(cards[0]);
  const b = rv(cards[1]);
  if (!a || !b) return null;
  return {
    hi: Math.max(a, b),
    lo: Math.min(a, b),
    pair: a === b,
    suited: cards[0].suit === cards[1].suit,
  };
}

/** AA, KK. */
export function isTopPremium(h: HoleShape): boolean {
  return h.pair && h.hi >= 13;
}

/** QQ+, AKs, AKo. */
export function isPremium(h: HoleShape): boolean {
  return (h.pair && h.hi >= 12) || (h.hi === 14 && h.lo === 13);
}

/** QQ+ (`QQ`, `KK`, `AA`) or `AKs`. */
function isQqPlusOrAksShape(h: HoleShape): boolean {
  return (h.pair && h.hi >= 12) || (h.suited && h.hi === 14 && h.lo === 13);
}

/** QQ or AKo (non-top-premium holdings vulnerable to deep 140bb+ 4-bet/5-bet wars and <= 4.5% tight 3-bettors). */
function isQqOrAko(h: HoleShape): boolean {
  return (h.pair && h.hi === 12) || (!h.suited && h.hi === 14 && h.lo === 13);
}

/** Offsuit Ace-King (`AKo`). */
function isAkoShape(h: HoleShape): boolean {
  return !h.pair && !h.suited && h.hi === 14 && h.lo === 13;
}

/** Strong broadway hands (AQo, AJo, KQo, AQs+, AJs, KQs) protected on priced IP calls vs verified >= 11% wide 3-bettors. */
function isStrongBroadwayProtectedIpVsWide3Bet(h: HoleShape): boolean {
  return (h.hi === 14 && h.lo >= 11) || (h.hi === 13 && h.lo >= 12);
}

/**
 * Easily dominated offsuit hands (`KJo`, `QJo`, `JTo`, `KTo`, `QTo`, `ATo`, and weaker offsuit
 * unpaired holdings below `AJo`/`KQo`) that fold OOP against `2.0x-2.49x` 3-bets under shared
 * discipline. Excludes `AKo`, `AQo`, `AJo`, and `KQo`.
 */
export function isEasilyDominatedOffsuitOopVsTwoXThreeBet(h: HoleShape): boolean {
  if (h.pair || h.suited) return false;
  if (h.hi === 14 && h.lo >= 11) return false; // AKo, AQo, AJo
  if (h.hi === 13 && h.lo === 12) return false; // KQo
  return true;
}

/**
 * True when Hero holds at most one pair of their own (`made.cat <= 2`, or `made.cat === 3`
 * on a paired board where the second pair comes strictly from the board pair: Hero holds a
 * pocket overpair/underpair not matching any board rank, or hits at most one board rank
 * without making trips/full house). Genuine two-pair using both distinct hole ranks
 * (`AK` on `Ah Ks 6c` or `Ah Ks 6c 6d`) returns `false`.
 */
export function isBareOnePairOrBoardPairedOnePair(cards: Card[], board: Card[]): boolean {
  if (!Array.isArray(cards) || cards.length < 2 || board.length < 3) return false;
  const made = nlhNutStatus(cards, board, false);
  if (made.cat <= 2) return true;
  if (made.cat !== 3) return false;
  const boardRankCounts = new Map<number, number>();
  let pairedBoard = false;
  for (const c of board) {
    const r = rv(c);
    if (r > 0) {
      const next = (boardRankCounts.get(r) ?? 0) + 1;
      boardRankCounts.set(r, next);
      if (next >= 2) pairedBoard = true;
    }
  }
  if (!pairedBoard) return false;
  const c0 = rv(cards[0]);
  const c1 = rv(cards[1]);
  if (c0 === c1) {
    return (boardRankCounts.get(c0) ?? 0) === 0;
  }
  const hits0 = (boardRankCounts.get(c0) ?? 0) === 1;
  const hits1 = (boardRankCounts.get(c1) ?? 0) === 1;
  return !(hits0 && hits1);
}

function isSharedPremiumDisciplineActive(i: HoldemPremiumInput): boolean {
  if (i.sharedDisciplineActive === true) return true;
  if (i.sharedDisciplineActive === false) return false;
  return isW4cOptionActive();
}

function isHeroInPositionAgainstSeat(i: HoldemPremiumInput, opponentSeat: number | null): boolean {
  if (opponentSeat === null || opponentSeat === i.hero.seat) return false;
  if (typeof i.dealerSeat === 'number' && Number.isFinite(i.dealerSeat) && i.players.length >= 2) {
    return actsAfterOnLaterStreets(
      { dealerSeat: i.dealerSeat, players: i.players },
      i.hero.seat,
      opponentSeat
    );
  }
  // Fallback when dealerSeat was omitted by an offline caller: inspect posted blinds and preflop order.
  let oppPostedBlind = false;
  let heroPostedBlind = false;
  let heroFirstIdx = -1;
  let oppFirstIdx = -1;
  const hist = i.actionHistory ?? [];
  for (let k = 0; k < hist.length; k++) {
    const a = hist[k]!;
    if (a.stage !== 'preflop') continue;
    const act = String(a.action);
    if (act === 'sb' || act === 'bb') {
      if (a.seat === opponentSeat) oppPostedBlind = true;
      if (a.seat === i.hero.seat) heroPostedBlind = true;
      continue;
    }
    if (a.seat === i.hero.seat && heroFirstIdx < 0) heroFirstIdx = k;
    if (a.seat === opponentSeat && oppFirstIdx < 0) oppFirstIdx = k;
  }
  if (oppPostedBlind && !heroPostedBlind) return true;
  if (heroPostedBlind && !oppPostedBlind) return false;
  if (heroFirstIdx >= 0 && oppFirstIdx >= 0) return heroFirstIdx > oppFirstIdx;
  return false;
}

function isHeroOutOfPositionAgainstSeat(
  i: HoldemPremiumInput,
  opponentSeat: number | null
): boolean {
  if (opponentSeat === null || opponentSeat === i.hero.seat) return false;
  if (typeof i.dealerSeat === 'number' && Number.isFinite(i.dealerSeat) && i.players.length >= 2) {
    return actsAfterOnLaterStreets(
      { dealerSeat: i.dealerSeat, players: i.players },
      opponentSeat,
      i.hero.seat
    );
  }
  let oppPostedBlind = false;
  let heroPostedBlind = false;
  let heroFirstIdx = -1;
  let oppFirstIdx = -1;
  const hist = i.actionHistory ?? [];
  for (let k = 0; k < hist.length; k++) {
    const a = hist[k]!;
    if (a.stage !== 'preflop') continue;
    const act = String(a.action);
    if (act === 'sb' || act === 'bb') {
      if (a.seat === opponentSeat) oppPostedBlind = true;
      if (a.seat === i.hero.seat) heroPostedBlind = true;
      continue;
    }
    if (a.seat === i.hero.seat && heroFirstIdx < 0) heroFirstIdx = k;
    if (a.seat === opponentSeat && oppFirstIdx < 0) oppFirstIdx = k;
  }
  if (heroPostedBlind && !oppPostedBlind) return true;
  if (oppPostedBlind && !heroPostedBlind) return false;
  if (heroFirstIdx >= 0 && oppFirstIdx >= 0) return heroFirstIdx < oppFirstIdx;
  return false;
}

function isLatePositionThreeBettor(i: HoldemPremiumInput, raiserSeat: number | null): boolean {
  if (raiserSeat === null || raiserSeat === i.hero.seat) return false;
  const seatAnchor = i.dealerSeat;
  if (typeof seatAnchor !== 'number' || !Number.isFinite(seatAnchor) || i.players.length < 2) {
    return false;
  }
  const seats = [...new Set(i.players.map((p) => p.seat))].sort((a, b) => a - b);
  if (seats.length < 2) return false;
  const ring = seatRing(seatAnchor, seats);
  const idx = ring.indexOf(raiserSeat);
  if (idx < 0) return false;
  if (idx === 0) return true; // SB (or 2-handed BTN/SB)
  if (ring.length === 3) return idx === 2; // 3-handed BTN
  if (ring.length >= 4) return idx >= ring.length - 2; // CO or BTN
  return false;
}

function isHeroOutOfPositionPostflop(
  i: HoldemPremiumInput,
  liveOpponents: ReadonlyArray<{ seat: number }>
): boolean {
  if (liveOpponents.length === 0) return false;
  if (typeof i.dealerSeat === 'number' && Number.isFinite(i.dealerSeat) && i.players.length >= 2) {
    const roleState = { dealerSeat: i.dealerSeat, players: i.players };
    return liveOpponents.some((opp) => actsAfterOnLaterStreets(roleState, opp.seat, i.hero.seat));
  }
  // Fallback when dealerSeat is absent: Hero is OOP when at least one live opponent has not yet acted on this street.
  const actedThisStreet = new Set<number>();
  for (const a of i.actionHistory ?? []) {
    if (String(a.stage) === String(i.stage)) actedThisStreet.add(a.seat);
  }
  return liveOpponents.some((opp) => !actedThisStreet.has(opp.seat));
}

function readSharedRaiserThreeBet(i: HoldemPremiumInput, raiserSeat: number | null) {
  if (!isSharedPremiumDisciplineActive(i) || i.mindEnabled === false || raiserSeat === null) {
    return null;
  }
  const raiser = i.players.find((p) => p.seat === raiserSeat);
  if (!raiser || typeof raiser.user_id !== 'string' || raiser.user_id.length === 0) return null;
  const format = i.tournament === true ? 'tournament' : 'cash';
  const sizeBucket = i.players.length <= 2 ? 'hu' : i.players.length <= 4 ? 'short' : 'full';
  const prior =
    peopleAverageOf('nlh', format, sizeBucket, 'threeBet') ?? PREMIUM_DEFAULT_THREE_BET_PRIOR;
  const atMs = holdemDecisionTimestampOf(i.actionHistory, i.decisionTimeMs);
  return decisionOpponentKnowledge(raiser.user_id, `holdem.${format}.threeBet`, { prior, atMs });
}

function readSharedCashRaiserPfrAndVpip(i: HoldemPremiumInput, raiserSeat: number | null) {
  if (
    i.tournament === true ||
    !isSharedPremiumDisciplineActive(i) ||
    i.mindEnabled === false ||
    raiserSeat === null
  ) {
    return { pfrRead: null, vpipRead: null };
  }
  const raiser = i.players.find((p) => p.seat === raiserSeat);
  if (!raiser || typeof raiser.user_id !== 'string' || raiser.user_id.length === 0) {
    return { pfrRead: null, vpipRead: null };
  }
  const sizeBucket = i.players.length <= 2 ? 'hu' : i.players.length <= 4 ? 'short' : 'full';
  const pfrPrior =
    peopleAverageOf('nlh', 'cash', sizeBucket, 'pfr') ?? PREMIUM_DEFAULT_CASH_PFR_PRIOR;
  const vpipPrior =
    peopleAverageOf('nlh', 'cash', sizeBucket, 'vpip') ?? PREMIUM_DEFAULT_CASH_VPIP_PRIOR;
  const atMs = holdemDecisionTimestampOf(i.actionHistory, i.decisionTimeMs);
  return {
    pfrRead: decisionOpponentKnowledge(raiser.user_id, 'holdem.cash.preflopRaise', {
      prior: pfrPrior,
      atMs,
    }),
    vpipRead: decisionOpponentKnowledge(raiser.user_id, 'holdem.cash.vpip', {
      prior: vpipPrior,
      atMs,
    }),
  };
}

function shouldSuppressPostflopPremiumDonk(
  i: HoldemPremiumInput,
  cards: Card[],
  liveOpponents: ReadonlyArray<{
    seat: number;
    stack: number;
    bet: number;
    totalInvested?: number;
  }>
): boolean {
  const activeOppSeats = new Set(
    i.players.filter((p) => p.seat !== i.hero.seat && !p.is_folded).map((p) => p.seat)
  );
  if (activeOppSeats.size === 0) return false;

  const bb = finite(i.bigBlind);
  let pfLevel = bb;
  let pfRaises = 0;
  for (const a of i.actionHistory ?? []) {
    if (String(a.stage) !== 'preflop') continue;
    const act = String(a.action);
    const amt = finite(a.amount);
    if (
      act === 'raise' ||
      act === 'bet' ||
      (act === 'all_in' && (amt > pfLevel + 0.005 || a.isFullRaise === true))
    ) {
      pfRaises++;
      if (amt > pfLevel) pfLevel = amt;
      // (a) An active opponent made a 4-bet+ preflop (raises >= 3): never force check -> bet donk-lead into them.
      if (pfRaises >= 3 && activeOppSeats.has(a.seat)) {
        return true;
      }
    }
  }

  // (b) An active opponent raised on ANY postflop street (`flop` or `turn`): never force `check -> bet/all_in` into a postflop raiser (#b1f8b889, #98cacedd).
  const stage = String(i.stage);
  const postflopStreetsToInspect =
    stage === 'river' ? ['flop', 'turn', 'river'] : stage === 'turn' ? ['flop', 'turn'] : ['flop'];
  for (const st of postflopStreetsToInspect) {
    let streetLevel = 0;
    let streetWagers = 0;
    for (const a of i.actionHistory ?? []) {
      if (String(a.stage) !== st) continue;
      const act = String(a.action);
      const amt = finite(a.amount);
      const isWager =
        act === 'bet' ||
        act === 'raise' ||
        (act === 'all_in' && (amt > streetLevel + 0.005 || a.isFullRaise !== false));
      if (!isWager) continue;
      streetWagers++;
      const isPostflopRaise =
        act === 'raise' ||
        (streetWagers >= 2 &&
          act === 'all_in' &&
          (amt > streetLevel + 0.005 || a.isFullRaise === true));
      if (isPostflopRaise && a.seat !== i.hero.seat && activeOppSeats.has(a.seat)) {
        return true;
      }
      if (amt > streetLevel) streetLevel = amt;
    }
  }

  // (c) Board has `maxBoardSuit >= 3` (monotone/3-flush), 4-straight, or paired turn/river and Hero only holds
  //     1-pair (`cat <= 2` or `cat === 3 && pairedBoard` without two own hole pairs) without nut/2nd-nut flush draw (#54154c1b, #63947769).
  const board = i.board;
  if (board.length >= 3) {
    const suitCounts = new Map<string, number>();
    const rankCounts = new Map<number, number>();
    const rankSet = new Set<number>();
    for (const c of board) {
      suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
      const r = rv(c);
      if (r > 0) {
        rankCounts.set(r, (rankCounts.get(r) ?? 0) + 1);
        rankSet.add(r);
        if (r === 14) rankSet.add(1);
      }
    }
    let maxBoardSuit = 0;
    let flushSuit: string | null = null;
    for (const [s, cnt] of suitCounts) {
      if (cnt > maxBoardSuit) {
        maxBoardSuit = cnt;
        flushSuit = s;
      }
    }
    let pairedBoard = false;
    for (const cnt of rankCounts.values()) {
      if (cnt >= 2) {
        pairedBoard = true;
        break;
      }
    }
    let fourStraight = false;
    for (let low = 1; low <= 10; low++) {
      let spanCnt = 0;
      for (let r = low; r < low + 5; r++) if (rankSet.has(r)) spanCnt++;
      if (spanCnt >= 4) {
        fourStraight = true;
        break;
      }
    }
    const dangerTexture =
      maxBoardSuit >= 3 || fourStraight || ((stage === 'turn' || stage === 'river') && pairedBoard);
    if (dangerTexture) {
      if (isBareOnePairOrBoardPairedOnePair(cards, board)) {
        let hasNutOrSecondNutFlushDraw = false;
        if (board.length < 5 && maxBoardSuit === 3 && flushSuit !== null) {
          let heroBestFlushRank = 0;
          for (const hc of cards) {
            if (hc.suit === flushSuit) {
              const hr = rv(hc);
              if (hr > heroBestFlushRank) heroBestFlushRank = hr;
            }
          }
          if (heroBestFlushRank > 0) {
            const boardFlushRanks = new Set<number>();
            for (const bc of board) {
              if (bc.suit === flushSuit) boardFlushRanks.add(rv(bc));
            }
            let higherUnseen = 0;
            for (let r = heroBestFlushRank + 1; r <= 14; r++) {
              if (!boardFlushRanks.has(r)) higherUnseen++;
            }
            hasNutOrSecondNutFlushDraw = higherUnseen <= 1;
          }
        }
        if (!hasNutOrSecondNutFlushDraw) {
          return true;
        }
      }
    }
  }

  // (d) OOP on river at `SPR > 1.2`: preserve reference check rather than forcing an unbacked OOP river lead.
  if (stage === 'river' && isHeroOutOfPositionPostflop(i, liveOpponents)) {
    const potNow = Math.max(0, finite(i.pot));
    if (potNow > 0) {
      const maxOppStack = Math.max(0, ...liveOpponents.map((p) => finite(p.stack)));
      const effRemaining = Math.min(finite(i.hero.stack), maxOppStack);
      if (effRemaining / potNow > PREMIUM_POSTFLOP_RIVER_OOP_MAX_SPR) {
        return true;
      }
    }
  }

  // (e) Effective stacks >= 150 bb and Hero has only bare 1-pair (cat === 2) OOP in a 3-bet/4-bet+ pot.
  if (pfRaises >= 2 && bb > 0) {
    const streetEffBB = effectiveBB(i, null);
    const pot = Math.max(0, finite(i.pot));
    const perPlayerPotShare = pot / Math.max(2, activeOppSeats.size + 1);
    const heroStart =
      finite(i.hero.stack) +
      Math.max(finite(i.hero.totalInvested), finite(i.hero.bet) + perPlayerPotShare);
    const maxOppStart = Math.max(
      0,
      ...liveOpponents.map(
        (p) =>
          finite(p.stack) + Math.max(finite(p.totalInvested), finite(p.bet) + perPlayerPotShare)
      )
    );
    const handStartEffBB = Math.min(heroStart, maxOppStart) / bb;
    const effDepthBB = Math.max(streetEffBB, streetEffBB >= 110 ? handStartEffBB : streetEffBB);
    if (effDepthBB >= PREMIUM_DEEP_POSTFLOP_ONE_PAIR_OOP_MIN_EFF_BB - 1e-6) {
      if (
        isBareOnePairOrBoardPairedOnePair(cards, i.board) &&
        isHeroOutOfPositionPostflop(i, liveOpponents)
      ) {
        return true;
      }
    }
  }

  return false;
}

/** Offsuit, unpaired, not AKo (and not AQo unless the horse already acted). */
export function isDominatedVersus3Bet(h: HoleShape, coldCaller: boolean): boolean {
  if (h.pair || h.suited) return false;
  if (h.hi === 14 && h.lo === 13) return false; // AKo
  if (h.hi === 14 && h.lo === 12) return coldCaller; // AQo: openers may continue
  return true;
}

/**
 * Overpair QQ+ (above every board card), a set or better made with QQ+
 * (2026-10-26: QQ on Qh 9s 3d checked the river down live - a set is never
 * slow-played to the end), or AK holding top pair or better
 * (an ace on board, or a king as the board's highest card).
 */
export function isPremiumMadeHand(cards: Card[] | undefined, board: Card[]): boolean {
  const h = holeShape(cards);
  if (!h || !isPremium(h) || board.length < 3) return false;
  const all = [...(cards ?? []), ...board];
  const score = scoreHoldem(all, all.length, false);
  // Starting cards do not create value when the best five play the board.
  if (board.length === 5 && score <= scoreHoldem(board, 5, false)) return false;
  // "Top pair or better" includes AK making Broadway without pairing.
  if (Math.floor(score / 0x100000) >= 5) return true;
  const boardTop = Math.max(...board.map(rv));
  if (h.pair) return h.hi > boardTop || board.some((c) => rv(c) === h.hi);
  return board.some((c) => c.rank === 'A') || boardTop === 13;
}

/** Four to a flush the hero holds none of, or four to a straight on board. */
export function boardHasPassedPremium(cards: Card[], board: Card[]): boolean {
  const made = nlhNutStatus(cards, board, false);
  // A made flush or better is not passed by four connected board ranks.
  // The existing four-flush exception below still protects hands without that suit.
  if (made.cat >= 6) return false;
  const suitCount = new Map<string, number>();
  for (const c of board) suitCount.set(c.suit, (suitCount.get(c.suit) ?? 0) + 1);
  for (const [suit, n] of suitCount) {
    if (n >= 4 && !cards.some((c) => c.suit === suit)) return true;
  }
  const ranks = new Set(board.map(rv));
  if (ranks.has(14)) ranks.add(1);
  for (let low = 1; low <= 10; low++) {
    let n = 0;
    for (let r = low; r < low + 5; r++) if (ranks.has(r)) n++;
    if (n >= 4) {
      // Nut straights stay value; lesser hands defer to the range-aware brain.
      return !(made.cat >= 5 && made.heroStraightTop >= made.maxStraightTop);
    }
  }
  return false;
}

function wetFlop(board: Card[]): boolean {
  if (board.length !== 3) return false;
  const suits = new Set(board.map((c) => c.suit));
  if (suits.size <= 2) return true;
  const v = board.map(rv).sort((a, b) => a - b);
  return v[2] - v[0] <= 4;
}

export interface PreflopRead {
  raises: number;
  limpers: number;
  lastRaiserLimped: boolean;
  level: number;
  previousLevel: number;
  lastRaiserSeat: number | null;
  callersSinceLastRaise: number;
  heroVoluntary: boolean;
  /** The raise count right after the hero's own last raise (0 = none):
   *  3 means the hero made the 4-bet. */
  heroRaiseLevel: number;
}

function readPreflop(i: HoldemPremiumInput): PreflopRead {
  const bb = finite(i.bigBlind);
  let level = bb;
  let previousLevel = bb;
  let raises = 0;
  let limpers = 0;
  const limperSeats = new Set<number>();
  let lastRaiserSeat: number | null = null;
  let callersSinceLastRaise = 0;
  let heroVoluntary = false;
  let heroRaiseLevel = 0;
  for (const a of i.actionHistory ?? []) {
    if (a.stage !== 'preflop') continue;
    const act = String(a.action);
    const amount = finite(a.amount);
    const isHero = a.seat === i.hero.seat;
    if (act === 'raise' || act === 'bet' || act === 'all_in') {
      if (amount > level + 0.005) {
        previousLevel = level;
        level = amount;
        raises++;
        lastRaiserSeat = a.seat;
        callersSinceLastRaise = 0;
        if (isHero) heroRaiseLevel = raises;
      } else if (act === 'all_in') {
        if (raises === 0) {
          limpers++;
          limperSeats.add(a.seat);
        }
        callersSinceLastRaise++;
      }
      if (isHero) heroVoluntary = true;
    } else if (act === 'call') {
      if (raises === 0) {
        limpers++;
        limperSeats.add(a.seat);
      }
      callersSinceLastRaise++;
      if (isHero) heroVoluntary = true;
    }
  }
  // The live state is the authority for the level the hero faces.
  const current = finite(i.currentBet);
  if (current > level + 0.005) {
    previousLevel = level;
    level = current;
  }
  return {
    raises,
    limpers,
    lastRaiserLimped: lastRaiserSeat !== null && limperSeats.has(lastRaiserSeat),
    level,
    previousLevel,
    lastRaiserSeat,
    callersSinceLastRaise,
    heroVoluntary,
    heroRaiseLevel,
  };
}

/** Rule 4b's spot: the hero's own 4-bet (or later re-raise) was re-raised. */
function heroFourBetWasReRaised(read: PreflopRead): boolean {
  return read.heroRaiseLevel >= 3 && read.raises > read.heroRaiseLevel;
}

/** Equity against a solver-style 5-bet jam range (rule 4's price read). */
export function fiveBetJamEquity(h: HoleShape): number {
  if (h.pair) {
    if (h.hi === 14) return 0.85;
    if (h.hi === 13) return 0.65;
    if (h.hi === 12) return 0.44;
    if (h.hi === 11) return 0.42;
    if (h.hi === 10) return 0.4;
    return 0.35;
  }
  if (h.hi === 14 && h.lo === 13) return h.suited ? 0.45 : 0.43;
  return 0.35;
}
/** Rule 4: the bust premium a tournament call carries. */
export const TOURNAMENT_FIVE_BET_CALL_MARGIN = 0.03;
/** Rule 4: a maniac's jam range is wider; the hand plays better against it. */
export const MANIAC_FIVE_BET_EQUITY_BONUS = 0.1;

/**
 * Rule 4's price: can the hero call a jam for the effective stack after a
 * re-raise to `raiseTo` against the last raiser? (S - F) / (D + 2S).
 */
export function fourBetCommits(
  i: HoldemPremiumInput,
  h: HoleShape,
  read: PreflopRead,
  raiseTo: number,
  /** Price the jam from this seat instead of the last raiser. */
  jammerSeat: number | null = read.lastRaiserSeat
): { commits: boolean; required: number; equity: number } {
  const heroTotal = finite(i.hero.stack) + finite(i.hero.bet);
  const live = i.players.filter((p) => p.seat !== i.hero.seat && !p.is_folded);
  const raiser = jammerSeat === null ? undefined : live.find((p) => p.seat === jammerSeat);
  const villainTotal = raiser
    ? finite(raiser.stack) + finite(raiser.bet)
    : Math.max(0, ...live.map((p) => finite(p.stack) + finite(p.bet)));
  const stackS = Math.min(heroTotal, villainTotal);
  const f = Math.min(Math.max(raiseTo, finite(i.hero.bet)), stackS);
  const dead = Math.max(
    0,
    finite(i.pot) - finite(i.hero.bet) - (raiser ? finite(raiser.bet) : finite(i.currentBet))
  );
  const maniac = jammerSeat !== null && i.raiserIsManiac?.(jammerSeat) === true;
  const equity = fiveBetJamEquity(h) + (maniac ? MANIAC_FIVE_BET_EQUITY_BONUS : 0);
  if (stackS <= 0 || f >= stackS - 0.005) return { commits: true, required: 0, equity };
  const required =
    (stackS - f) / (dead + 2 * stackS) + (i.tournament ? TOURNAMENT_FIVE_BET_CALL_MARGIN : 0);
  return { commits: equity >= required, required, equity };
}

/**
 * Rule 4a, Phase 3 (2026-11-02): a 4-bet must be able to call a jam from
 * EVERY opponent who can still make one, not only from the last raiser. The
 * exact replay of the 83 real 4-bet-then-fold hands found the one path the
 * last-raiser price missed: cash, QQ in the big blind ~198bb deep, a ~189bb
 * opener, a ~123bb cold 3-bettor; the 4-bet was priced against the 3-bettor's
 * 123bb, then the deeper OPENER jammed and the 4-bet folded. The last raiser
 * and every live opponent who already put chips in voluntarily and is not all
 * in are priced on their own stacks, capped at the hero's; the 4-bet stands
 * only if it commits against all of them. Rule 4b still prices the jam that
 * actually came.
 */
export function fourBetCommitsAgainstEveryJammer(
  i: HoldemPremiumInput,
  h: HoleShape,
  read: PreflopRead,
  raiseTo: number
): boolean {
  // Opponents who already put chips in voluntarily this street (the opener,
  // the 3-bettor, callers): in the real sample every re-raise of a horse 4-bet
  // came from one of them (79 from the 3-bettor, 3 from the opener) and only
  // 1 of 83 from a player still to act, so players who have not acted are not
  // priced (that would flat premiums on evidence the sample does not hold).
  const voluntary = new Set<number>();
  for (const a of i.actionHistory ?? [])
    if (
      String(a.stage) === 'preflop' &&
      (a.action === 'raise' || a.action === 'call' || a.action === 'bet' || a.action === 'all_in')
    )
      voluntary.add(a.seat);
  const seats = new Set<number>();
  if (read.lastRaiserSeat !== null) seats.add(read.lastRaiserSeat);
  for (const p of i.players)
    if (p.seat !== i.hero.seat && !p.is_folded && !p.is_all_in && voluntary.has(p.seat))
      seats.add(p.seat);
  if (seats.size === 0) return fourBetCommits(i, h, read, raiseTo).commits;
  for (const seat of seats) if (!fourBetCommits(i, h, read, raiseTo, seat).commits) return false;
  return true;
}

/**
 * The no-4-bet-to-fold spot (rule 4) for an action record list, without
 * cards: 'reraised_four_bet' when the hero's own 4-bet has been re-raised,
 * 'facing_three_bet' when the hero faces a 3-bet or more and has not yet
 * 4-bet, otherwise null. The live worker's receipt validation uses it to
 * admit exactly the two de-escalations rule 4 makes.
 */
export function holdemFourBetSpot(i: {
  gameVariant: string | undefined;
  bettingStructure?: string;
  stage: string;
  hero: { seat: number };
  currentBet: number;
  bigBlind: number;
  actionHistory?: readonly HoldemPremiumActionRecord[];
}): 'reraised_four_bet' | 'facing_three_bet' | null {
  const variant = String(i.gameVariant ?? '').toLowerCase();
  if (!HOLDEM_PREMIUM_VARIANTS.has(variant) || String(i.stage) !== 'preflop') return null;
  if (i.bettingStructure && i.bettingStructure !== 'no_limit') return null;
  const read = readPreflop(i as unknown as HoldemPremiumInput);
  if (heroFourBetWasReRaised(read)) return 'reraised_four_bet';
  if (read.raises >= 2 && read.heroRaiseLevel < 3) return 'facing_three_bet';
  return null;
}

function inScope(i: HoldemPremiumInput): boolean {
  const variant = String(i.gameVariant ?? '').toLowerCase();
  if (!HOLDEM_PREMIUM_VARIANTS.has(variant)) return false;
  if (i.bettingStructure && i.bettingStructure !== 'no_limit') return false;
  if (i.multiBoard || i.bombPot) return false;
  return finite(i.bigBlind) > 0;
}

function toCallOf(i: HoldemPremiumInput): number {
  return Number.isFinite(i.toCall)
    ? Math.max(0, i.toCall as number)
    : Math.max(0, finite(i.currentBet) - finite(i.hero.bet));
}

function effectiveBB(i: HoldemPremiumInput, opponentSeat: number | null): number {
  const hero = finite(i.hero.stack) + finite(i.hero.bet);
  const live = i.players.filter((p) => p.seat !== i.hero.seat && !p.is_folded);
  const target = opponentSeat === null ? undefined : live.find((p) => p.seat === opponentSeat);
  const villain = target
    ? finite(target.stack) + finite(target.bet)
    : Math.max(0, ...live.map((p) => finite(p.stack) + finite(p.bet)));
  return Math.min(hero, villain) / finite(i.bigBlind);
}

export interface HoldemPremiumMenu {
  legal: ReadonlySet<string>;
  minTo: number | null;
  maxTo: number;
}

/**
 * The actions open to the hero. The controller's menu when the state carries
 * one (the live worker always does). Without one, the no-limit menu the
 * table would offer, from the same state: fold or check, call while the
 * stack covers more than the call, a bet or raise to at least the big blind
 * or the last full raise over the current bet, and all in.
 *
 * Until 2026-11-07 an absent menu read as an EMPTY menu, so every rule here
 * silently stood aside for offline callers: a heads-up opener called a 3-bet
 * to 8bb at 80bb with KQo, AJo and ATo in the league and the preflop audit,
 * against the 2026-10-25 owner rule, while the live table folded them.
 */
export function legalMenu(i: HoldemPremiumInput): HoldemPremiumMenu {
  const stack = Math.max(0, finite(i.hero.stack));
  const bet = Math.max(0, finite(i.hero.bet));
  if (Array.isArray(i.legalActions)) {
    return {
      legal: new Set(i.legalActions),
      minTo: Number.isFinite(i.minRaiseTo) ? (i.minRaiseTo as number) : null,
      maxTo: Number.isFinite(i.maxRaiseTo) ? (i.maxRaiseTo as number) : stack + bet,
    };
  }
  const toCall = toCallOf(i);
  const bb = finite(i.bigBlind);
  const current = Math.max(0, finite(i.currentBet));
  const legal = new Set<string>();
  if (toCall > 0.005) {
    legal.add('fold');
    if (stack > toCall + 0.005) legal.add('call');
  } else {
    legal.add('check');
  }
  if (stack > 0.005) legal.add('all_in');
  // Whole settlement units: the least legal size rounds up, the stack down.
  const unit = i.chipUnit === 1 ? 1 : 0.01;
  const units = (n: number) => (unit === 1 ? n : Math.round(n) / 100);
  const up = (v: number) => units(Math.ceil(v / unit - 1e-6));
  const down = (v: number) => units(Math.floor(v / unit + 1e-6));
  const maxTo = down(stack + bet);
  const minTo = up(current > 0.005 ? current + Math.max(bb, finite(i.lastRaise)) : bb);
  const kind = current > 0.005 ? 'raise' : 'bet';
  // A stack that cannot reach the least raise has only the all-in.
  if (maxTo > minTo + 0.005) legal.add(kind);
  return { legal, minTo: legal.has(kind) ? minTo : null, maxTo };
}

/** A legal wager of `to` (absolute street total), or null when none is legal. */
function wager(
  i: HoldemPremiumInput,
  to: number,
  kind: 'bet' | 'raise'
): HoldemPremiumDecision | null {
  const { legal, minTo, maxTo } = legalMenu(i);
  const unit = i.chipUnit === 1 ? 1 : 0.01;
  const toUnit = (v: number): number => (unit === 1 ? Math.round(v) : Math.round(v * 100) / 100);
  if (legal.has(kind) && minTo !== null && maxTo >= minTo - 0.005) {
    const amount = Math.max(minTo, Math.min(maxTo, toUnit(to)));
    if (amount >= maxTo - 0.005 && legal.has('all_in')) return { action: 'all_in' };
    return { action: kind, amount };
  }
  if (legal.has('all_in') && maxTo <= to + 0.005) return { action: 'all_in' };
  return null;
}

function keepThink(
  original: HoldemPremiumDecision,
  next: HoldemPremiumDecision
): HoldemPremiumDecision {
  // Keep the brain's own think time: an override that snaps faster than the
  // action it replaced would be a tell.
  const out: HoldemPremiumDecision = { ...original, ...next };
  if (next.amount === undefined) delete out.amount;
  return out;
}

function preflopVerdict(
  decision: HoldemPremiumDecision,
  i: HoldemPremiumInput,
  h: HoleShape
): HoldemPremiumVerdict | null {
  const read = readPreflop(i);
  const toCall = toCallOf(i);
  const callAmt = Math.min(Math.max(0, finite(i.hero.stack)), Math.max(0, toCall));
  const { legal } = legalMenu(i);

  // holdemPremiumFourBetIsOneSize acts only inside its graded scope (a premium's sized 4-bet over exactly a 3-bet,
  // in a mode whose evidence is met): it never changes the depth test, another hand, an all-in or a call's shape.
  const oneSize = premiumFourBetOneSizeActs(i);
  // holdemJamOverThreeBetIsPricedOneSize (default OFF, ungraded): the depth test reads ANY live opponent, and a
  // call it makes carries its amount. Off: the last-raiser depth test and the bare call, exactly as before #12873.
  const jamPriced = i.jamOverThreeBetIsPricedOneSize === true;
  const deepVsLastRaiser = effectiveBB(i, read.lastRaiserSeat) > PUSH_FOLD_EFFECTIVE_BB;
  const deepEnough = jamPriced ? effectiveBB(i, null) > PUSH_FOLD_EFFECTIVE_BB : deepVsLastRaiser;
  // Rule 4a is entered here only because the jam option widened the depth test: every verdict it then gives is
  // that option's, and is marked so.
  const deepFieldOnly = jamPriced && deepEnough && !deepVsLastRaiser;
  const owned = <V extends HoldemPremiumVerdict>(v: V): V =>
    deepFieldOnly ? { ...v, byOption: HOLDEM_JAM_OVER_THREE_BET_OPTION } : v;
  const callDecision = jamPriced
    ? { action: 'call' as const, amount: callAmt }
    : { action: 'call' as const };

  const sharedActive = isSharedPremiumDisciplineActive(i);
  const cashSharedActive = sharedActive && i.tournament !== true;
  const raiserEffBB = effectiveBB(i, read.lastRaiserSeat);
  const sharedThreeBetRead =
    sharedActive && read.raises >= 2 ? readSharedRaiserThreeBet(i, read.lastRaiserSeat) : null;
  const { pfrRead: sharedCashPfrRead, vpipRead: sharedCashVpipRead } =
    cashSharedActive && read.raises >= 2
      ? readSharedCashRaiserPfrAndVpip(i, read.lastRaiserSeat)
      : { pfrRead: null, vpipRead: null };
  const isVerifiedWideThreeBettor =
    sharedThreeBetRead !== null &&
    sharedThreeBetRead.tier !== 'prior' &&
    sharedThreeBetRead.p >= PREMIUM_WIDE_THREE_BET_MIN_RATE;
  const isVerifiedTightThreeBettor =
    sharedThreeBetRead !== null &&
    sharedThreeBetRead.tier !== 'prior' &&
    sharedThreeBetRead.p <= PREMIUM_TIGHT_THREE_BET_MAX_RATE;
  const raiserManiac =
    read.lastRaiserSeat !== null && i.raiserIsManiac?.(read.lastRaiserSeat) === true;

  // W6B cash limp-reraise trap detection (limper back-3-bet or verified low-PFR limp-trapper):
  const isVerifiedCashLimpTrapper =
    sharedCashPfrRead !== null &&
    sharedCashPfrRead.tier !== 'prior' &&
    sharedCashPfrRead.p <= PREMIUM_CASH_LIMP_TRAPPER_MAX_PFR &&
    sharedCashVpipRead !== null &&
    sharedCashVpipRead.tier !== 'prior' &&
    sharedCashVpipRead.p >= PREMIUM_CASH_LIMP_TRAPPER_MIN_VPIP;
  const isCashLimpReraiseTrap =
    cashSharedActive &&
    read.raises === 2 &&
    (read.lastRaiserLimped || (read.limpers >= 1 && isVerifiedCashLimpTrapper));

  // W6B cash deep 5-bet / all-in nit & non-maniac call-off guard (135bb+ / 165bb+):
  const heroTotal = finite(i.hero.stack) + finite(i.hero.bet);
  const isCashLargeFiveBetWager =
    cashSharedActive &&
    read.raises >= 4 &&
    (read.level >= PREMIUM_CASH_DEEP_5BET_MIN_WAGER_BB * finite(i.bigBlind) - 1e-6 ||
      toCall >= heroTotal * PREMIUM_CASH_DEEP_5BET_MIN_HERO_STACK_SHARE - 1e-6);
  const isVerifiedCashFiveBetManiac =
    raiserManiac ||
    (sharedThreeBetRead !== null &&
      sharedThreeBetRead.tier !== 'prior' &&
      sharedThreeBetRead.p >= PREMIUM_CASH_DEEP_5BET_MANIAC_MIN_3BET &&
      sharedCashPfrRead !== null &&
      sharedCashPfrRead.tier !== 'prior' &&
      sharedCashPfrRead.p >= PREMIUM_CASH_DEEP_5BET_MANIAC_MIN_PFR);
  const isVerifiedCashDeepFiveBetNit =
    (sharedThreeBetRead !== null &&
      sharedThreeBetRead.tier !== 'prior' &&
      sharedThreeBetRead.p <= PREMIUM_CASH_DEEP_5BET_NIT_MAX_3BET) ||
    (sharedCashPfrRead !== null &&
      sharedCashPfrRead.tier !== 'prior' &&
      sharedCashPfrRead.p <= PREMIUM_CASH_DEEP_5BET_NIT_MAX_PFR);
  const suppressCashDeepFiveBetCallOff =
    isCashLargeFiveBetWager &&
    !isVerifiedCashFiveBetManiac &&
    ((raiserEffBB >= PREMIUM_CASH_DEEP_5BET_MIN_EFF_BB - 1e-6 && !isQqPlusOrAksShape(h)) ||
      (raiserEffBB >= PREMIUM_CASH_NIT_DEEP_5BET_MIN_EFF_BB - 1e-6 &&
        isVerifiedCashDeepFiveBetNit &&
        !isTopPremium(h)));

  // 4b. A horse whose 4-bet was re-raised never folds: it calls, and AA/KK
  // continue into rule 2 below and put the rest in.
  // Under shared discipline, never force AKo / QQ into an unpriced 150bb+ 5-bet stack-off (or > 105bb for cash AKo, #63661988)
  // or vs a <= 4.5% tight 4-bettor/5-bettor,
  // and never re-promote a folded JJ/TT/AQ/AKo at 135bb+ or a folded QQ/AKs at 165bb+ vs a verified tight 5-bettor.
  const suppressCashAkoAbove105bb =
    cashSharedActive &&
    isAkoShape(h) &&
    !isVerifiedCashFiveBetManiac &&
    raiserEffBB > PREMIUM_CASH_AKO_FIVE_BET_CALL_CAP_BB + 1e-6;
  const suppressDeepOrTightFiveBetStackOff =
    suppressCashAkoAbove105bb ||
    (sharedActive &&
      isQqOrAko(h) &&
      (raiserEffBB >= PREMIUM_DEEP_POSTFLOP_ONE_PAIR_OOP_MIN_EFF_BB - 1e-6 ||
        isVerifiedTightThreeBettor)) ||
    suppressCashDeepFiveBetCallOff;
  let continued: HoldemPremiumDecision | null = null;
  if (
    !suppressDeepOrTightFiveBetStackOff &&
    decision.action === 'fold' &&
    toCall > 0.005 &&
    heroFourBetWasReRaised(read) &&
    fourBetCommits(i, h, read, finite(i.hero.bet)).commits
  ) {
    if (legal.has('call')) continued = keepThink(decision, callDecision);
    else if (legal.has('all_in')) continued = keepThink(decision, { action: 'all_in' });
  }
  if (continued) {
    const raised = premiumRaise(
      continued,
      i,
      h,
      read,
      isCashLimpReraiseTrap,
      isVerifiedCashDeepFiveBetNit
    );
    return raised ?? { rule: 'four_bettor_continues', decision: continued };
  }

  // 1. Dominated hands fold to a big 3-bet (or a cash limp-reraise trap even under 2.5x, folding AQo as well;
  //    under shared discipline, OOP easily dominated offsuit broadways also fold down to 2.0x 3-bets, while AQo
  //    facing a late-position BTN/CO/SB 3-bet at reasonable pot odds <= 0.33 is exempted from blanket cold-folding).
  const dominatedVsThisThreeBet = isDominatedVersus3Bet(
    h,
    !read.heroVoluntary || isCashLimpReraiseTrap
  );
  const effectiveReraiseMultiple =
    sharedActive &&
    isEasilyDominatedOffsuitOopVsTwoXThreeBet(h) &&
    isHeroOutOfPositionAgainstSeat(i, read.lastRaiserSeat)
      ? OOP_DOMINATED_THREE_BET_MIN_MULTIPLE
      : BIG_RERAISE_MULTIPLE;
  const qualifiesAsBigOrLimpThreeBet =
    read.level >= read.previousLevel * effectiveReraiseMultiple - 0.005 || isCashLimpReraiseTrap;
  if (
    i.dominatedFold !== false &&
    !raiserManiac &&
    !heroFourBetWasReRaised(read) &&
    read.raises >= 2 &&
    toCall > 0.005 &&
    (decision.action === 'call' || decision.action === 'raise' || decision.action === 'all_in') &&
    legal.has('fold') &&
    dominatedVsThisThreeBet &&
    qualifiesAsBigOrLimpThreeBet &&
    raiserEffBB > PUSH_FOLD_EFFECTIVE_BB
  ) {
    const pot = Math.max(0, finite(i.pot));
    const potOdds = toCall / (pot + toCall || 1);
    const isAqoShape = !h.pair && !h.suited && h.hi === 14 && h.lo === 12;
    const exemptAqoVsLatePosThreeBet =
      sharedActive &&
      !isCashLimpReraiseTrap &&
      isAqoShape &&
      isLatePositionThreeBettor(i, read.lastRaiserSeat) &&
      potOdds <= PREMIUM_WIDE_THREE_BET_IP_MAX_POT_ODDS + 1e-9;
    const keepPricedIpCallVsWideThreeBettor =
      sharedActive &&
      !isCashLimpReraiseTrap &&
      decision.action === 'call' &&
      isVerifiedWideThreeBettor &&
      isStrongBroadwayProtectedIpVsWide3Bet(h) &&
      isHeroInPositionAgainstSeat(i, read.lastRaiserSeat) &&
      potOdds <= PREMIUM_WIDE_THREE_BET_IP_MAX_POT_ODDS + 1e-9 &&
      raiserEffBB >= PREMIUM_WIDE_THREE_BET_IP_MIN_EFF_BB - 1e-6;
    if (
      !exemptAqoVsLatePosThreeBet &&
      !keepPricedIpCallVsWideThreeBettor &&
      potOdds >= TOKEN_CALL_REQUIRED_EQUITY
    ) {
      return { rule: 'dominated_3bet_fold', decision: keepThink(decision, { action: 'fold' }) };
    }
  }

  // 4a. A sized re-raise over a 3-bet or more is made only with QQ+/AK that
  // can call the jam it invites. Every other hand calls instead, and QQ/AK
  // too deep for the price flat, so no 4-bet is ever made to fold.
  // holdemJamOverThreeBetIsPricedOneSize (default OFF, ungraded): a premium all-in over exactly a 3-bet is made the
  // one rule-2 size when that is a legal raise short of all in, or a flat when that size does not commit. This is
  // NOT holdemPremiumFourBetIsOneSize, which never changes an all-in.
  if (
    jamPriced &&
    decision.action === 'all_in' &&
    read.raises === 2 &&
    read.heroRaiseLevel < 3 &&
    toCall > 0.005 &&
    legal.has('call') &&
    deepEnough &&
    isPremium(h)
  ) {
    const one = FOUR_BET_MULTIPLE * read.level + read.callersSinceLastRaise * read.level;
    const sized = wager(i, one, 'raise');
    if (sized && sized.action === 'raise') {
      if (!fourBetCommitsAgainstEveryJammer(i, h, read, one)) {
        return {
          rule: 'premium_four_bet_one_size',
          decision: keepThink(decision, { action: 'call', amount: callAmt }),
          byOption: HOLDEM_JAM_OVER_THREE_BET_OPTION,
        };
      }
      return {
        rule: 'premium_four_bet_one_size',
        decision: keepThink(decision, sized),
        byOption: HOLDEM_JAM_OVER_THREE_BET_OPTION,
      };
    }
  }
  if (
    decision.action === 'raise' &&
    read.raises >= 2 &&
    toCall > 0.005 &&
    legal.has('call') &&
    deepEnough
  ) {
    if (!isPremium(h)) {
      if (
        finite(i.coveringShoveTo) > 0 &&
        finite(decision.amount) >= finite(i.coveringShoveTo) - 0.005
      ) {
        if (read.heroVoluntary)
          return {
            rule: 'covering_shove_stands',
            decision,
            byOption: HOLDEM_COVERING_SHOVE_OPTION,
          };
        if (legal.has('fold'))
          return {
            rule: 'cold_covering_shove_folds',
            decision: keepThink(decision, { action: 'fold' }),
            byOption: HOLDEM_COVERING_SHOVE_OPTION,
          };
      }
      return owned({
        rule: 'no_four_bet_bluff',
        decision: keepThink(decision, callDecision),
      });
    }
    if (
      read.raises === 2 &&
      read.heroRaiseLevel < 3 &&
      (suppressCashAkoAbove105bb ||
        (isCashLimpReraiseTrap &&
          isQqOrAko(h) &&
          raiserEffBB >= PREMIUM_CASH_LIMP_RERAISE_NO_OVERRIDE_MIN_EFF_BB - 1e-6) ||
        (cashSharedActive &&
          !isVerifiedCashFiveBetManiac &&
          ((raiserEffBB >= PREMIUM_CASH_DEEP_5BET_MIN_EFF_BB - 1e-6 && !isQqPlusOrAksShape(h)) ||
            (raiserEffBB >= PREMIUM_CASH_NIT_DEEP_5BET_MIN_EFF_BB - 1e-6 &&
              isVerifiedCashDeepFiveBetNit &&
              !isTopPremium(h)))))
    ) {
      return owned({
        rule: 'premium_flat_deep_three_bet',
        decision: keepThink(decision, callDecision),
      });
    }
    // FIND15 holdemPremiumFourBetIsOneSize: the brain's own 4-bet size is a draw (PF-4bet-size, 2.2-2.6x) and its
    // wish to 4-bet rather than flat rides the preflop strength jitter (V7-strength-jitter); rule 4a priced that
    // drawn size, so whether a premium 4-bet or flatted the same 3-bet was a coin flip (the QQ complaint law, on a
    // mixed stream). With the option the 4-bet over a 3-bet is the one rule-2 size, priced here exactly as made:
    // the same node always 4-bets (when that size commits against every jammer) or always flats.
    if (oneSize && read.raises === 2 && read.heroRaiseLevel < 3) {
      const one = FOUR_BET_MULTIPLE * read.level + read.callersSinceLastRaise * read.level;
      if (!fourBetCommitsAgainstEveryJammer(i, h, read, one)) {
        return owned({
          rule: 'premium_four_bet_one_size',
          decision: keepThink(decision, callDecision),
        });
      }
      const sized = wager(i, one, 'raise');
      if (sized)
        return owned({ rule: 'premium_four_bet_one_size', decision: keepThink(decision, sized) });
    }
    const to = Number.isFinite(decision.amount)
      ? (decision.amount as number)
      : FOUR_BET_MULTIPLE * read.level + read.callersSinceLastRaise * read.level;
    if (!fourBetCommitsAgainstEveryJammer(i, h, read, to)) {
      return owned({
        rule: 'premium_flat_deep_three_bet',
        decision: keepThink(decision, callDecision),
      });
    }
  }

  // 2. Premiums raise preflop, never flat.
  return premiumRaise(decision, i, h, read, isCashLimpReraiseTrap, isVerifiedCashDeepFiveBetNit);
}

function premiumRaise(
  decision: HoldemPremiumDecision,
  i: HoldemPremiumInput,
  h: HoleShape,
  read: PreflopRead,
  isCashLimpReraiseTrap = false,
  isVerifiedCashDeepFiveBetNit = false
): HoldemPremiumVerdict | null {
  const bb = finite(i.bigBlind);
  const passive = decision.action === 'call' || decision.action === 'check';
  if (!passive || !isPremium(h)) return null;
  if (
    i.epLimpTrap === true &&
    read.raises === 0 &&
    read.callersSinceLastRaise === 0 &&
    decision.action === 'call' &&
    h.pair &&
    h.hi >= 12
  ) {
    return null;
  }
  if (!isTopPremium(h) && read.raises >= 3) return null;
  if (
    isSharedPremiumDisciplineActive(i) &&
    decision.action === 'call' &&
    read.raises >= 1 &&
    finite(i.hero.stack) > toCallOf(i) + 0.005 &&
    !i.players.some(
      (p) => p.seat !== i.hero.seat && !p.is_folded && !p.is_all_in && finite(p.stack) > 0.005
    )
  ) {
    return null;
  }
  if (decision.action === 'call' && read.raises >= 2 && isSharedPremiumDisciplineActive(i)) {
    const effBB = effectiveBB(i, read.lastRaiserSeat);
    const activeNonFoldedPlayers =
      1 + i.players.filter((p) => p.seat !== i.hero.seat && !p.is_folded).length;
    const multiwayEffBB = Math.max(effBB, effectiveBB(i, null));
    if (
      !isTopPremium(h) &&
      activeNonFoldedPlayers >= 3 &&
      multiwayEffBB >= PREMIUM_MULTIWAY_THREE_BET_FLAT_MIN_EFF_BB - 1e-6
    ) {
      return null;
    }
    if (
      isCashLimpReraiseTrap &&
      isQqOrAko(h) &&
      effBB >= PREMIUM_CASH_LIMP_RERAISE_NO_OVERRIDE_MIN_EFF_BB - 1e-6
    ) {
      return null;
    }
    if (
      i.tournament !== true &&
      !isTopPremium(h) &&
      isVerifiedCashDeepFiveBetNit &&
      effBB >= PREMIUM_CASH_NIT_DEEP_5BET_MIN_EFF_BB - 1e-6
    ) {
      return null;
    }
    if (isQqOrAko(h)) {
      const threeBetRead = readSharedRaiserThreeBet(i, read.lastRaiserSeat);
      const tightThreeBettor =
        threeBetRead !== null &&
        threeBetRead.tier !== 'prior' &&
        threeBetRead.p <= PREMIUM_TIGHT_THREE_BET_MAX_RATE;
      const cashAkoOverCap =
        i.tournament !== true &&
        isAkoShape(h) &&
        effBB > PREMIUM_CASH_AKO_FIVE_BET_CALL_CAP_BB + 1e-6;
      if (
        cashAkoOverCap ||
        effBB >= PREMIUM_DEEP_FLAT_THREE_BET_MIN_EFF_BB - 1e-6 ||
        tightThreeBettor
      ) {
        return null;
      }
    }
  }
  let to: number;
  if (read.raises === 0) {
    const drawn = i.openRaiseTo?.();
    to =
      typeof drawn === 'number' && Number.isFinite(drawn) && drawn > 0
        ? drawn
        : 3 * bb + read.callersSinceLastRaise * bb;
  } else if (read.raises === 1) {
    const drawn = i.threeBetRaiseTo?.(read.callersSinceLastRaise);
    to =
      typeof drawn === 'number' && Number.isFinite(drawn) && drawn > 0
        ? drawn
        : 3 * read.level + read.callersSinceLastRaise * read.level;
  } else if (read.raises === 2) {
    to = FOUR_BET_MULTIPLE * read.level + read.callersSinceLastRaise * read.level;
    // Rule 4: QQ/AK too deep to call the jam this 4-bet invites flat instead.
    if (read.heroRaiseLevel < 3 && !fourBetCommitsAgainstEveryJammer(i, h, read, to)) return null;
  } else {
    to = Number.POSITIVE_INFINITY; // AA/KK over a 4-bet: get it in
  }
  const next = wager(i, to, finite(i.currentBet) > 0 ? 'raise' : 'bet');
  if (!next) return null;
  return { rule: 'premium_preflop_raise', decision: keepThink(decision, next) };
}

function postflopVerdict(
  decision: HoldemPremiumDecision,
  i: HoldemPremiumInput
): HoldemPremiumVerdict | null {
  if (decision.action !== 'check') return null;
  if (i.slowplayPricedCheck === true) return null;
  if (isSharedPremiumDisciplineActive(i) && i.strongDangerCheck === true) return null;
  if (toCallOf(i) > 0.005) return null;
  const cards = i.hero.cards;
  if (!isPremiumMadeHand(cards, i.board)) return null;
  if (boardHasPassedPremium(cards, i.board)) return null;
  const opponents = i.players.filter((p) => p.seat !== i.hero.seat && !p.is_folded && !p.is_all_in);
  if (opponents.length === 0) return null;
  if (
    isSharedPremiumDisciplineActive(i) &&
    Array.isArray(cards) &&
    shouldSuppressPostflopPremiumDonk(i, cards, opponents)
  ) {
    return null;
  }
  const pot = Math.max(0, finite(i.pot));
  if (pot <= 0) return null;
  const share = i.board.length === 3 ? (wetFlop(i.board) ? 2 / 3 : 1 / 2) : 2 / 3;
  const stack = finite(i.hero.stack);
  const size = pot * share;
  const to =
    size >= stack * POSTFLOP_JAM_STACK_SHARE ? Number.POSITIVE_INFINITY : finite(i.hero.bet) + size;
  const next = wager(i, to, finite(i.currentBet) > 0 ? 'raise' : 'bet');
  if (!next) return null;
  return { rule: 'premium_postflop_bet', decision: keepThink(decision, next) };
}

/**
 * Pure rare-spot predicate for `holdemPremiumFourBetIsOneSize` shadow admission:
 * NLH, one board, non-bomb-pot, preflop, Horse holds QQ+/AK, faces a wager over
 * exactly a 3-bet (`read.raises === 2` and `heroRaiseLevel < 3`). Reads only the
 * deciding Horse's own cards and public preflop state — zero opponent memory,
 * zero random draws, zero Monte Carlo, reusing this module's own `inScope`,
 * `holeShape`, `isPremium`, `readPreflop`, and `toCallOf` so definitions never drift.
 */
export function isHoldemPremiumFacingThreeBetPreflop(i: HoldemPremiumInput): boolean {
  if (!inScope(i)) return false;
  if (String(i.stage) !== 'preflop') return false;
  if (Array.isArray(i.board) && i.board.length > 0) return false;
  const h = holeShape(i.hero.cards);
  if (!h || !isPremium(h)) return false;
  if (!(toCallOf(i) > 0.005)) return false;
  const read = readPreflop(i);
  return read.raises === 2 && read.heroRaiseLevel < 3;
}

/**
 * The verdict for this decision, or null when the brain's decision stands.
 * Pure: reads only its input.
 */
export function holdemPremiumAggressionVerdict<D extends HoldemPremiumDecision>(
  decision: D,
  i: HoldemPremiumInput
): HoldemPremiumVerdict<D> | null {
  if (!inScope(i)) return null;
  const h = holeShape(i.hero.cards);
  if (!h) return null;
  const stage = String(i.stage);
  let verdict: HoldemPremiumVerdict | null;
  if (stage === 'preflop') {
    if (Array.isArray(i.board) && i.board.length > 0) return null;
    verdict = preflopVerdict(decision, i, h);
  } else {
    if (stage !== 'flop' && stage !== 'turn' && stage !== 'river') return null;
    if (!Array.isArray(i.board) || i.board.length < 3) return null;
    verdict = postflopVerdict(decision, i);
  }
  return verdict as HoldemPremiumVerdict<D> | null;
}
