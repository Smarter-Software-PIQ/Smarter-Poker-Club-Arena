/**
 * THE REPLY TO A RAISE OF THE HORSE'S OWN SMALL RIVER BET READS THE RAISER'S RAISE RATE
 * (omahaRiverBetRaiseReplyReadsRaiseRate; PLO/NLH Strategy lane lead-25 worker leaks27, 2026-12-23; default OFF, read
 * `=== true`).
 *
 * WHY (docs/horse-root-causes.d/a-river-fold-to-a-raise-never-read-the-raisers-raise-rate.md). On the river a Horse bets
 * under 40% of the pot, one opponent raises, and the Horse folds: 35 of 39 times against the raisers whose own record of
 * raising such bets is far above the population rate (hands with a person dealt in, Sep 20 - Dec 23 2026, PLO4/PLO5
 * cash, heads-up, calls short of the whole stack). Priced on those raisers' own shown raising hands at that node (10
 * hands, strength against strength on each hand's own board) a call was worth +70.6 bb a fold (two-way bootstrap 95%
 * +9.4 to +129.9; both halves above zero). The same folds to raisers at the population rate were right: against Horse
 * raisers, whose cards are all known, -57.1 bb a fold (n 21); against other people -6.6 (-34.1 to +25.1, n 24). The fold
 * was decided with one stated non-value share for every raiser (OMAHA_EV_PRIOR_BLUFF.river.raise) or by a plan fixed at
 * bet time; how often THIS opponent raises small river bets was an input to neither. The flop and turn option
 * (omahaSmallBetRaiseReplyReadsRaiseRate) left the river out by its own bars.
 *
 * WHAT. PLO4/PLO5 cash, one board, high only, no bomb pot, pot limit; the RIVER; HEADS-UP; the Horse made the river's
 * first wager, under 40% of the pot before it; the other player raised it once; the call does not commit the whole
 * stack; the answer every rule arrived at is a FOLD. Then:
 *   rho    = the raiser's own public rate of raising a small river first wager: the decision record the engine's main
 *            thread attaches to every decision (opponent HUD cell r.rBet.s, its own counts), shrunk to the population
 *            rate with the weight fitted on how PEOPLE differ: (raises + 30 x population rate) / (faced + 30). The
 *            statistic's stored weight (352 to 400) is fitted over every profile, nearly all Horses, who differ little;
 *            with it the record of the one frequent raiser read q 0.14 to 0.17 and no fold changed. 30 is the fit on
 *            people on the flop (95% 16-70) and the turn (14-80) and lies inside the river's own interval (4-120). With
 *            it, 0 of 1,950 Horse records are above the population rate (Dec 23 2026); the same weight for every raiser.
 *   narrow = rho minus one standard error. STAND DOWN (the fold stands, nothing is priced) with no decision record, no
 *            record of him, or narrow at or below the population rate.
 *   q      = 1 - (1 - q_base) x population rate / narrow: his value raises come at the population's rate, the raises
 *            above it are the non-value part. q_base is the river verdict's own non-value share of a raise, so at the
 *            population rate the price is the price the rules already used.
 *   price  = the engine's exact river facing-bet verdict (omahaFacingBetEvVerdict) with that q: every opposing holding
 *            counted on the board, the pot, the call, rake. The river has no later card and no later bet: no runout
 *            and no realization factor enter.
 *   what the record adds carries the call: the price at his rate, less what the same price already finds at the
 *            population rate when that is positive, must beat the verdict's margin. Where the verdict would call at
 *            the population rate too, the rules folded for a reason that is not his raise rate, and this option does
 *            not overturn it.
 * Where that holds, the Horse calls. Fold -> call only: never a raise, never call -> fold, never a whole-stack call.
 * It runs only on a fold already decided, so the Horse's choice to bet or check the river is untouched. The same
 * arithmetic for every raiser: no person/Horse flag, no account, no name, no unshown card, no random draw.
 */
