/**
 * omahaTournamentHeadsUpBetNeedsHisFoldRate (default OFF, read `=== true`; PLO lane worker bettor28 for lead-28,
 * 2026-12-27). Root cause: docs/horse-root-causes.d/omaha-tournament-bluffs-were-a-table-and-a-dice-roll.md.
 *
 * THE DEFECT. In a PLO4/PLO5 tournament a Horse reaches a turn or river bet with a hand that is not betting for value
 * through a frequency table rolled against a random number (the river bluff table, the thin bet, the flop/turn bluff
 * table). The reads that move the frequency are the deciding Horse's own, which are empty in a 12-hand match, and no
 * site asks what THIS opponent does when he is bet into. Against one player who folded 31% of turns and 51% of rivers
 * the Horses made 21 river bluffs, 21 thin turn bets and 14 turn bluffs without asking his fold rate once. (CORRECTED
 * 2026-12-28, bettor3: this line said they lost 145 big blinds on them. That was the result of the WHOLE hands; from
 * the bet on they are +23 big blinds together, the river bluffs -2.8. The defect is the unread opponent, not a measured
 * loss.) The priced twins of these sites exist for cash only.
 *
 * THE RULE, AT THE CAUSE: at each ROLLED site (the river bluff table, the flop/turn bluff table on the turn, the thin
 * bet), with nothing to call and one opponent left, the bet the roll produced is made only if it is worth more than
 * the check at his fold rate; otherwise the Horse checks there. The value ladders (monster, strong and priced bets)
 * run before these sites and are not asked: a first build asked EVERY bet and on one player's hands checked 17 of 17
 * strong river bets he had folded to 12 times, because a checked-down pot overstates what a check is worth. Only the
 * bets that came from a dice roll are priced here.
 *
 *     bet   = F x P + (1 - F - R) x (w x (P + 2B) - B) - R x B
 *     check = s x P
 *     keep the bet only if  bet > check + OMAHA_HEADS_UP_BET_MARGIN x P
 *
 *   P the pot, B the bet (never more than he can call), F his fold rate to a bet of this size on this street
 *   heads-up, R his raise rate (the Horse gives the bet up to a raise: the worst case for the bet), w the Horse's exact
 *   share against the strongest (1 - F) of his holdings (the ones that do not fold), s its exact share against all of
 *   them. One formula for both leaks: a bluff (w near 0) needs F above B / (P + B); a thin bet needs w above half.
 *
 * HIS FOLD RATE is the engine's existing estimate, the same for every opponent (HorseOmahaPeopleFold.ts): the
 * equilibrium fold B / (P + B) times a multiplier that is people's measured answers for this game, street, line and
 * size, moved by HIS OWN lifetime public answers to bets of this size class on this street heads-up as his record
 * grows. Nothing reads who he is.
 *
 * WITHOUT A CREDIBLE RATE THERE IS NO FOLD TO BUY: when neither people's cell nor his record holds one answer, F is
 * 0, so a hand that needs folds is checked and a hand that wins when called is still bet.
 *
 * IT ONLY RESTRAINS: a rolled bet becomes a check. It never adds a bet, never changes a size, never touches a
 * decision facing a wager. The roll still decides whether a bluff is tried; the price decides whether it is made.
 * Pure arithmetic on numbers handed in: no card of his, no label, no random draw.
 */

/** The bet must beat the check by this share of the pot (the value rule's one margin, 2%). */
export const OMAHA_HEADS_UP_BET_MARGIN = 0.02;

export interface OmahaHeadsUpBetPriceInput {
  pot: number;
  /** the chips the bet puts in that he can call */
  bet: number;
  /** his fold and raise rates to this bet, each in [0, 1], fold + raise at most 1 */
  fold: number;
  raise: number;
  /** the Horse's win-or-half-tie share against the holdings that do not fold, and against all of them */
  shareCalled: number;
  shareAll: number;
}

export interface OmahaHeadsUpBetPrice {
  evBet: number;
  evCheck: number;
  /** the bet is worth more than the check by the margin */
  keep: boolean;
}

const ok = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** The price of the bet beside the check, or null when a number is missing (the bet then stands: nothing is known). */
export function omahaHeadsUpBetPrice(i: OmahaHeadsUpBetPriceInput): OmahaHeadsUpBetPrice | null {
  if (!ok(i.pot) || !ok(i.bet) || !(i.pot > 0) || !(i.bet > 0)) return null;
  if (!ok(i.fold) || !ok(i.raise) || !ok(i.shareCalled) || !ok(i.shareAll)) return null;
  const F = Math.min(1, Math.max(0, i.fold));
  const R = Math.min(1 - F, Math.max(0, i.raise));
  const w = Math.min(1, Math.max(0, i.shareCalled));
  const s = Math.min(1, Math.max(0, i.shareAll));
  const evBet = F * i.pot + (1 - F - R) * (w * (i.pot + 2 * i.bet) - i.bet) - R * i.bet;
  const evCheck = s * i.pot;
  return { evBet, evCheck, keep: evBet > evCheck + OMAHA_HEADS_UP_BET_MARGIN * i.pot };
}

/**
 * His fold rate to a bet of `bet` into `pot`: the equilibrium fold times the multiplier (people's, moved by his
 * record), 0 when there is not one answer behind it (`answers`: people's answers in the cell plus his own).
 */
export function omahaHeadsUpBetFoldRate(
  pot: number,
  bet: number,
  multiplier: number,
  answers: number
): number {
  if (!(pot > 0) || !(bet > 0) || !ok(multiplier) || !(answers > 0)) return 0;
  return Math.min(1, Math.max(0, multiplier * (bet / (pot + bet))));
}
