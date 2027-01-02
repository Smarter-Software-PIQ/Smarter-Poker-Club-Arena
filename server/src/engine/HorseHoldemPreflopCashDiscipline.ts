/**
 * Wave-5 & Wave-6 NLH Cash Preflop Discipline & VPIP-Floor Early-Position Trash Cushion (W5D + W6B).
 *
 * Scope: 2-card No-Limit Hold'em cash (`!isTournament`, `holeCards.length === 2`), gated on
 * `isW4cOptionActive(opts)` so flag-off / default `opts = {}` callers stay 100% byte-identical.
 *
 * Repairs seven forensic production leaks:
 *  1. Defect A (Iso-Raise Over Limpers, `raises === 0 && limpers >= 1`):
 *     - Bans trash offsuit iso-raises (`< KTo` offsuit non-pair with `gap >= 2` or `lo < 9`,
 *       such as `Q5o`, `J4o`, `T6o`, `95o`): converts into `check` (in BB / `toCall === 0`) or
 *       `fold` (outside BB).
 *     - Upsizes undersized value iso-raises (`< (3.5 + limpers) * bb`) with genuine top value
 *       (`JJ+`, `AQ+`, `AJs+`, `KQs`) to `Math.round((4 + Math.min(3, limpers)) * bb)` (in table
 *       chip units, clamped to legal raise bounds) so limpers do not receive 5:1 set-mining odds.
 *  2. Defect B (Light 3-Bets & OOP Squeezes Into Sticky Callers / EP Opens / Nit Openers):
 *     - Reads opener's `holdem.cash.vpip`, `holdem.cash.preflopRaise`, and `holdem.cash.foldToBet`
 *       via `decisionOpponentKnowledge`.
 *     - Vetoes light bluff 3-bets/squeezes (non-premium hands below `TT` / `AJs` / `AQo`) when:
 *       (i) `callers >= 2` (4+ way pot), or Hero is OOP squeezing against an EP/MP open + caller(s)
 *           with offsuit hands or weak-suited gappers (`9dQd`, `J8s`, `86s`, etc.), OR
 *       (ii) Opener is a verified tight opener (`tier !== 'prior'` and `preflopRaise <= 0.14`) or
 *            a verified sticky calling station (`tier !== 'prior'` and `vpip >= 0.38 && foldToBet <= 0.40`).
 *     - Converts vetoed light 3-bet/squeeze into `call` ONLY for suited connectors or pocket pairs
 *       in position getting `< 8%` effective-stack implied odds; otherwise `fold`.
 *  3. Defect C (Outsized `4.5x-12x bb` Open Cliff, Shared-HUD Nit Openers, & HU IP 3-Bet Relief):
 *     - Facing a single open (`raises === 1`, `potOdds > 0.15`), folds dominated offsuit non-premium
 *       broadways/aces (`KJo`, `QJo`, `JTo`, `ATo`, `A9o`, `KTo`, `QTo`, and weaker offsuit hands)
 *       against `>= 4.5x bb` opens OOP, `>= 6.0x bb` opens IP, or verified `< 12% PFR` tight openers
 *       at `>= 2.5x bb`.
 *     - In 2-handed (HU) NLH cash (`dealtSeats === 2`), when Hero opened BTN/SB IP (`effBB >= 25`)
 *       and faces a non-all-in 3-bet offering `potOdds <= 0.36` from an opponent who is NOT a tight
 *       `< 7%` 3-bettor (`threeBet >= 0.09`), rescues `p.three_bet_faced_fold` over-folds to `call`
 *       with playable suited broadways, suited aces, pocket pairs `55+`, or suited connectors `76s+`.
 *  4. NLH VPIP-Floor EP/MP (`UTG` / `HJ`) Worst Offsuit Trash Cushion:
 *     - Helper predicates `isWorstUnplayableNlhOffsuitTrash` (`highRank <= 9 && gap >= 3 && !suited`,
 *       such as `72o`, `83o`, `92o`, `93o`) and `vpipVoluntaryEarlyPositionNlhTrashWait` (`>= 4`
 *       players behind and `>= 2` hands of floor cushion before dropping below the VPIP floor).
 *  5. W6B Item 34 (Cold/OOP 4-Bet Flatting & `135bb+` / `165bb+` 5-Bet All-In Call-Off Discipline):
 *     - Cold-calling a 4-bet (`raises === 3`, Hero did not make the 3-bet / invested `<= 3.5 * bb`):
 *       folds everything below `QQ+ / AKs` unless 4-bettor is a verified hyper-maniac
 *       (`tier !== 'prior' && preflopRaise >= 0.45 && threeBet >= 0.18`).
 *     - OOP 3-bettor facing an IP 4-bet (`raises === 3`, `!inPosition`, `callCost / effStack >= 0.12`):
 *       folds dominated offsuit `AQo` (always) and folds `TT / 99 / AJs / KQs` OOP (plus `AKo / AQs / JJ`
 *       OOP vs verified tight 4-bettors `tier !== 'prior' && (threeBet <= 0.05 || preflopRaise <= 0.12)`).
 *     - Deep (`effBB >= 135`) 5-bet / all-in call-off (`raises >= 4`, wager `>= 90 * bb` or
 *       `toCall >= heroTotal * 0.50`): folds `< QQ / AKs` (`TT`, `JJ`, `AQo`, `AQs`, `AKo`) vs non-maniacs,
 *       and at `effBB >= 165` vs verified tight 5-bettors (`threeBet <= 0.055 || preflopRaise <= 0.13`)
 *       also folds `QQ` and `AKs` (continuing only with `KK+`).
 *  6. W6B Limp-Reraise (`raises === 2` Limper Back-3-Bet or Verified Limp-Trapper) Trap Defense:
 *     - When the 3-bettor limped earlier preflop and back-raised, or `limpers >= 1` and the 3-bettor has
 *       `tier !== 'prior' && preflopRaise <= 0.10 && vpip >= 0.28`, folds dominated offsuit broadways
 *       (`AQo`, `AJo`, `KQo`, `ATo`, `KJo`, `QJo`) unconditionally and folds non-`QQ+/AKs` hands whenever
 *       `callCost / effStack >= 0.10` (preserving IP `22-JJ` set-mines below `10%` effective stack).
 *  7. W6B Deep (`effBB >= 110`) & Tight-3-Bettor OOP 3-Bet Call Contraction (`raises === 2`, `!inPosition`):
 *     - Against verified tight 3-bettors (`tier !== 'prior' && threeBet <= 0.055`), folds dominated offsuit
 *       broadways (`AQo`, `AJo`, `KQo`, `ATo`, `KJo`) and weak suited hands (`< 87s` connectors/gappers,
 *       `< ATs` suited aces, `< KJs/QJs` suited broadways) when `callCost / effStack >= 0.065`.
 *     - At `effBB >= 110` OOP vs non-maniac IP 3-bettors (`!(tier !== 'prior' && threeBet >= 0.14)`),
 *       folds offsuit broadways below `AQo` (`AJo`, `KQo`, `ATo`, `KJo`, `QJo`) at `potOdds >= 0.22`
 *       and low connectors/gappers (`highRank <= 6`, e.g. `54s`, `64s`, `53s`) at `callCost / effStack >= 0.07`.
 *
 * Pure, deterministic, identity-blind: zero `Math.random()`, zero `fastRandom()`, zero `Date.now()`.
 */
import type { ActionType, Card, HorseDecision, SeatPlayer } from '../types.js';
import type { VariantInfo } from './HorseEval.js';
import { holdemDecisionTimestampOf } from './HorseHoldemSharedAggressorWidth.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import { peopleAverageOf } from './HorseOpponentPeopleAverages.js';
import { actsAfterOnLaterStreets, postedBlindSeatsOf } from './HorseSeatRoles.js';
import { isW4cOptionActive } from './HorseSmallProbeValueRaise.js';
import {
  decisionOpponentKnowledge,
  nlhFormatSharedExploitCountersOf,
} from './opponentKnowledge/decisionOpponentKnowledge.js';