import type { HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { v81StreetWager } from './HorseOmahaBigBetCalls.js';
import {
  omahaFacingBetEvSpot,
  type OmahaFacingBetEvRead,
  type OmahaFacingBetEvSpot,
} from './HorseOmahaFacingBetEv.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';

/** the end of the record's small cell: a first wager of this share of the pot or more is outside the node */
export const OMAHA_RIVER_BET_RAISE_REPLY_MAX_FRAC = 0.4;
/** faced bets the population rate is worth, fitted on how people differ (flop and turn fits of lane smallbet27) */
export const OMAHA_RIVER_BET_RAISE_REPLY_K = 30;
/** the share is never read above this, whatever the record */
const MAX_SHARE = 0.98;

/** The raiser's river cell as the decision HUD holds it: faced small first wagers, raises, the population rate. */
export interface OmahaRiverBetRaiseReplyCell {
  n: number;
  hits: number;
  prior: number | null;
}

/**
 * What the record says about this raise; null = stand down: no record, no population rate, he has never faced such a
 * bet, or his rate one standard error low is not above the population's.
 */
export function omahaRiverBetRaiseReplyShare(
  cell: OmahaRiverBetRaiseReplyCell | null,
  qBase: number
): { q: number; rho: number; narrow: number; population: number; n: number } | null {
  if (!cell || !fin(cell.n) || !fin(cell.hits) || !fin(cell.prior) || !fin(qBase)) return null;
  if (!(cell.n > 0) || !(cell.prior > 0) || !(cell.prior < 1)) return null;
  const k = OMAHA_RIVER_BET_RAISE_REPLY_K;
  const rho = (Math.max(0, Math.min(cell.n, cell.hits)) + k * cell.prior) / (cell.n + k);
  const narrow = rho - Math.sqrt((rho * (1 - rho)) / (cell.n + k));
  if (!(narrow > cell.prior)) return null;
  const base = Math.max(0, Math.min(1, qBase));
  const q = 1 - ((1 - base) * cell.prior) / narrow;
  return {
    q: Math.max(base, Math.min(MAX_SHARE, q)),
    rho,
    narrow,
    population: cell.prior,
    n: cell.n,
  };
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const wager = (a: unknown) => a === 'bet' || a === 'raise' || a === 'all_in';

/** The node: the Horse's own first river wager, under 40% of the pot, raised once, heads-up; null outside it. */
export function omahaRiverBetRaiseReplySpotOf(
  player: SeatPlayer,
  gs: HorseGameStateV2
): { raiserSeat: number; raiserId: string | null; frac: number; game: 'plo4' | 'plo5' } | null {
  const variant = String(gs.gameVariant ?? '').toLowerCase();
  if (variant !== 'plo4' && variant !== 'plo5') return null;
  if ((player.cards ?? []).length !== (variant === 'plo5' ? 5 : 4)) return null;
  if (omahaIsTournamentMode(gs)) return null;
  if (gs.gameMode !== undefined && gs.gameMode !== 'cash') return null;
  if (gs.bombPot === true) return null;
  if (
    (gs.boardCount ?? 1) > 1 ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0
  )
    return null;
  if (gs.variantRules?.splitLow8OrBetter === true) return null;
  if (gs.bettingStructure === 'fixed_limit' || gs.allInOrFold === true || gs.wagersCapped === true)
    return null;
  if (gs.stage !== 'river' || (gs.communityCards ?? []).length !== 5) return null;
  const live = (gs.players ?? []).filter((p) => !p.is_folded && !p.is_sitting_out);
  if (live.length !== 2) return null;
  let level = 0;
  const w: { seat: number; amount: number }[] = [];
  for (const a of gs.actionHistory ?? []) {
    if (String(a.stage) !== 'river' || !wager(a.action)) continue;
    const amt = fin(a.amount) ? Math.max(0, a.amount) : 0;
    if (amt <= level + 0.005) continue;
    level = amt;
    w.push({ seat: a.seat, amount: amt });
  }
  if (w.length !== 2 || w[0]!.seat !== player.seat || w[1]!.seat === player.seat) return null;
  const bets = new Map((gs.players ?? []).map((p) => [p.seat, p.bet]));
  const faced = v81StreetWager(gs.actionHistory, 'river', bets, gs.pot);
  if (!faced || faced.bettorSeat !== w[1]!.seat) return null;
  const potAtStreet = faced.potBefore - w[0]!.amount;
  if (!(potAtStreet > 0.005)) return null;
  const frac = w[0]!.amount / potAtStreet;
  if (!(frac > 0) || !(frac < OMAHA_RIVER_BET_RAISE_REPLY_MAX_FRAC)) return null;
  const raiser = live.find((p) => p.seat === w[1]!.seat);
  return { raiserSeat: w[1]!.seat, raiserId: raiser?.user_id ?? null, frac, game: variant };
}

/** What HorseLogic hands the rule: the decision HUD read and the river verdict in its own pricing context. */
export interface OmahaRiverBetRaiseReplyDeps {
  /** the raiser's record of raising a small river first wager (decision HUD r.rBet.s); null when there is none */
  record: (raiserId: string, game: 'plo4' | 'plo5') => OmahaRiverBetRaiseReplyCell | null;
  /** the river facing-bet verdict on a spot with this read (HorseLogic's context: rake) */
  riverVerdict: (
    spot: OmahaFacingBetEvSpot,
    read: OmahaFacingBetEvRead
  ) => { call: boolean; ev: number; margin: number } | null;
}

/**
 * What happened, for the caller's receipts: 'outside' = not this node (nothing was asked); 'stand_down' = the record was
 * asked for and there is none, it is not above the population rate, or the spot could not be priced; 'fold' = priced
 * and the fold stands; 'call' = priced and the fold became the call.
 */
export type OmahaRiverBetRaiseReplyOutcome = 'outside' | 'stand_down' | 'fold' | 'call';

/**
 * The rule. A heads-up river FOLD facing a raise of the Horse's own small first wager becomes a call where what the
 * raiser's own raise rate adds to the river verdict carries the call. Anything else returns the decision given. Pure:
 * no telemetry, no random draw; the caller fires the receipts from the outcome.
 */
export function omahaRiverBetRaiseReplyRule(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  deps: OmahaRiverBetRaiseReplyDeps
): {
  decision: HorseDecision;
  outcome: OmahaRiverBetRaiseReplyOutcome;
  priced?: { q: number; rho: number; narrow: number; population: number; ev: number };
} {
  const outside = { decision, outcome: 'outside' as const };
  if (decision.action !== 'fold') return outside;
  const node = omahaRiverBetRaiseReplySpotOf(player, gs);
  if (!node || !node.raiserId) return outside;
  const s = omahaFacingBetEvSpot(player, gs);
  if (!s || s.street !== 'river' || !s.isRaise || s.bettorSeat !== node.raiserSeat) return outside;
  // a call for the whole stack stays with the rules
  if (s.allIn) return outside;
  // THE RECORD IS CONSULTED HERE: every fold at this node, a bet-time plan's fold included, asks for it.
  const share = omahaRiverBetRaiseReplyShare(deps.record(node.raiserId, node.game), s.priorBluff);
  if (!share) return { decision, outcome: 'stand_down' };
  const price = (q: number) =>
    deps.riverVerdict(s, {
      measured: false,
      betCheckedToRatio: null,
      pricedShare: q,
    } as OmahaFacingBetEvRead);
  const atHisRate = price(share.q);
  const atPopulation = price(s.priorBluff);
  if (!atHisRate || !atPopulation) return { decision, outcome: 'stand_down' };
  const priced = {
    q: share.q,
    rho: share.rho,
    narrow: share.narrow,
    population: share.population,
    ev: atHisRate.ev,
  };
  // what his record adds must carry the call
  if (!(atHisRate.ev - Math.max(0, atPopulation.ev) > atHisRate.margin))
    return { decision, outcome: 'fold', priced };
  const called: HorseDecision = { ...decision, action: 'call', amount: s.paid };
  delete called.continuationGuard;
  return { decision: called, outcome: 'call', priced };
}