/** Token-call protection ceiling (`potOdds <= 0.15`): standing calls at or below this price never fold. */
export const HOLDEM_PREFLOP_TOKEN_CALL_MAX_POT_ODDS = 0.15;
/** Shared-memory tight opener `preflopRaise` ceiling (`<= 14%`) vetoing light bluff 3-bets. */
export const HOLDEM_LIGHT_3BET_TIGHT_OPENER_MAX_PFR = 0.14;
/** Shared-memory calling-station minimum `vpip` (`>= 38%`) when paired with low postflop `foldToBet`. */
export const HOLDEM_LIGHT_3BET_STATION_MIN_VPIP = 0.38;
/** Shared-memory calling-station maximum `foldToBet` (`<= 40%`) vetoing light bluff 3-bets. */
export const HOLDEM_LIGHT_3BET_STATION_MAX_FOLD_TO_BET = 0.4;
/** Maximum call cost as a fraction of effective stack (`< 8%`) for IP suited-connector / pair implied-odds peel. */
export const HOLDEM_LIGHT_3BET_IP_IMPLIED_MAX_STACK_SHARE = 0.08;
/** Minimum OOP single-open size in big blinds (`>= 3.5x bb`) folding dominated offsuit hands. */
export const HOLDEM_OUTSIZED_OPEN_OOP_MIN_BB = 3.5;
/** Minimum IP single-open size in big blinds (`>= 6.0x bb`) closing the `> 6x bb` V72 cliff. */
export const HOLDEM_OUTSIZED_OPEN_IP_MIN_BB = 6.0;
/** Shared-memory nit opener `preflopRaise` ceiling (`< 12%`) folding dominated offsuit cold-calls at `>= 2.5x bb`. */
export const HOLDEM_NIT_OPENER_COLD_CALL_MAX_PFR = 0.12;
/** Minimum open size in big blinds (`>= 2.5x bb`) for nit-opener dominated offsuit cold-call folds. */
export const HOLDEM_NIT_OPENER_MIN_OPEN_BB = 2.5;
/** Verified maniac `preflopRaise` floor (`>= 45%`) above which dominated-offsuit big-open folds stand aside. */
export const HOLDEM_MANIAC_OPENER_MIN_PFR = 0.45;
/** Maximum pot odds (`<= 0.36`) for 2-handed NLH cash BTN opener 3-bet defense rescue. */
export const HOLDEM_HU_IP_3BET_DEFEND_MAX_POT_ODDS = 0.36;
/** Minimum effective stack in big blinds (`>= 25 bb`) for 2-handed NLH cash IP 3-bet call rescue. */
export const HOLDEM_HU_IP_3BET_DEFEND_MIN_EFF_BB = 25;
/** Verified tight 3-bettor ceiling (`< 7%`) blocking 2-handed IP 3-bet defense rescue. */
export const HOLDEM_HU_TIGHT_3BETTOR_MAX_RATE = 0.07;
/** Minimum 3-bet rate (`>= 9%`, prior or shared) required for 2-handed IP 3-bet defense rescue. */
export const HOLDEM_HU_DEFEND_MIN_3BET_RATE = 0.09;
/** Default 2-handed NLH cash 3-bet equilibrium prior when people table cell is lower or absent. */
export const HOLDEM_HU_DEFAULT_3BET_PRIOR = 0.12;
/** Default 6-max NLH cash VPIP fallback prior when people table cell is absent. */
export const HOLDEM_CASH_DEFAULT_VPIP_PRIOR = 0.35;
/** Default 6-max NLH cash PFR fallback prior when people table cell is absent. */
export const HOLDEM_CASH_DEFAULT_PFR_PRIOR = 0.16;
/** Default 6-max NLH cash postflop foldToBet fallback prior when people table cell is absent. */
export const HOLDEM_CASH_DEFAULT_FOLD_PRIOR = 0.44;
/** Default 6-max NLH cash 3-bet fallback prior when people table cell is absent. */
export const HOLDEM_CASH_DEFAULT_3BET_PRIOR = 0.07;
/** Maximum Hero preflop investment in big blinds (`<= 3.5x bb`) classifying a 4-bet call as cold. */
export const HOLDEM_COLD_4BET_MAX_INVESTED_BB = 3.5;
/** Verified hyper-maniac minimum `preflopRaise` (`>= 45%`) exempting cold 4-bet folds. */
export const HOLDEM_COLD_4BET_HYPER_MANIAC_MIN_PFR = 0.45;
/** Verified hyper-maniac minimum `threeBet` (`>= 18%`) exempting cold 4-bet folds. */
export const HOLDEM_COLD_4BET_HYPER_MANIAC_MIN_3BET = 0.18;
/** Minimum call cost share of effective stack (`>= 12%`) triggering OOP 3-bettor vs IP 4-bet contraction. */
export const HOLDEM_OOP_4BET_CALL_MIN_STACK_SHARE = 0.12;
/** Verified tight 4-bettor `threeBet` ceiling (`<= 5%`) folding `JJ` / `AQs` / `AKo` OOP vs IP 4-bet. */
export const HOLDEM_OOP_4BET_TIGHT_MAX_3BET = 0.05;
/** Verified tight 4-bettor `preflopRaise` ceiling (`<= 12%`) folding `JJ` / `AQs` / `AKo` OOP vs IP 4-bet. */
export const HOLDEM_OOP_4BET_TIGHT_MAX_PFR = 0.12;
/** Deep effective-stack threshold (`>= 135 bb`) folding `< QQ / AKs` to `>= 90bb` / `>= 50%` 5-bet jams. */
export const HOLDEM_DEEP_5BET_CALL_MIN_EFF_BB = 135;
/** Very-deep effective-stack threshold (`>= 165 bb`) folding `QQ` / `AKs` to verified-nit 5-bet jams. */
export const HOLDEM_NIT_DEEP_5BET_CALL_MIN_EFF_BB = 165;
/** Minimum total 5-bet wager in big blinds (`>= 90 bb`) triggering deep 5-bet call-off discipline. */
export const HOLDEM_DEEP_5BET_MIN_WAGER_BB = 90;
/** Minimum call share of Hero total stack (`>= 50%`) triggering deep 5-bet call-off discipline. */
export const HOLDEM_DEEP_5BET_MIN_HERO_STACK_SHARE = 0.5;
/** Verified maniac `threeBet` floor (`>= 16%`) exempting deep 5-bet folds when paired with `>= 35%` PFR. */
export const HOLDEM_DEEP_5BET_MANIAC_MIN_3BET = 0.16;
/** Verified maniac `preflopRaise` floor (`>= 35%`) exempting deep 5-bet folds when paired with `>= 16%` 3-bet. */
export const HOLDEM_DEEP_5BET_MANIAC_MIN_PFR = 0.35;
/** Verified tight `threeBet` ceiling (`<= 5.5%`) folding `QQ` / `AKs` to `165bb+` 5-bet jams. */
export const HOLDEM_DEEP_5BET_NIT_MAX_3BET = 0.055;
/** Verified tight `preflopRaise` ceiling (`<= 13%`) folding `QQ` / `AKs` to `165bb+` 5-bet jams. */
export const HOLDEM_DEEP_5BET_NIT_MAX_PFR = 0.13;
/** Verified limp-trapper `preflopRaise` ceiling (`<= 10%`) when `limpers >= 1` and `vpip >= 28%`. */
export const HOLDEM_LIMP_TRAPPER_MAX_PFR = 0.1;
/** Verified limp-trapper `vpip` floor (`>= 28%`) when `limpers >= 1` and `preflopRaise <= 10%`. */
export const HOLDEM_LIMP_TRAPPER_MIN_VPIP = 0.28;
/** Call cost share of effective stack (`>= 10%`) folding `< QQ / AKs` against limp-reraise traps. */
export const HOLDEM_LIMP_RERAISE_MIN_STACK_SHARE = 0.1;
/** Effective-stack threshold (`>= 100 bb`) preventing `AKo` / `QQ` 4-betting into limp-reraise traps. */
export const HOLDEM_LIMP_RERAISE_NO_4BET_MIN_EFF_BB = 100;
/** Verified tight 3-bettor `threeBet` ceiling (`<= 5.5%`) contracting OOP 3-bet calls. */
export const HOLDEM_OOP_3BET_TIGHT_MAX_RATE = 0.055;
/** Call cost share of effective stack (`>= 6.5%`) folding weak suited hands OOP vs tight 3-bettors. */
export const HOLDEM_OOP_3BET_TIGHT_WEAK_SUITED_MIN_STACK_SHARE = 0.065;
/** Deep effective-stack threshold (`>= 110 bb`) contracting OOP 3-bet calls vs non-maniac IP 3-bettors. */
export const HOLDEM_DEEP_OOP_3BET_MIN_EFF_BB = 110;
/** Verified maniac `threeBet` floor (`>= 14%`) exempting `110bb+` OOP 3-bet call contraction. */
export const HOLDEM_OOP_3BET_MANIAC_MIN_RATE = 0.14;
/** Minimum pot odds (`>= 0.22`) folding dominated offsuit broadways below `AQo` OOP at `110bb+`. */
export const HOLDEM_DEEP_OOP_3BET_OFFSUIT_MIN_POT_ODDS = 0.22;
/** Call cost share of effective stack (`>= 7%`) folding `<= 6`-high connectors/gappers OOP at `110bb+`. */
export const HOLDEM_DEEP_OOP_3BET_LOW_CONN_MIN_STACK_SHARE = 0.07;
/** Set-15/20 maximum call cost share of effective stack (`<= 6.5%`) for `22-77` OOP vs 3-bets. */
export const HOLDEM_OOP_3BET_SET_MINE_MAX_STACK_SHARE = 0.065;
/** Maximum call cost share of effective stack (`<= 5%`) for multiway (`callers >= 1`) raked cash SB flats. */
export const HOLDEM_SB_MULTIWAY_FLAT_MAX_STACK_SHARE = 0.05;

const RANK_VAL: Readonly<Record<string, number>> = Object.freeze({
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

const fin = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export interface NlhHoleInfo {
  readonly hi: number;
  readonly lo: number;
  readonly gap: number;
  readonly pair: boolean;
  readonly suited: boolean;
}

export function parseNlhHole(cards: readonly Card[] | null | undefined): NlhHoleInfo | null {
  if (!Array.isArray(cards) || cards.length !== 2) return null;
  const a = RANK_VAL[cards[0]?.rank ?? ''] ?? 0;
  const b = RANK_VAL[cards[1]?.rank ?? ''] ?? 0;
  if (a <= 0 || b <= 0) return null;
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return {
    hi,
    lo,
    gap: hi - lo,
    pair: a === b,
    suited: cards[0]!.suit === cards[1]!.suit,
  };
}

/**
 * Worst unplayable 2-card NLH offsuit trash (`highRank <= 9 && gap >= 3 && !suited`,
 * e.g. `72o`, `83o`, `92o`, `93o`, `96o`, `85o`, `74o`, `63o`, `52o`).
 */
export function isWorstUnplayableNlhOffsuitTrash(
  cards: readonly Card[] | null | undefined
): boolean {
  const h = parseNlhHole(cards);
  if (!h || h.pair || h.suited) return false;
  return h.hi <= 9 && h.gap >= 3;
}

export interface NlhVpipTrashWaitInput {
  readonly active?: boolean;
  readonly isOmaha?: boolean;
  readonly cards?: readonly Card[];
  /** Active non-folded players yet to act behind Hero preflop (`>= 1` = all non-BB seats `UTG..SB`). */
  readonly playersBehind?: number | null;
  /** Remaining floor cushion slack before dropping below the VPIP floor (`>= 2` = cushion; `<= 1` = cliff). */
  readonly nlhFloorCushionSlack?: number | null;
}

/**
 * Unplayable offsuit trash eligible to fold and wait on a VPIP-floor table/pool while Hero still has
 * `>= 2` hands of floor cushion (`UTG..SB`, `playersBehind >= 1`):
 *  - Any non-BB seat (`behind >= 1`): `isWorstUnplayableNlhOffsuitTrash` (`hi <= 9 && gap >= 3`, e.g.
 *    `72o, 83o, 92o, 93o, 95o`) and disconnected low-kicker offsuit trash (`T2o-T6o, J2o-J6o, Q2o-Q5o, K2o-K4o`).
 *  - Outside SB (`behind >= 2`, `UTG..BTN` incl. Lightning CO/MP): also `J7o, Q6o, K5o, T7o` (`gap >= 3`)
 *    and at `behind >= 3` (`UTG..CO`) `A2o-A4o`.
 */
export function isVpipCushionUnplayableNlhOffsuitTrash(
  cards: readonly Card[] | null | undefined,
  playersBehind: number
): boolean {
  if (isWorstUnplayableNlhOffsuitTrash(cards)) return true;
  const h = parseNlhHole(cards);
  if (!h || h.pair || h.suited) return false;
  if (
    h.gap >= 4 &&
    ((h.hi === 10 && h.lo <= 6) ||
      (h.hi === 11 && h.lo <= 6) ||
      (h.hi === 12 && h.lo <= 5) ||
      (h.hi === 13 && h.lo <= 4))
  ) {
    return true;
  }
  if (playersBehind >= 2) {
    if (h.hi === 10 && h.lo <= 6 && h.gap >= 3) return true;
    if (h.hi === 11 && h.lo <= 7 && h.gap >= 4) return true;
    if (h.hi === 12 && h.lo <= 6 && h.gap >= 5) return true;
    if (h.hi === 13 && h.lo <= 5 && h.gap >= 6) return true;
  }
  if (playersBehind >= 3 && h.hi === 14 && h.lo <= 4) {
    return true;
  }
  return false;
}

/**
 * True when Hero is in a non-BB seat (`UTG..SB`, `playersBehind >= 1`) in 2-card NLH with unplayable
 * offsuit disconnected trash and still holds `>= 2` slack units of floor cushion before dropping below
 * the VPIP floor. When within `1` unit (`nlhFloorCushionSlack < 2`), returns `false` so the Horse always
 * limps 100% in compliance with the VPIP-floor rule.
 */
export function vpipVoluntaryEarlyPositionNlhTrashWait(
  ctx?: NlhVpipTrashWaitInput | null
): boolean {
  if (!ctx || ctx.active !== true || ctx.isOmaha === true) return false;
  const behind = ctx.playersBehind;
  if (!fin(behind) || behind < 1) return false;
  if (!isVpipCushionUnplayableNlhOffsuitTrash(ctx.cards, behind)) return false;
  const cushion = ctx.nlhFloorCushionSlack;
  return fin(cushion) && cushion >= 2 - 1e-9;
}

/**
 * Trash offsuit iso-raise hands over limpers: uncoordinated offsuit non-pairs `< KTo`
 * with `gap >= 2` or `lo < 9` (e.g. `Q5o`, `J4o`, `T6o`, `95o`, `QTo`, `K7o`, `A5o`).
 * Preserves all pairs, all suited hands, `ATo+`, `KTo+`, and connected `QJo`/`JTo`/`T9o`.
 */
export function isTrashOffsuitIsoHand(h: NlhHoleInfo): boolean {
  if (h.pair || h.suited) return false;
  if (h.hi === 14 && h.lo >= 10) return false; // ATo, AJo, AQo, AKo
  if (h.hi === 13 && h.lo >= 10) return false; // KTo, KJo, KQo
  // Below KTo (including K9o-, A9o-, QTo, Q9o-, J9o-, T8o-, 98o-, etc.):
  return h.gap >= 2 || h.lo < 9;
}

/** Genuine top value iso-raise hands over limpers: `JJ+`, `AQ+`, `AJs+`, `KQs`. */
export function isTopValueIsoHand(h: NlhHoleInfo): boolean {
  if (h.pair && h.hi >= 11) return true; // JJ, QQ, KK, AA
  if (h.hi === 14 && h.lo >= 12) return true; // AQo, AQs, AKo, AKs
  if (h.suited && h.hi === 14 && h.lo >= 11) return true; // AJs
  if (h.suited && h.hi === 13 && h.lo === 12) return true; // KQs
  return false;
}

/** Early-position (`playersBehind >= 5`, `UTG/EP`) NLH cash iso-raise range: `77+, ATs+, KQs, AQo+`. */
export function isEpDisciplinedCashIsoHand(h: NlhHoleInfo): boolean {
  if (h.pair && h.hi >= 7) return true;
  if (h.suited && h.hi === 14 && h.lo >= 10) return true;
  if (h.suited && h.hi === 13 && h.lo === 12) return true;
  if (h.hi === 14 && h.lo >= 12) return true;
  return false;
}

/** Linear raked-cash Small Blind 3-bet-or-fold hands (`callers === 0`): `99+, AQo+, ATs+, KQs`. */
export function isRakedSbLinearThreeBetHand(h: NlhHoleInfo): boolean {
  if (h.pair && h.hi >= 9) return true;
  if (h.suited && h.hi === 14 && h.lo >= 10) return true;
  if (h.suited && h.hi === 13 && h.lo === 12) return true;
  if (h.hi === 14 && h.lo >= 12) return true;
  return false;
}

/** True for `QQ+` (`QQ`, `KK`, `AA`) and `AKo` / `AKs`. */
export function isQqPlusOrAk(h: NlhHoleInfo): boolean {
  if (h.pair && h.hi >= 12) return true;
  return h.hi === 14 && h.lo === 13;
}

/** Low suited trash and weak Kx/Qx suited rags folded in raked cash BB facing `>= 3.6x` single opens. */
function isRakedBbWeakSuitedVsSizedOpen(h: NlhHoleInfo): boolean {
  if (!h.suited || h.pair || h.hi === 14) return false;
  if ((h.hi === 13 || h.hi === 12) && h.lo <= 6) return true; // K2s-K6s, Q2s-Q6s
  if (h.hi <= 11 && h.gap >= 3 && h.lo <= 5) return true; // 84s, 73s, 95s, J5s, T5s
  if (h.hi <= 8 && h.gap >= 2 && h.lo <= 4) return true; // 62s, 63s, 74s, 52s
  return false;
}

/** Deterministic midpoint OOP cash 3-bet raise-to target (0 PRNG draws, card-blind). */
function deterministicCashOopThreeBetTo(
  openTo: number,
  unit: number,
  depthBB: number,
  callers: number,
  chipUnit: number
): number {
  const short = depthBB <= 40;
  const deep = depthBB > 150 ? 0.5 : 0;
  const baseLo = short ? 3.2 : 4.0;
  const baseHi = short ? 3.8 : 4.5;
  const floorBB = short ? 8 : 10;
  const lo = Math.max((baseLo + deep) * openTo, floorBB * unit);
  const hi = Math.max((baseHi + deep) * openTo, lo + 0.5 * unit);
  const mid = 0.5 * (lo + hi) + Math.max(0, Math.floor(callers)) * openTo;
  return roundToUnit(Math.max(lo, mid), chipUnit);
}

/** Value 3-bet hands untouched by light-3-bet / bluff-squeeze vetoes: `TT+`, `AJs+`, `AQo+`. */
export function isValueThreeBetHand(h: NlhHoleInfo): boolean {
  if (h.pair && h.hi >= 10) return true; // TT+
  if (h.suited && h.hi === 14 && h.lo >= 11) return true; // AJs, AQs, AKs
  if (h.hi === 14 && h.lo >= 12) return true; // AQo, AKo
  return false;
}

/**
 * Offsuit hands or weak-suited gappers/rags that bleed EV when OOP squeezing vs EP/MP open + caller(s):
 * catches offsuit hands below `AQo` and suited gappers/low-rags (`9dQd` / `Q9s`, `J8s`, `86s`, `K9s`, etc.),
 * while sparing clean suited broadway connectors (`KQs`, `QJs`, `JTs`), `ATs`, and connected `T9s`/`98s`/`87s`/`76s`/`65s`.
 */
export function isOffsuitOrWeakSuitedOopSqueezeHand(h: NlhHoleInfo): boolean {
  if (h.pair) return false;
  if (!h.suited) return true;
  if (h.hi === 14 && h.lo >= 10) return false; // ATs+
  if (h.gap === 1 && h.lo >= 5) return false; // 65s..KQs suited connectors
  return h.gap >= 2 || h.hi <= 9;
}

/** Pocket pairs (`22+`) or clean suited connectors (`54s+`) eligible for `< 8%` effective-stack IP implied-odds peel. */
export function isIpImpliedOddsPeelHand(h: NlhHoleInfo): boolean {
  if (h.pair) return true;
  return h.suited && h.gap === 1 && h.lo >= 4;
}

/**
 * Playable Big-Blind defenders converted from a vetoed light 3-bet / squeeze into `call` (never `fold`)
 * when `potOdds <= 0.28` (`openSizeBb <= 4.5`, `#64170407` `54s`, `#64169562` `KQo`, `#64166864` `AJo`):
 * any pocket pair `22+`, suited connector/1-gapper `54s+`/`64s+`, suited Ace `A2s+`, suited King `K2s+`,
 * suited `QTs+`/`JTs`, and offsuit broadways `AJo+`, `KQo`, `KJo`, `QJo`.
 */
export function isPlayableBbVetoedSqueezeDefendHand(h: NlhHoleInfo): boolean {
  if (h.pair) return true;
  if (h.suited) {
    if (h.hi === 14 || h.hi === 13) return true;
    if (h.hi >= 11 && h.lo >= 10) return true; // QTs+, JTs
    if (h.gap === 1 && h.lo >= 4) return true; // 54s+
    if (h.gap === 2 && h.lo >= 4) return true; // 64s+
    return false;
  }
  if (h.hi === 14 && h.lo >= 11) return true; // AJo+
  if (h.hi === 13 && h.lo >= 11) return true; // KQo, KJo
  if (h.hi === 12 && h.lo === 11) return true; // QJo
  return false;
}

/**
 * Sticky-limper MP/LJ/HJ (`playersBehind >= 3`) iso-raise floor (`66+, A9s+, KTs+, QTs+, JTs, ATo+, KQo`):
 * prevents iso-raising `22-55`, `54s`, `K6s`, `T9s` with 3+ players behind into a loose-passive limp-caller.
 */
export function isStickyLimperMpIsoHand(h: NlhHoleInfo): boolean {
  if (h.pair) return h.hi >= 6;
  if (h.suited) {
    if (h.hi === 14) return h.lo >= 9; // A9s+
    if (h.hi === 13 || h.hi === 12) return h.lo >= 10; // KTs+, QTs+
    return h.hi === 11 && h.lo === 10; // JTs
  }
  if (h.hi === 14) return h.lo >= 10; // ATo+
  return h.hi === 13 && h.lo === 12; // KQo
}

/**
 * Dominated offsuit non-premium broadways/aces (`KJo`, `QJo`, `JTo`, `ATo`, `A9o`, `KTo`, `QTo`, and weaker
 * offsuit hands) that suffer severe reverse implied odds cold-calling outsized `>= 4.5x-12x` opens or `< 12%` PFR nits.
 * Spares all pocket pairs, all suited hands, and `AKo` / `AQo` / `AJo` / `KQo`.
 */
export function isDominatedOffsuitVsBigOrNitOpen(h: NlhHoleInfo): boolean {
  if (h.pair || h.suited) return false;
  if (h.hi === 14 && h.lo >= 11) return false; // AKo, AQo, AJo
  if (h.hi === 13 && h.lo === 12) return false; // KQo
  return true;
}

/**
 * Playable 2-handed (HU) IP 3-bet defense holdings (`effectiveStackBB >= 25`, `potOdds <= 0.36`):
 * suited broadways (`ATs+`, `KTs+`, `QTs+`, `JTs`), suited aces (`A2s+`), pocket pairs `55+`,
 * and suited connectors `76s+`.
 */
export function isPlayableHuIpThreeBetDefendHand(h: NlhHoleInfo): boolean {
  if (h.pair && h.hi >= 5) return true;
  if (!h.suited) return false;
  if (h.hi === 14) return true; // A2s..AKs
  if (h.hi >= 10 && h.lo >= 10) return true; // suited broadways
  if (h.gap === 1 && h.lo >= 6) return true; // 76s..KQs
  return false;
}

/** True for `QQ+` (`QQ`, `KK`, `AA`) and `AKs`. */
export function isQqPlusOrAks(h: NlhHoleInfo): boolean {
  if (h.pair && h.hi >= 12) return true;
  return h.suited && h.hi === 14 && h.lo === 13;
}

/** True for `JJ+` (`JJ`, `QQ`, `KK`, `AA`) and `AKo` / `AKs`. */
export function isJjPlusOrAk(h: NlhHoleInfo): boolean {
  if (h.pair && h.hi >= 11) return true;
  return h.hi === 14 && h.lo === 13;
}

/**
 * Weak single-open cold-call hands folded in 3+-handed Small Blind (`#63933996` `5d 6c`) and
 * multiway non-BB spots (`callers >= 1`): offsuit hands below `AQo` and non-ace suited gappers /
 * low suited rags (`gap >= 2` below broadway, or `lo < 5`). Spares all pocket pairs `22+`,
 * `AQo+`, suited Aces `A2s+`, suited broadways `JTs+`, and clean suited connectors `65s+`.
 */
export function isWeakSbOrMultiwayNonBbColdCallHand(h: NlhHoleInfo): boolean {
  if (h.pair) return false;
  if (!h.suited) return !(h.hi === 14 && h.lo >= 12);
  if (h.hi === 14) return false;
  if (h.hi >= 10 && h.lo >= 10) return false;
  return h.gap >= 2 || h.lo < 5;
}

/** Minimum open size in big blinds (`>= 40 bb`) classifying an open-shove / massive preflop open (`#63935595`). */
export const HOLDEM_MASSIVE_OPEN_MIN_BB = 40;
/** Effective risk depth in big blinds (`>= 65 bb`) requiring `QQ+, AKs` against a `>= 40bb` massive open. */
export const HOLDEM_MASSIVE_OPEN_DEEP_MIN_BB = 65;
/** Minimum `preflopRaise` (`>= 30%`, paired with `vpip >= 50%`) exempting massive-open folds vs a maniac. */
export const HOLDEM_MASSIVE_OPEN_MANIAC_MIN_PFR = 0.3;
/** Minimum `vpip` (`>= 50%`, paired with `pfr >= 30%`) exempting massive-open folds vs a maniac. */
export const HOLDEM_MASSIVE_OPEN_MANIAC_MIN_VPIP = 0.5;
/** Minimum `threeBet` (`>= 13%`, non-`prior`) required on the 4-bettor to 5-bet jam `< KK+` deep or vs cold-4-bet. */
export const HOLDEM_5BET_JAM_WIDE_4BETTOR_MIN_3BET = 0.13;
/** Minimum `threeBet` (`>= 12%`, non-`prior`) required inside `isLooseManiacFourBettor`. */
export const HOLDEM_LOOSE_4BETTOR_MIN_3BET = 0.12;
/** Lower effective-stack bound (`>= 100 bb`) for downgrading `QQ` / `AKs` HU IP 5-bet jams to a 4-bet flat-call. */
export const HOLDEM_HU_IP_4BET_FLAT_MIN_EFF_BB = 100;
/** Maximum pot odds (`<= 0.28`) for downgrading `QQ` / `AKs` HU IP 5-bet jams (`100-165bb`) to `call`. */
export const HOLDEM_HU_IP_4BET_FLAT_MAX_POT_ODDS = 0.28;

/** True for `KK+` (`KK`, `AA`). */
export function isTopPremiumKkPlus(h: NlhHoleInfo): boolean {
  return h.pair && h.hi >= 13;
}

/**
 * Dominated offsuit broadways and weaker offsuit non-pairs below `AKo`
 * (`AQo`, `AJo`, `KQo`, `ATo`, `KJo`, `QJo`, and weaker offsuit hands).
 */
export function isDominatedOffsuitBroadwayOrWeaker(h: NlhHoleInfo): boolean {
  if (h.pair || h.suited) return false;
  return !(h.hi === 14 && h.lo === 13);
}

/**
 * Easily-dominated offsuit broadways and weaker offsuit non-pairs below `AQo`
 * (`AJo`, `KQo`, `ATo`, `KJo`, `QJo`, and weaker offsuit hands; spares `AKo` and `AQo`).
 */
export function isOffsuitBelowAqo(h: NlhHoleInfo): boolean {
  if (h.pair || h.suited) return false;
  return !(h.hi === 14 && h.lo >= 12);
}

/**
 * Hands folded by an OOP 3-bettor facing an IP 4-bet (`callCost / effStack >= 0.12`)
 * against any non-hyper-maniac: offsuit below `AKo` (`AQo`, etc.), pairs `<= TT` (`TT`, `99`, ...),
 * suited aces `<= AJs`, and non-ace suited hands `<= KQs`. Spares `JJ+`, `AQs+`, and `AKo`.
 */
export function isOopFourBetAlwaysFoldHand(h: NlhHoleInfo): boolean {
  if (h.pair) return h.hi <= 10; // TT, 99..22 fold; JJ+ kept
  if (!h.suited) return !(h.hi === 14 && h.lo === 13); // AQo and below fold; AKo kept
  if (h.hi === 14) return h.lo <= 11; // AJs and below fold; AQs, AKs kept
  return true; // KQs and all lower non-ace suited hands fold
}

/**
 * Weak suited hands folded OOP facing a verified `<= 5.5%` tight 3-bettor when
 * `callCost / effStack >= 0.065`: `< 87s` suited connectors and suited gappers,
 * suited aces below `ATs` (`A2s-A9s`), and weak `Kxs`/`Qxs` below `KJs`/`QJs`.
 * Spares all pocket pairs, `ATs+`, `KJs+`, `QJs`, and clean connectors `87s`..`JTs`.
 */
export function isWeakSuitedVsTightThreeBetOop(h: NlhHoleInfo): boolean {
  if (!h.suited || h.pair) return false;
  if (h.hi === 14) return h.lo < 10; // A9s..A2s fold; ATs+ kept
  if (h.hi === 13) return h.lo < 11; // KTs..K2s fold; KJs, KQs kept
  if (h.hi === 12) return h.lo < 11; // QTs..Q2s fold; QJs kept
  if (h.gap === 1 && h.lo >= 7) return false; // JTs, T9s, 98s, 87s kept
  return true; // < 87s suited connectors (76s..32s) and suited gappers fold
}

/**
 * Low connectors/gappers (`highRank <= 6`, non-pair, e.g. `54s` / `4s5s`, `64s`, `53s`, `65s`)
 * with poor OOP implied-odds realization in `110bb+` 3-bet pots at `callCost / effStack >= 0.07`.
 */
export function isLowConnectorOrGapperOop(h: NlhHoleInfo): boolean {
  return !h.pair && h.hi <= 6;
}

function roundToUnit(value: number, chipUnit: number): number {
  return chipUnit === 1 ? Math.round(value) : Math.round(value * 100) / 100;
}

interface ParsedPreflopHistory {
  readonly raises: number;
  readonly limpers: number;
  readonly callers: number;
  readonly openCallers: number;
  readonly limperSeatList: readonly number[];
  readonly firstRaiserSeat: number;
  readonly secondRaiserSeat: number;
  readonly thirdRaiserSeat: number;
  readonly lastRaiserSeat: number;
  readonly lastRaiserLimped: boolean;
  readonly heroRaised: boolean;
  readonly heroLastRaiseAmount: number;
  readonly heroCalled: boolean;
}

function parsePreflopHistory(
  gs: HorseGameStateV2,
  heroSeat: number,
  openBaseLevel: number
): ParsedPreflopHistory {
  let level = openBaseLevel;
  let raises = 0;
  let limpers = 0;
  let callers = 0;
  let openCallers = 0;
  let firstRaiserSeat = -1;
  let secondRaiserSeat = -1;
  let thirdRaiserSeat = -1;
  let lastRaiserSeat = -1;
  let heroRaised = false;
  let heroLastRaiseAmount = 0;
  let heroCalled = false;
  const limperSeats = new Set<number>();

  for (const a of gs.actionHistory ?? []) {
    if (a.stage !== 'preflop') continue;
    const act = String(a.action);
    const amt = fin(a.amount) ? a.amount : 0;
    const isRaise =
      act === 'raise' ||
      act === 'bet' ||
      (act === 'all_in' && (amt > level + 0.005 || a.isFullRaise === true));
    if (isRaise) {
      raises++;
      if (amt > level) level = amt;
      callers = 0;
      if (firstRaiserSeat < 0) firstRaiserSeat = a.seat;
      if (raises === 2 && secondRaiserSeat < 0) secondRaiserSeat = a.seat;
      if (raises === 3 && thirdRaiserSeat < 0) thirdRaiserSeat = a.seat;
      lastRaiserSeat = a.seat;
      if (a.seat === heroSeat) {
        heroRaised = true;
        if (amt > 0) heroLastRaiseAmount = amt;
      }
    } else if (act === 'call' || (act === 'all_in' && a.isFullRaise === false)) {
      if (raises === 0) {
        limpers++;
        limperSeats.add(a.seat);
      } else {
        callers++;
        if (raises === 1) openCallers++;
      }
      if (a.seat === heroSeat) heroCalled = true;
    }
  }

  return {
    raises,
    limpers,
    callers,
    openCallers,
    limperSeatList: [...limperSeats],
    firstRaiserSeat,
    secondRaiserSeat,
    thirdRaiserSeat,
    lastRaiserSeat,
    lastRaiserLimped: lastRaiserSeat >= 0 && limperSeats.has(lastRaiserSeat),
    heroRaised,
    heroLastRaiseAmount,
    heroCalled,
  };
}

function seatTopologyOf(
  gs: HorseGameStateV2,
  heroSeat: number
): {
  readonly dealtSeats: readonly number[];
  readonly isSmallBlind: boolean;
  readonly isBigBlind: boolean;
  readonly playersBehindOf: (seat: number) => number | null;
  readonly isHeroInPositionVs: (oppSeat: number) => boolean;
} {
  const players = gs.players ?? [];
  const dealtSet =
    Array.isArray(gs.dealtSeatIds) && gs.dealtSeatIds.length >= 2 ? new Set(gs.dealtSeatIds) : null;
  const dealtSeats = players
    .filter((p) =>
      dealtSet ? dealtSet.has(p.seat) || p.seat === heroSeat : !p.is_sitting_out || p.is_all_in
    )
    .map((p) => p.seat)
    .sort((a, b) => a - b);

  const roleState = {
    dealerSeat: gs.dealerSeat,
    dealtSeatIds: dealtSeats,
    players,
    blindSeats: gs.blindSeats,
  };
  const blinds = postedBlindSeatsOf(roleState, dealtSeats);

  const isHeroInPositionVs = (oppSeat: number): boolean =>
    actsAfterOnLaterStreets(roleState, heroSeat, oppSeat);

  const playersBehindOf = (seat: number): number | null => {
    const n = dealtSeats.length;
    if (n < 2 || !dealtSeats.includes(seat) || gs.dealerSeat === undefined) return null;
    if (n === 2) {
      const other = dealtSeats.find((s) => s !== seat);
      return other !== undefined && actsAfterOnLaterStreets(roleState, seat, other) ? 1 : 0;
    }
    if (blinds) {
      if (seat === blinds.bigBlind) return 0;
      if (blinds.smallBlind !== null && seat === blinds.smallBlind) return 1;
    }
    let afterPostflop = 0;
    for (const s of dealtSeats) {
      if (s !== seat && actsAfterOnLaterStreets(roleState, s, seat)) {
        afterPostflop++;
      }
    }
    return afterPostflop + 2;
  };

  const isSmallBlind = dealtSeats.length >= 3 && blinds !== null && blinds.smallBlind === heroSeat;
  const isBigBlind = blinds !== null && blinds.bigBlind === heroSeat;

  return { dealtSeats, isSmallBlind, isBigBlind, playersBehindOf, isHeroInPositionVs };
}

function decisionWithoutAmount(
  base: HorseDecision,
  action: 'fold' | 'check' | 'all_in'
): HorseDecision {
  const next: HorseDecision = { ...base, action };
  delete next.amount;
  return next;
}

/**
 * Applies W5D NLH cash preflop iso-raise, light-3-bet/squeeze, outsized-open/nit-opener cold-call,
 * and 2-handed IP 3-bet defense discipline.
 */
export function applyHoldemPreflopCashDiscipline(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts: HorseDecideOpts,
  hasOpponentReadPricedExit: boolean,
  legalize: (d: HorseDecision) => HorseDecision
): HorseDecision {
  if (!isW4cOptionActive(opts)) return decision;
  if (gs.stage !== 'preflop') return decision;

  const variant = String(gs.gameVariant ?? 'nlh').toLowerCase();
  if (
    variant !== 'nlh' ||
    vi.isOmaha ||
    vi.isShortDeck ||
    vi.isFixedLimit ||
    vi.isPotLimit ||
    gs.bettingStructure === 'fixed_limit' ||
    gs.bettingStructure === 'pot_limit'
  ) {
    return decision;
  }

  const isTournament =
    gs.gameMode === 'tournament' ||
    gs.tournament != null ||
    String(gs.format ?? '').toLowerCase() === 'mtt';
  if (
    isTournament ||
    gs.allInOrFold === true ||
    gs.bombPot === true ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0
  ) {
    return decision;
  }

  const hole = parseNlhHole(player.cards);
  if (!hole) return decision;

  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 0;
  if (!(bb > 0)) return decision;

  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const heroStack = fin(player.stack) ? Math.max(0, player.stack) : 0;
  const heroTotal = heroBet + heroStack;
  const currentBet = fin(gs.currentBet) ? Math.max(0, gs.currentBet) : 0;
  const toCall = fin(gs.toCall) ? Math.max(0, gs.toCall) : Math.max(0, currentBet - heroBet);
  const pot = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
  const callAmt = Math.min(toCall, heroStack);
  const potOdds = callAmt > 0 ? callAmt / Math.max(callAmt + 1e-6, pot + callAmt) : 0;

  // Strict tiny-bet census invariant: never fold a standing call or calling all-in at potOdds <= 0.15.
  const isCallingAllIn = decision.action === 'all_in' && heroStack <= toCall + 0.005;
  if (
    (decision.action === 'call' || isCallingAllIn) &&
    potOdds <= HOLDEM_PREFLOP_TOKEN_CALL_MAX_POT_ODDS + 1e-9
  ) {
    return decision;
  }

  const straddleUnit =
    gs.straddleActive === true && currentBet > bb * 1.05 && currentBet <= bb * 2.5
      ? currentBet
      : bb;
  const hist = parsePreflopHistory(gs, player.seat, straddleUnit);
  const topo = seatTopologyOf(gs, player.seat);
  const chipUnit = gs.chipUnit === 1 ? 1 : 0.01;
  const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
  const canAction = (a: ActionType): boolean => legal === null || legal.includes(a);
  const atMs = holdemDecisionTimestampOf(gs.actionHistory, opts.decisionTimeMs);

  // ── 1. DEFECT A: NLH Cash Iso-Raise Over Limpers (raises === 0 && limpers >= 1) ──
  if (hist.raises === 0 && hist.limpers >= 1) {
    if (hasOpponentReadPricedExit) return decision;
    const isRaising =
      decision.action === 'raise' ||
      (decision.action === 'all_in' && heroTotal > currentBet + 0.005);
    if (isRaising) {
      const heroBehind = topo.playersBehindOf(player.seat);
      const sizeBucketIso =
        topo.dealtSeats.length <= 2 ? 'hu' : topo.dealtSeats.length <= 4 ? 'short' : 'full';
      const vpipPriorIso =
        peopleAverageOf('nlh', 'cash', sizeBucketIso, 'vpip') ?? HOLDEM_CASH_DEFAULT_VPIP_PRIOR;
      const pfrPriorIso =
        peopleAverageOf('nlh', 'cash', sizeBucketIso, 'pfr') ?? HOLDEM_CASH_DEFAULT_PFR_PRIOR;

      let hasStickyLoosePassiveLimper = false;
      if (opts.mind !== false) {
        for (const lSeat of hist.limperSeatList) {
          const limper = (gs.players ?? []).find((p) => p.seat === lSeat && !p.is_folded);
          if (!limper?.user_id) continue;
          const lVpip = decisionOpponentKnowledge(limper.user_id, 'holdem.cash.vpip', {
            prior: vpipPriorIso,
            atMs,
          });
          const lPfr = decisionOpponentKnowledge(limper.user_id, 'holdem.cash.preflopRaise', {
            prior: pfrPriorIso,
            atMs,
          });
          if (
            lVpip !== null &&
            lVpip.tier !== 'prior' &&
            lVpip.p >= 0.25 &&
            lVpip.p - (lPfr !== null ? lPfr.p : pfrPriorIso) >= 0.18
          ) {
            hasStickyLoosePassiveLimper = true;
            break;
          }
        }
      }

      // Single-limp late-position (BTN = 2 behind, CO = 3 behind) IP isolation allowance (#64165163 BTN A8o, #64166131 BTN A7o):
      const isLateIpSingleLimpAxKxIso =
        hist.limpers === 1 &&
        !hole.pair &&
        !hole.suited &&
        ((heroBehind === 2 &&
          ((hole.hi === 14 && hole.lo >= 7) || (hole.hi === 13 && hole.lo === 9))) ||
          (heroBehind === 3 &&
            !hasStickyLoosePassiveLimper &&
            ((hole.hi === 14 && hole.lo >= 8) || (hole.hi === 13 && hole.lo === 9))));

      const violatesEpIsoDiscipline =
        heroBehind !== null && heroBehind >= 5 && !isEpDisciplinedCashIsoHand(hole);
      const violatesStickyLimperMpIsoFloor =
        hasStickyLoosePassiveLimper &&
        heroBehind !== null &&
        heroBehind >= 3 &&
        !isStickyLimperMpIsoHand(hole);

      // A1. Ban trash offsuit iso-raises (< KTo offsuit non-pair with gap >= 2 or lo < 9, except single-limp BTN/CO A7o-A9o/K9o),
      // tighten UTG/EP (playersBehind >= 5) cash iso-raises to 77+, ATs+, KQs, AQo+,
      // and require 66+, A9s+, KTs+, QTs+, JTs, ATo+, KQo from MP/LJ/HJ (playersBehind >= 3) vs verified sticky limpers:
      if (
        (!isLateIpSingleLimpAxKxIso && isTrashOffsuitIsoHand(hole)) ||
        violatesEpIsoDiscipline ||
        violatesStickyLimperMpIsoFloor
      ) {
        if (toCall <= 0.005 && canAction('check')) {
          return legalize(decisionWithoutAmount(decision, 'check'));
        }
        if (toCall > 0.005 && canAction('fold')) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
      }
      // A2. Upsize undersized top-value (and EP disciplined) iso-raises to (4 + min(3, limpers)) * bb:
      if (
        decision.action === 'raise' &&
        fin(decision.amount) &&
        (isTopValueIsoHand(hole) ||
          (heroBehind !== null && heroBehind >= 5 && isEpDisciplinedCashIsoHand(hole)))
      ) {
        const cappedLimpers = Math.min(3, hist.limpers);
        const minGoodIso = (3.5 + hist.limpers) * straddleUnit;
        if (decision.amount < minGoodIso - 1e-6) {
          const minTo = fin(gs.minRaiseTo) ? gs.minRaiseTo : currentBet + straddleUnit;
          const maxTo = fin(gs.maxRaiseTo) ? Math.min(gs.maxRaiseTo, heroTotal) : heroTotal;
          const target = Math.min(
            maxTo,
            Math.max(minTo, roundToUnit((4 + cappedLimpers) * straddleUnit, chipUnit))
          );
          if (target > decision.amount + 0.005) {
            if (target >= heroTotal - 0.005 && canAction('all_in')) {
              return legalize(decisionWithoutAmount(decision, 'all_in'));
            }
            if (canAction('raise')) {
              return legalize({ ...decision, action: 'raise', amount: target });
            }
          }
        }
      }
    }
    return decision;
  }

  // ── 2. DEFECT B & C1: Facing a Single Open (raises === 1) ───────────────────────
  if (hist.raises === 1 && hist.lastRaiserSeat >= 0 && hist.lastRaiserSeat !== player.seat) {
    const opener = (gs.players ?? []).find((p) => p.seat === hist.lastRaiserSeat && !p.is_folded);
    const inPosition = topo.isHeroInPositionVs(hist.lastRaiserSeat);
    const openerBehind = topo.playersBehindOf(hist.lastRaiserSeat);
    const openerIsEpOrMp = openerBehind !== null && openerBehind >= 4;
    const sizeBucket =
      topo.dealtSeats.length <= 2 ? 'hu' : topo.dealtSeats.length <= 4 ? 'short' : 'full';

    const vpipPrior =
      peopleAverageOf('nlh', 'cash', sizeBucket, 'vpip') ?? HOLDEM_CASH_DEFAULT_VPIP_PRIOR;
    const pfrPrior =
      peopleAverageOf('nlh', 'cash', sizeBucket, 'pfr') ?? HOLDEM_CASH_DEFAULT_PFR_PRIOR;
    const foldPrior =
      peopleAverageOf('nlh', 'cash', sizeBucket, 'foldToBet') ?? HOLDEM_CASH_DEFAULT_FOLD_PRIOR;

    const openerId = opts.mind !== false && opener?.user_id ? opener.user_id : null;
    const vpipRead = openerId
      ? decisionOpponentKnowledge(openerId, 'holdem.cash.vpip', { prior: vpipPrior, atMs })
      : null;
    const pfrRead = openerId
      ? decisionOpponentKnowledge(openerId, 'holdem.cash.preflopRaise', { prior: pfrPrior, atMs })
      : null;
    const foldRead = openerId
      ? decisionOpponentKnowledge(openerId, 'holdem.cash.foldToBet', { prior: foldPrior, atMs })
      : null;

    const villainTotal = opener
      ? (fin(opener.stack) ? Math.max(0, opener.stack) : 0) +
        (fin(opener.bet) ? Math.max(0, opener.bet) : currentBet)
      : heroTotal;
    const effectiveStack = Math.min(heroTotal, villainTotal);
    const openSizeBb = currentBet / straddleUnit;
    const effectiveOpenDepthBb = Math.min(currentBet, heroTotal) / straddleUnit;

    // ── W8D Fix 2c: >= 40bb Open-Shove / Massive-Open Discipline (#63935595 99 vs 103bb open-shove) ──
    if (
      !hist.heroRaised &&
      openSizeBb >= HOLDEM_MASSIVE_OPEN_MIN_BB - 1e-6 &&
      decision.action !== 'fold' &&
      toCall > 0.005 &&
      potOdds > HOLDEM_PREFLOP_TOKEN_CALL_MAX_POT_ODDS + 1e-9 &&
      canAction('fold')
    ) {
      const isVerifiedOpenShoveManiac =
        pfrRead !== null &&
        pfrRead.tier !== 'prior' &&
        pfrRead.p >= HOLDEM_MASSIVE_OPEN_MANIAC_MIN_PFR &&
        vpipRead !== null &&
        vpipRead.tier !== 'prior' &&
        vpipRead.p >= HOLDEM_MASSIVE_OPEN_MANIAC_MIN_VPIP;

      if (!isVerifiedOpenShoveManiac) {
        const meetsDeepMassiveOpenBar =
          effectiveOpenDepthBb >= HOLDEM_MASSIVE_OPEN_DEEP_MIN_BB - 1e-6
            ? isQqPlusOrAks(hole)
            : isJjPlusOrAk(hole);
        if (!meetsDeepMassiveOpenBar) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
      }
    }

    const isRakedCash = !(fin(gs.ante) && gs.ante > 0);
    // Preserve opponent-read-priced exits everywhere except >= 40bb massive-open discipline above
    // and raked 3+-handed Cash SB single-open 3-bet-or-fold below (#64165065 SB A8s, #64166432 SB A3s).
    if (
      hasOpponentReadPricedExit &&
      !(
        decision.action === 'call' &&
        !hist.heroRaised &&
        topo.isSmallBlind &&
        topo.dealtSeats.length >= 3 &&
        isRakedCash &&
        hist.callers === 0
      )
    ) {
      return decision;
    }

    const openerFormatCounters =
      openerId !== null ? nlhFormatSharedExploitCountersOf(openerId, 'cash') : undefined;
    const openerF3bOpps = openerFormatCounters?.foldTo3BetOpp ?? 0;
    const openerShrunkF3b =
      openerF3bOpps > 0 ? openerFormatCounters!.foldTo3Bet / openerF3bOpps : null;
    const openerEstRawF3b =
      openerShrunkF3b !== null && openerF3bOpps >= 3
        ? Math.max(0, (openerShrunkF3b * (openerF3bOpps + 12) - 12 * 0.55) / openerF3bOpps)
        : null;
    const openerRfiOpps = openerFormatCounters?.rfiOpp ?? 0;
    const openerShrunkRfi = openerRfiOpps > 0 ? openerFormatCounters!.rfi / openerRfiOpps : null;
    const openerEstRawRfi =
      openerShrunkRfi !== null && openerRfiOpps >= 6
        ? Math.max(
            0,
            (openerShrunkRfi * (openerRfiOpps + 12) - 12 * Math.min(0.6, pfrPrior * 1.15)) /
              openerRfiOpps
          )
        : null;

    // ── NLH-B2: Block AJo / < AQo offsuit 3-bets vs UTG..UTG+2 (openerBehind >= 6)
    // and dominated offsuit (< AJo/KQo) OOP 3-bets vs >= 3.5x raked cash opens ──
    if (
      decision.action === 'raise' &&
      !hist.heroRaised &&
      ((openerBehind !== null && openerBehind >= 6 && isOffsuitBelowAqo(hole)) ||
        (!inPosition &&
          openSizeBb >= HOLDEM_OUTSIZED_OPEN_OOP_MIN_BB - 1e-6 &&
          isDominatedOffsuitVsBigOrNitOpen(hole)))
    ) {
      const isLimpTrapValueEp =
        decision.preflopAuthority?.events.some((e) => e.branch === 'v87_ep_limp_reraise_value') ===
        true;
      const isVerifiedManiacEp =
        pfrRead !== null && pfrRead.tier !== 'prior' && pfrRead.p >= HOLDEM_MANIAC_OPENER_MIN_PFR;
      if (!isLimpTrapValueEp && !isVerifiedManiacEp) {
        if (
          topo.isBigBlind &&
          potOdds <= 0.28 + 1e-9 &&
          openSizeBb <= 4.5 + 1e-6 &&
          heroStack > toCall + 0.005 &&
          isPlayableBbVetoedSqueezeDefendHand(hole) &&
          canAction('call')
        ) {
          return legalize({
            ...decision,
            action: 'call',
            amount: roundToUnit(callAmt, chipUnit),
          });
        }
        if (toCall > 0.005 && canAction('fold')) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
        if (toCall <= 0.005 && canAction('check')) {
          return legalize(decisionWithoutAmount(decision, 'check'));
        }
      }
    }

    // ── DEFECT B: Light 3-Bet & OOP Squeeze Veto (non-premium below TT / AJs / AQo) ──
    if (decision.action === 'raise' && !hist.heroRaised && !isValueThreeBetHand(hole)) {
      const isLimpTrapValue =
        decision.preflopAuthority?.events.some((e) => e.branch === 'v87_ep_limp_reraise_value') ===
        true;
      if (!isLimpTrapValue) {
        const proposedRaiseTo = fin(decision.amount) ? decision.amount : currentBet * 3;
        const isOopHighStackCommitLightThreeBet =
          !inPosition &&
          !isRakedSbLinearThreeBetHand(hole) &&
          effectiveStack > 0 &&
          proposedRaiseTo / effectiveStack >= 0.24 - 1e-9;
        const isLowFoldToThreeBetOpener =
          !inPosition &&
          !isRakedSbLinearThreeBetHand(hole) &&
          openerEstRawF3b !== null &&
          openerEstRawF3b <= 0.25 + 1e-9;
        const isMultiwayFourPlusPot = hist.callers >= 2;
        const isOopSqueezeVsEpMp =
          !inPosition &&
          hist.callers >= 1 &&
          openerIsEpOrMp &&
          isOffsuitOrWeakSuitedOopSqueezeHand(hole);
        const isTightOpener =
          pfrRead !== null &&
          pfrRead.tier !== 'prior' &&
          pfrRead.p <= HOLDEM_LIGHT_3BET_TIGHT_OPENER_MAX_PFR;
        const isStickyStation =
          vpipRead !== null &&
          foldRead !== null &&
          (vpipRead.tier !== 'prior' || foldRead.tier !== 'prior') &&
          vpipRead.p >= HOLDEM_LIGHT_3BET_STATION_MIN_VPIP &&
          foldRead.p <= HOLDEM_LIGHT_3BET_STATION_MAX_FOLD_TO_BET;

        if (
          isMultiwayFourPlusPot ||
          isOopSqueezeVsEpMp ||
          isTightOpener ||
          isStickyStation ||
          isOopHighStackCommitLightThreeBet ||
          isLowFoldToThreeBetOpener
        ) {
          const canPeelImpliedIp =
            inPosition &&
            isIpImpliedOddsPeelHand(hole) &&
            effectiveStack > 0 &&
            toCall > 0.005 &&
            toCall < HOLDEM_LIGHT_3BET_IP_IMPLIED_MAX_STACK_SHARE * effectiveStack &&
            heroStack > toCall + 0.005 &&
            canAction('call');

          const canDefendPlayableBb =
            topo.isBigBlind &&
            potOdds <= 0.28 + 1e-9 &&
            openSizeBb <= 4.5 + 1e-6 &&
            toCall > 0.005 &&
            heroStack > toCall + 0.005 &&
            isPlayableBbVetoedSqueezeDefendHand(hole) &&
            canAction('call');

          if (canPeelImpliedIp || canDefendPlayableBb) {
            return legalize({
              ...decision,
              action: 'call',
              amount: roundToUnit(callAmt, chipUnit),
            });
          }
          if (toCall > 0.005 && canAction('fold')) {
            return legalize(decisionWithoutAmount(decision, 'fold'));
          }
          if (toCall <= 0.005 && canAction('check')) {
            return legalize(decisionWithoutAmount(decision, 'check'));
          }
        }
      }
    }

    // ── NLH-B6: IP (CO / BTN) Deep >= 20:1 Implied-Odds Set-Mining Rescue After cashDefenceTrimColdCalls (#64165173 66, #64166987 55) ──
    const heroBehindVsOpen = topo.playersBehindOf(player.seat);
    if (
      decision.action === 'fold' &&
      !hist.heroRaised &&
      inPosition &&
      !topo.isSmallBlind &&
      !topo.isBigBlind &&
      heroBehindVsOpen !== null &&
      heroBehindVsOpen <= 3 &&
      hist.callers === 0 &&
      hole.pair &&
      hole.hi <= 8 &&
      toCall > 0.005 &&
      heroStack > toCall + 0.005 &&
      effectiveStack >= 20 * toCall - 1e-6 &&
      openSizeBb <= 5.5 + 1e-6 &&
      canAction('call')
    ) {
      return legalize({
        ...decision,
        action: 'call',
        amount: roundToUnit(callAmt, chipUnit),
      });
    }

    // ── NLH-B6: IP (CO / BTN) Linear Value 3-Bet Upgrade With 99+ Facing Wide Opener With Low Fold-To-3-Bet (#64166201, #64166914) ──
    if (
      decision.action === 'call' &&
      !hist.heroRaised &&
      inPosition &&
      !topo.isSmallBlind &&
      !topo.isBigBlind &&
      heroBehindVsOpen !== null &&
      heroBehindVsOpen <= 3 &&
      hist.callers === 0 &&
      isRakedSbLinearThreeBetHand(hole) &&
      openerEstRawF3b !== null &&
      openerEstRawF3b <= 0.3 + 1e-9 &&
      ((openerEstRawRfi !== null && openerEstRawRfi >= 0.3 - 1e-9) ||
        (pfrRead !== null && pfrRead.tier !== 'prior' && pfrRead.p >= 0.24 - 1e-9)) &&
      effectiveStack / straddleUnit >= 35 - 1e-6 &&
      canAction('raise')
    ) {
      const minTo = fin(gs.minRaiseTo) ? gs.minRaiseTo : currentBet * 2;
      const maxTo = fin(gs.maxRaiseTo) ? Math.min(gs.maxRaiseTo, heroTotal) : heroTotal;
      const ipTarget = Math.min(
        maxTo,
        Math.max(minTo, roundToUnit(Math.max(3.2 * currentBet, 9 * straddleUnit), chipUnit))
      );
      if (ipTarget > currentBet + 0.005 && ipTarget < heroTotal - 0.005) {
        return legalize({ ...decision, action: 'raise', amount: ipTarget });
      }
    }

    // ── DEFECT C1 & W8D Fix 2d: Outsized Open, Nit Opener, SB Cold-Call (#63933996) & Multiway Non-BB Cold-Call ──
    if (
      decision.action === 'call' &&
      !hist.heroRaised &&
      toCall > 0.005 &&
      potOdds > HOLDEM_PREFLOP_TOKEN_CALL_MAX_POT_ODDS + 1e-9 &&
      canAction('fold')
    ) {
      const isVerifiedManiac =
        pfrRead !== null && pfrRead.tier !== 'prior' && pfrRead.p >= HOLDEM_MANIAC_OPENER_MIN_PFR;
      if (!isVerifiedManiac) {
        const isVerifiedNitOpener =
          openSizeBb >= HOLDEM_NIT_OPENER_MIN_OPEN_BB - 1e-6 &&
          pfrRead !== null &&
          pfrRead.tier !== 'prior' &&
          pfrRead.p < HOLDEM_NIT_OPENER_COLD_CALL_MAX_PFR;

        // NLH-B2 Trap #2: 3-bet-or-fold in raked 3+-handed Cash SB when callers === 0,
        // and <= 5% effective-stack cap on multiway (callers >= 1) SB flats.
        if (topo.isSmallBlind && topo.dealtSeats.length >= 3 && isRakedCash) {
          if (hist.callers === 0) {
            if (isRakedSbLinearThreeBetHand(hole) && (!isVerifiedNitOpener || isJjPlusOrAk(hole))) {
              const effDepthBb = effectiveStack > 0 ? effectiveStack / straddleUnit : 100;
              const minTo = fin(gs.minRaiseTo) ? gs.minRaiseTo : currentBet * 2;
              const maxTo = fin(gs.maxRaiseTo) ? Math.min(gs.maxRaiseTo, heroTotal) : heroTotal;
              const target = Math.min(
                maxTo,
                Math.max(
                  minTo,
                  deterministicCashOopThreeBetTo(currentBet, straddleUnit, effDepthBb, 0, chipUnit)
                )
              );
              if (target >= heroTotal - 0.005 && canAction('all_in')) {
                return legalize(decisionWithoutAmount(decision, 'all_in'));
              }
              if (target > currentBet + 0.005 && canAction('raise')) {
                return legalize({ ...decision, action: 'raise', amount: target });
              }
            }
            return legalize(decisionWithoutAmount(decision, 'fold'));
          }
          // Multiway SB (callers >= 1): allow flats ONLY at <= 5% of effective stack with non-weak hands
          const sbCallShare = effectiveStack > 0 ? callAmt / effectiveStack : 1;
          if (
            isWeakSbOrMultiwayNonBbColdCallHand(hole) ||
            (sbCallShare > HOLDEM_SB_MULTIWAY_FLAT_MAX_STACK_SHARE + 1e-9 &&
              !isRakedSbLinearThreeBetHand(hole))
          ) {
            return legalize(decisionWithoutAmount(decision, 'fold'));
          }
        }

        if (
          (topo.isSmallBlind || (!topo.isBigBlind && hist.callers >= 1)) &&
          isWeakSbOrMultiwayNonBbColdCallHand(hole)
        ) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }

        // NLH-B2 Trap #1: Raked Cash BB vs >= 3.6x single opens folds low suited trash & weak Kx/Qx rags
        if (
          topo.isBigBlind &&
          topo.dealtSeats.length >= 3 &&
          isRakedCash &&
          hist.callers === 0 &&
          openSizeBb >= 3.6 - 1e-6 &&
          isRakedBbWeakSuitedVsSizedOpen(hole)
        ) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }

        if (isDominatedOffsuitVsBigOrNitOpen(hole)) {
          const isOutsizedOop = !inPosition && openSizeBb >= HOLDEM_OUTSIZED_OPEN_OOP_MIN_BB - 1e-6;
          const isOutsizedIp = inPosition && openSizeBb >= HOLDEM_OUTSIZED_OPEN_IP_MIN_BB - 1e-6;
          const isColdCallVsNineMaxEp =
            !topo.isBigBlind && hist.callers === 0 && openerBehind !== null && openerBehind >= 6;

          if (isOutsizedOop || isOutsizedIp || isVerifiedNitOpener || isColdCallVsNineMaxEp) {
            return legalize(decisionWithoutAmount(decision, 'fold'));
          }
        }
      }
    }

    return decision;
  }

  if (hasOpponentReadPricedExit) return decision;

  // ── 3. DEFECT C2: 2-Handed (HU) NLH Cash BTN Opener Facing 3-Bet Over-Fold Relief ──
  if (
    decision.action === 'fold' &&
    hist.raises === 2 &&
    hist.callers === 0 &&
    hist.limpers === 0 &&
    hist.heroRaised &&
    hist.firstRaiserSeat === player.seat &&
    hist.lastRaiserSeat >= 0 &&
    hist.lastRaiserSeat !== player.seat &&
    topo.dealtSeats.length === 2
  ) {
    const activeUnfolded = (gs.players ?? []).filter(
      (p) => !p.is_folded && (!p.is_sitting_out || p.is_all_in)
    );
    if (activeUnfolded.length !== 2) return decision;
    const villain = activeUnfolded.find((p) => p.seat === hist.lastRaiserSeat);
    if (!villain || villain.is_all_in) return decision;
    if (!topo.isHeroInPositionVs(villain.seat)) return decision;
    if (!(toCall > 0.005) || !(heroStack > toCall + 0.005) || !canAction('call')) return decision;
    if (potOdds > HOLDEM_HU_IP_3BET_DEFEND_MAX_POT_ODDS + 1e-9) return decision;

    const villainTotal =
      (fin(villain.stack) ? Math.max(0, villain.stack) : 0) +
      (fin(villain.bet) ? Math.max(0, villain.bet) : currentBet);
    const effBB = Math.min(heroTotal, villainTotal) / bb;
    if (effBB < HOLDEM_HU_IP_3BET_DEFEND_MIN_EFF_BB - 1e-6) return decision;

    if (!isPlayableHuIpThreeBetDefendHand(hole)) return decision;

    const rawPeopleHu3Bet = peopleAverageOf('nlh', 'cash', 'hu', 'threeBet');
    const hu3BetPrior = Math.max(
      HOLDEM_HU_DEFAULT_3BET_PRIOR,
      fin(rawPeopleHu3Bet) && rawPeopleHu3Bet > 0 ? rawPeopleHu3Bet : HOLDEM_HU_DEFAULT_3BET_PRIOR
    );
    const threeBetRead =
      opts.mind !== false && villain.user_id
        ? decisionOpponentKnowledge(villain.user_id, 'holdem.cash.threeBet', {
            prior: hu3BetPrior,
            atMs,
          })
        : null;

    if (
      threeBetRead !== null &&
      threeBetRead.tier !== 'prior' &&
      threeBetRead.p < HOLDEM_HU_TIGHT_3BETTOR_MAX_RATE
    ) {
      return decision;
    }
    const effectiveThreeBetRate = threeBetRead !== null ? threeBetRead.p : hu3BetPrior;
    if (effectiveThreeBetRate < HOLDEM_HU_DEFEND_MIN_3BET_RATE - 1e-9) {
      return decision;
    }

    return legalize({
      ...decision,
      action: 'call',
      amount: roundToUnit(callAmt, chipUnit),
    });
  }

  // ── 4. W6B REPAIRS AT FACING 3-BET (raises === 2): LIMP-RERAISE TRAP & OOP 3-BET CONTRACTION ──
  if (hist.raises === 2 && hist.lastRaiserSeat >= 0 && hist.lastRaiserSeat !== player.seat) {
    const threeBettor = (gs.players ?? []).find(
      (p) => p.seat === hist.lastRaiserSeat && !p.is_folded
    );
    const inPosition = topo.isHeroInPositionVs(hist.lastRaiserSeat);
    const sizeBucket =
      topo.dealtSeats.length <= 2 ? 'hu' : topo.dealtSeats.length <= 4 ? 'short' : 'full';
    const vpipPrior =
      peopleAverageOf('nlh', 'cash', sizeBucket, 'vpip') ?? HOLDEM_CASH_DEFAULT_VPIP_PRIOR;
    const pfrPrior =
      peopleAverageOf('nlh', 'cash', sizeBucket, 'pfr') ?? HOLDEM_CASH_DEFAULT_PFR_PRIOR;
    const threeBetPrior =
      peopleAverageOf('nlh', 'cash', sizeBucket, 'threeBet') ?? HOLDEM_CASH_DEFAULT_3BET_PRIOR;

    const threeBettorId = opts.mind !== false && threeBettor?.user_id ? threeBettor.user_id : null;
    const vpipRead = threeBettorId
      ? decisionOpponentKnowledge(threeBettorId, 'holdem.cash.vpip', { prior: vpipPrior, atMs })
      : null;
    const pfrRead = threeBettorId
      ? decisionOpponentKnowledge(threeBettorId, 'holdem.cash.preflopRaise', {
          prior: pfrPrior,
          atMs,
        })
      : null;
    const threeBetRead = threeBettorId
      ? decisionOpponentKnowledge(threeBettorId, 'holdem.cash.threeBet', {
          prior: threeBetPrior,
          atMs,
        })
      : null;

    const villainTotal = threeBettor
      ? (fin(threeBettor.stack) ? Math.max(0, threeBettor.stack) : 0) +
        (fin(threeBettor.bet) ? Math.max(0, threeBettor.bet) : currentBet)
      : heroTotal;
    const effectiveStack = Math.min(heroTotal, villainTotal);
    const effBB = effectiveStack / bb;
    const callStackShare = effectiveStack > 0 ? callAmt / effectiveStack : 0;

    // ── W6B Repair 2: Limp-Reraise Trap Defense (limper back-3-bet or verified low-PFR limp-trapper) ──
    const isVerifiedLimpTrapper =
      pfrRead !== null &&
      pfrRead.tier !== 'prior' &&
      pfrRead.p <= HOLDEM_LIMP_TRAPPER_MAX_PFR &&
      vpipRead !== null &&
      vpipRead.tier !== 'prior' &&
      vpipRead.p >= HOLDEM_LIMP_TRAPPER_MIN_VPIP;
    const isLimpReraiseTrap = hist.lastRaiserLimped || (hist.limpers >= 1 && isVerifiedLimpTrapper);

    if (isLimpReraiseTrap) {
      if (
        (decision.action === 'call' || isCallingAllIn) &&
        toCall > 0.005 &&
        potOdds > HOLDEM_PREFLOP_TOKEN_CALL_MAX_POT_ODDS + 1e-9 &&
        canAction('fold')
      ) {
        if (
          isDominatedOffsuitBroadwayOrWeaker(hole) ||
          (!isQqPlusOrAks(hole) && callStackShare >= HOLDEM_LIMP_RERAISE_MIN_STACK_SHARE - 1e-9)
        ) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
      }
      const isRaisingOverLimpThreeBet =
        decision.action === 'raise' ||
        (decision.action === 'all_in' && heroTotal > currentBet + 0.005);
      if (isRaisingOverLimpThreeBet && toCall > 0.005) {
        if (
          (isDominatedOffsuitBroadwayOrWeaker(hole) ||
            (!isQqPlusOrAks(hole) &&
              callStackShare >= HOLDEM_LIMP_RERAISE_MIN_STACK_SHARE - 1e-9)) &&
          potOdds > HOLDEM_PREFLOP_TOKEN_CALL_MAX_POT_ODDS + 1e-9 &&
          canAction('fold')
        ) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
        const isQqOrBelowPremium = (hole.pair && hole.hi === 12) || !isQqPlusOrAks(hole);
        if (
          effBB >= HOLDEM_LIMP_RERAISE_NO_4BET_MIN_EFF_BB - 1e-6 &&
          isQqOrBelowPremium &&
          heroStack > toCall + 0.005 &&
          canAction('call')
        ) {
          return legalize({
            ...decision,
            action: 'call',
            amount: roundToUnit(callAmt, chipUnit),
          });
        }
      }
    }

    // ── NLH-B2 Trap #3a: Cold-3-Bet Flatting Discipline (!hist.heroRaised && raises === 2) ──
    const isVerifiedManiacThreeBettorForTrap3 =
      threeBetRead !== null &&
      threeBetRead.tier !== 'prior' &&
      threeBetRead.p >= HOLDEM_OOP_3BET_MANIAC_MIN_RATE;
    const originalOpener =
      hist.firstRaiserSeat >= 0 &&
      hist.firstRaiserSeat !== player.seat &&
      hist.firstRaiserSeat !== hist.lastRaiserSeat
        ? (gs.players ?? []).find((p) => p.seat === hist.firstRaiserSeat && !p.is_folded)
        : undefined;
    const originalOpenerUncappedBehind = Boolean(
      originalOpener &&
      !originalOpener.is_all_in &&
      fin(originalOpener.stack) &&
      originalOpener.stack > 0.005
    );

    if (
      !hist.heroRaised &&
      (decision.action === 'call' || isCallingAllIn) &&
      toCall > 0.005 &&
      potOdds > HOLDEM_PREFLOP_TOKEN_CALL_MAX_POT_ODDS + 1e-9 &&
      canAction('fold') &&
      !isVerifiedManiacThreeBettorForTrap3
    ) {
      if (!inPosition && originalOpenerUncappedBehind && !isQqPlusOrAk(hole)) {
        return legalize(decisionWithoutAmount(decision, 'fold'));
      }
      if (
        !inPosition &&
        !originalOpenerUncappedBehind &&
        !isJjPlusOrAk(hole) &&
        !(hole.suited && hole.hi === 14 && hole.lo === 12)
      ) {
        return legalize(decisionWithoutAmount(decision, 'fold'));
      }
      if (inPosition && originalOpenerUncappedBehind) {
        const allowIpCold3BetPeel =
          isQqPlusOrAk(hole) ||
          (callStackShare <= HOLDEM_OOP_3BET_SET_MINE_MAX_STACK_SHARE + 1e-9 &&
            ((hole.pair && hole.hi >= 10) || (hole.suited && hole.hi === 14 && hole.lo === 12)));
        if (!allowIpCold3BetPeel) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
      }
    }

    // ── W6B Repair 3 & NLH-B2 Trap #3b: OOP 3-Bet Call Contraction (Set-15/20, <120bb >=3.2x Suited, Deep & Tight) ──
    if (
      hist.heroRaised &&
      hist.firstRaiserSeat === player.seat &&
      !inPosition &&
      decision.action === 'call' &&
      toCall > 0.005 &&
      potOdds > HOLDEM_PREFLOP_TOKEN_CALL_MAX_POT_ODDS + 1e-9 &&
      canAction('fold')
    ) {
      const isVerifiedTightThreeBettor =
        threeBetRead !== null &&
        threeBetRead.tier !== 'prior' &&
        threeBetRead.p <= HOLDEM_OOP_3BET_TIGHT_MAX_RATE;
      const isVerifiedManiacThreeBettor = isVerifiedManiacThreeBettorForTrap3;
      const isRakedCash = !(fin(gs.ante) && gs.ante > 0);
      const heroOpenBet = hist.heroLastRaiseAmount > 0 ? hist.heroLastRaiseAmount : heroBet;
      const threeBetMultiple = heroOpenBet > 0 ? currentBet / heroOpenBet : 0;

      if (!isVerifiedManiacThreeBettor) {
        // Set-15/20 implied-odds gate for 22-77 OOP vs 3-bets (fold when toCall > 6.5% of effective stack):
        if (
          hole.pair &&
          hole.hi <= 7 &&
          callStackShare > HOLDEM_OOP_3BET_SET_MINE_MAX_STACK_SHARE + 1e-9
        ) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }

        // Dominated offsuit broadways (KJo, QJo, JTo, KTo, QTo, ATo, A9o-A2o) OOP vs >= 2.0x 3-bets:
        if (
          isDominatedOffsuitVsBigOrNitOpen(hole) &&
          threeBetMultiple >= 2.0 - 1e-6 &&
          potOdds > 0.24 + 1e-9
        ) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }

        // OOP Multiway Squeeze Defense (callers >= 1 || openCallers >= 1 || toCall >= 16 * bb) at >= 80bb (#64168663 ATs UTG vs $55 squeeze):
        // Folds < JJ and < AQs (including ATs/AJs/KQs/AQo unconditionally, and 22-TT when toCall / effStack > 6.5%) OOP!
        const isMultiwayOrOutsizedOopSqueeze =
          hist.callers >= 1 || hist.openCallers >= 1 || toCall >= 16 * straddleUnit - 1e-6;
        if (isMultiwayOrOutsizedOopSqueeze && effBB >= 80 - 1e-6) {
          const isJjPlusOrAqsPlus =
            isJjPlusOrAk(hole) || (hole.suited && hole.hi === 14 && hole.lo >= 12);
          const allowCheapPairSetMine =
            hole.pair && callStackShare <= HOLDEM_OOP_3BET_SET_MINE_MAX_STACK_SHARE + 1e-9;
          if (!isJjPlusOrAqsPlus && !allowCheapPairSetMine) {
            return legalize(decisionWithoutAmount(decision, 'fold'));
          }
        }

        // Raked NLH cash OOP facing >= 3.0x 3-bets: fold dominated suited wheel/rag Aces A2s-A9s at any depth (#64169000),
        // and at < 120bb facing >= 3.2x 3-bets also fold KTs/QTs/QJs/JTs:
        if (
          isRakedCash &&
          hole.suited &&
          !hole.pair &&
          hole.hi === 14 &&
          hole.lo <= 9 &&
          threeBetMultiple >= 3.0 - 1e-6 &&
          callStackShare >= 0.055 - 1e-9 &&
          potOdds > 0.22 + 1e-9
        ) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
        if (isRakedCash && effBB < 120 - 1e-6 && threeBetMultiple >= 3.2 - 1e-6) {
          const isOopReverseImpliedSuited =
            hole.suited &&
            !hole.pair &&
            ((hole.hi === 14 && hole.lo <= 9) ||
              (hole.hi === 13 && hole.lo <= 10) ||
              (hole.hi === 12 && hole.lo <= 11) ||
              (hole.hi === 11 && hole.lo <= 10));
          if (isOopReverseImpliedSuited) {
            return legalize(decisionWithoutAmount(decision, 'fold'));
          }
        }
      }

      // (3a) Against a verified tight 3-bettor (threeBet <= 5.5%):
      if (isVerifiedTightThreeBettor) {
        if (
          isDominatedOffsuitBroadwayOrWeaker(hole) ||
          (isWeakSuitedVsTightThreeBetOop(hole) &&
            callStackShare >= HOLDEM_OOP_3BET_TIGHT_WEAK_SUITED_MIN_STACK_SHARE - 1e-9)
        ) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
      }

      // (3b) Deep (effBB >= 110) OOP vs any non-maniac IP 3-bettor (!(tier !== 'prior' && threeBet >= 14%)):
      if (!isVerifiedManiacThreeBettor && effBB >= HOLDEM_DEEP_OOP_3BET_MIN_EFF_BB - 1e-6) {
        const foldDominatedOffsuitBelowAqo =
          isOffsuitBelowAqo(hole) && potOdds >= HOLDEM_DEEP_OOP_3BET_OFFSUIT_MIN_POT_ODDS - 1e-9;
        const foldLowConnectorOop =
          isLowConnectorOrGapperOop(hole) &&
          callStackShare >= HOLDEM_DEEP_OOP_3BET_LOW_CONN_MIN_STACK_SHARE - 1e-9;
        if (foldDominatedOffsuitBelowAqo || foldLowConnectorOop) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
      }
    }

    return decision;
  }

  // ── 5. W6B ITEM 34(a) & W8D FIX 2: 4-BET FLATTING, SANDWICHED OOP 4-BET & 5-BET JAM DISCIPLINE (raises === 3) ──
  if (hist.raises === 3 && hist.lastRaiserSeat >= 0 && hist.lastRaiserSeat !== player.seat) {
    const fourBettor = (gs.players ?? []).find(
      (p) => p.seat === hist.lastRaiserSeat && !p.is_folded
    );
    const activeOpps = (gs.players ?? []).filter(
      (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
    );
    const inPosition = topo.isHeroInPositionVs(hist.lastRaiserSeat);
    const sizeBucket =
      topo.dealtSeats.length <= 2 ? 'hu' : topo.dealtSeats.length <= 4 ? 'short' : 'full';
    const pfrPrior =
      peopleAverageOf('nlh', 'cash', sizeBucket, 'pfr') ?? HOLDEM_CASH_DEFAULT_PFR_PRIOR;
    const threeBetPrior =
      peopleAverageOf('nlh', 'cash', sizeBucket, 'threeBet') ?? HOLDEM_CASH_DEFAULT_3BET_PRIOR;

    const fourBettorId = opts.mind !== false && fourBettor?.user_id ? fourBettor.user_id : null;
    const pfrRead = fourBettorId
      ? decisionOpponentKnowledge(fourBettorId, 'holdem.cash.preflopRaise', {
          prior: pfrPrior,
          atMs,
        })
      : null;
    const threeBetRead = fourBettorId
      ? decisionOpponentKnowledge(fourBettorId, 'holdem.cash.threeBet', {
          prior: threeBetPrior,
          atMs,
        })
      : null;

    let maxOppTotal = fourBettor
      ? (fin(fourBettor.stack) ? Math.max(0, fourBettor.stack) : 0) +
        (fin(fourBettor.bet) ? Math.max(0, fourBettor.bet) : currentBet)
      : heroTotal;
    for (const opp of activeOpps) {
      const oppTot =
        (fin(opp.stack) ? Math.max(0, opp.stack) : 0) + (fin(opp.bet) ? Math.max(0, opp.bet) : 0);
      if (oppTot > maxOppTotal) maxOppTotal = oppTot;
    }
    const effectiveStack = Math.min(heroTotal, maxOppTotal);
    const effBB = effectiveStack / bb;
    const callStackShare = effectiveStack > 0 ? callAmt / effectiveStack : 0;

    const originalThreeBettorPlayer =
      hist.secondRaiserSeat >= 0 &&
      hist.secondRaiserSeat !== player.seat &&
      hist.secondRaiserSeat !== hist.lastRaiserSeat
        ? (gs.players ?? []).find((p) => p.seat === hist.secondRaiserSeat && !p.is_folded)
        : undefined;
    const originalThreeBettorUncappedBehind = Boolean(
      originalThreeBettorPlayer &&
      !originalThreeBettorPlayer.is_all_in &&
      fin(originalThreeBettorPlayer.stack) &&
      originalThreeBettorPlayer.stack > 0.005
    );

    const isColdFacingFourBet =
      heroBet <= HOLDEM_COLD_4BET_MAX_INVESTED_BB * straddleUnit + 1e-6 ||
      hist.secondRaiserSeat !== player.seat;
    const fourBettorColdFourBet =
      hist.thirdRaiserSeat >= 0 &&
      hist.firstRaiserSeat >= 0 &&
      hist.thirdRaiserSeat !== hist.firstRaiserSeat;

    const isLooseManiacFourBettor =
      pfrRead !== null &&
      pfrRead.tier !== 'prior' &&
      pfrRead.p >= HOLDEM_COLD_4BET_HYPER_MANIAC_MIN_PFR &&
      threeBetRead !== null &&
      threeBetRead.tier !== 'prior' &&
      threeBetRead.p >=
        Math.max(HOLDEM_LOOSE_4BETTOR_MIN_3BET, HOLDEM_COLD_4BET_HYPER_MANIAC_MIN_3BET);

    // W8D Fix 2a: Intercept raising 5-bet `all_in` shoves (`heroStack > toCall`, #63940609 QQ 196bb jam)
    const isRaisingFiveBetAllIn =
      (decision.action === 'all_in' && heroStack > toCall + 0.005) ||
      (decision.action === 'raise' &&
        fin(decision.amount) &&
        decision.amount >= heroTotal * 0.75 - 1e-6);
    if (isRaisingFiveBetAllIn) {
      const isVerifiedWideThreeBetFourBettor =
        threeBetRead !== null &&
        threeBetRead.tier !== 'prior' &&
        threeBetRead.p >= HOLDEM_5BET_JAM_WIDE_4BETTOR_MIN_3BET;
      const deepOrColdOrMultiwayFourBet =
        effBB >= HOLDEM_DEEP_5BET_CALL_MIN_EFF_BB - 1e-6 ||
        isColdFacingFourBet ||
        fourBettorColdFourBet ||
        hist.callers >= 1 ||
        originalThreeBettorUncappedBehind;

      if (
        deepOrColdOrMultiwayFourBet &&
        !isVerifiedWideThreeBetFourBettor &&
        !isTopPremiumKkPlus(hole)
      ) {
        const canDowngradeQqAksHuIpToCall =
          isQqPlusOrAks(hole) &&
          activeOpps.length === 1 &&
          hist.callers === 0 &&
          !originalThreeBettorUncappedBehind &&
          inPosition &&
          effBB >= HOLDEM_HU_IP_4BET_FLAT_MIN_EFF_BB - 1e-6 &&
          effBB <= HOLDEM_NIT_DEEP_5BET_CALL_MIN_EFF_BB + 1e-6 &&
          potOdds <= HOLDEM_HU_IP_4BET_FLAT_MAX_POT_ODDS + 1e-9 &&
          heroStack > toCall + 0.005 &&
          canAction('call');

        if (canDowngradeQqAksHuIpToCall) {
          return legalize({
            ...decision,
            action: 'call',
            amount: roundToUnit(callAmt, chipUnit),
          });
        }
        if (toCall > 0.005 && canAction('fold')) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
      }
      return decision;
    }

    if (
      (decision.action === 'call' || isCallingAllIn) &&
      toCall > 0.005 &&
      potOdds > HOLDEM_PREFLOP_TOKEN_CALL_MAX_POT_ODDS + 1e-9 &&
      canAction('fold')
    ) {
      // W8D Fix 2b: Forbid OOP 4-bet flatting `< KK+` when original 3-bettor is still uncapped behind (#63940609)
      if (
        !inPosition &&
        originalThreeBettorUncappedBehind &&
        !isLooseManiacFourBettor &&
        !isTopPremiumKkPlus(hole)
      ) {
        return legalize(decisionWithoutAmount(decision, 'fold'));
      }

      if (isColdFacingFourBet) {
        if (!isLooseManiacFourBettor && !isQqPlusOrAks(hole)) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
      } else if (!inPosition && callStackShare >= HOLDEM_OOP_4BET_CALL_MIN_STACK_SHARE - 1e-9) {
        if (isDominatedOffsuitBroadwayOrWeaker(hole)) {
          return legalize(decisionWithoutAmount(decision, 'fold'));
        }
        if (!isLooseManiacFourBettor) {
          const isVerifiedTightFourBettor =
            (threeBetRead !== null &&
              threeBetRead.tier !== 'prior' &&
              threeBetRead.p <= HOLDEM_OOP_4BET_TIGHT_MAX_3BET) ||
            (pfrRead !== null &&
              pfrRead.tier !== 'prior' &&
              pfrRead.p <= HOLDEM_OOP_4BET_TIGHT_MAX_PFR);
          if (
            isOopFourBetAlwaysFoldHand(hole) ||
            (isVerifiedTightFourBettor && !isQqPlusOrAks(hole))
          ) {
            return legalize(decisionWithoutAmount(decision, 'fold'));
          }
        }
      }
    }
    return decision;
  }

  // ── 6. W6B ITEM 34(b): DEEP (effBB >= 135 / 165) 5-BET / ALL-IN CALL-OFF & RE-JAM DISCIPLINE (raises >= 4) ──
  if (hist.raises >= 4 && hist.lastRaiserSeat >= 0 && hist.lastRaiserSeat !== player.seat) {
    const isRaisingOverFiveBet =
      decision.action === 'raise' || (decision.action === 'all_in' && heroStack > toCall + 0.005);
    const isLargeFiveBetWager =
      isRaisingOverFiveBet ||
      currentBet >= HOLDEM_DEEP_5BET_MIN_WAGER_BB * bb - 1e-6 ||
      toCall >= heroTotal * HOLDEM_DEEP_5BET_MIN_HERO_STACK_SHARE - 1e-6;
    if (
      isLargeFiveBetWager &&
      (decision.action === 'call' || isCallingAllIn || isRaisingOverFiveBet) &&
      toCall > 0.005 &&
      (isRaisingOverFiveBet || potOdds > HOLDEM_PREFLOP_TOKEN_CALL_MAX_POT_ODDS + 1e-9) &&
      canAction('fold')
    ) {
      const fiveBettor = (gs.players ?? []).find(
        (p) => p.seat === hist.lastRaiserSeat && !p.is_folded
      );
      const villainTotal = fiveBettor
        ? (fin(fiveBettor.stack) ? Math.max(0, fiveBettor.stack) : 0) +
          (fin(fiveBettor.bet) ? Math.max(0, fiveBettor.bet) : currentBet)
        : heroTotal;
      const effectiveStack = Math.min(heroTotal, villainTotal);
      const effBB = effectiveStack / bb;

      if (effBB >= HOLDEM_DEEP_5BET_CALL_MIN_EFF_BB - 1e-6) {
        const sizeBucket =
          topo.dealtSeats.length <= 2 ? 'hu' : topo.dealtSeats.length <= 4 ? 'short' : 'full';
        const pfrPrior =
          peopleAverageOf('nlh', 'cash', sizeBucket, 'pfr') ?? HOLDEM_CASH_DEFAULT_PFR_PRIOR;
        const threeBetPrior =
          peopleAverageOf('nlh', 'cash', sizeBucket, 'threeBet') ?? HOLDEM_CASH_DEFAULT_3BET_PRIOR;
        const fiveBettorId = opts.mind !== false && fiveBettor?.user_id ? fiveBettor.user_id : null;
        const pfrRead = fiveBettorId
          ? decisionOpponentKnowledge(fiveBettorId, 'holdem.cash.preflopRaise', {
              prior: pfrPrior,
              atMs,
            })
          : null;
        const threeBetRead = fiveBettorId
          ? decisionOpponentKnowledge(fiveBettorId, 'holdem.cash.threeBet', {
              prior: threeBetPrior,
              atMs,
            })
          : null;

        const isVerifiedFiveBetManiac =
          pfrRead !== null &&
          pfrRead.tier !== 'prior' &&
          pfrRead.p >= HOLDEM_DEEP_5BET_MANIAC_MIN_PFR &&
          threeBetRead !== null &&
          threeBetRead.tier !== 'prior' &&
          threeBetRead.p >= HOLDEM_DEEP_5BET_MANIAC_MIN_3BET;

        if (!isVerifiedFiveBetManiac) {
          if (isRaisingOverFiveBet && !isTopPremiumKkPlus(hole)) {
            return legalize(decisionWithoutAmount(decision, 'fold'));
          }
          if (!isQqPlusOrAks(hole)) {
            return legalize(decisionWithoutAmount(decision, 'fold'));
          }
          const isVerifiedDeepFiveBetNit =
            (threeBetRead !== null &&
              threeBetRead.tier !== 'prior' &&
              threeBetRead.p <= HOLDEM_DEEP_5BET_NIT_MAX_3BET) ||
            (pfrRead !== null &&
              pfrRead.tier !== 'prior' &&
              pfrRead.p <= HOLDEM_DEEP_5BET_NIT_MAX_PFR);
          if (
            effBB >= HOLDEM_NIT_DEEP_5BET_CALL_MIN_EFF_BB - 1e-6 &&
            isVerifiedDeepFiveBetNit &&
            !isTopPremiumKkPlus(hole)
          ) {
            return legalize(decisionWithoutAmount(decision, 'fold'));
          }
        }
      }
    }
    return decision;
  }

  return decision;
}
