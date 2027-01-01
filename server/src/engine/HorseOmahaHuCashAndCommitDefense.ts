/**
 * Heads-Up Omaha Cash Raise-Then-Fold / Limp-Then-Fold Priced Defense (PLO4, PLO5, PLO6)
 * & Omaha Tournament Preflop Commit-Zone / Open-vs-3-Bet & SB-Limp-vs-Iso Price Floor
 * (PLO4, PLO5, PLO6, non-satellite).
 *
 * Pure, deterministic, identity-blind source module:
 *  - Zero Math.random(), zero fastRandom(), zero Date.now()
 *  - Reads opponent tendencies strictly through decisionOpponentKnowledge (never HorseMind directly)
 *  - Uses deterministic card-id equity (omahaPreflopDefenceEquity, 400 card-removal samples)
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import { variantInfo } from './HorseEval.js';
import {
  W9A_PLO_TOURNEY_OOP_FOUR_BET_MAX_SPR,
  W9A_PLO_TOURNEY_OOP_FOUR_BET_MIN_EQUITY,
  effectiveCallBubbleFactor,
  icmNonlinearRequiredEquity,
  isPlayableConnectedOrSuitedOmahaHand,
  isStructurallySelfDeadOmahaHand,
} from './HorseOmahaTournamentPreflopDiscipline.js';
export { isPlayableConnectedOrSuitedOmahaHand };
import {
  omahaPreflopDefenceEquity,
  omahaPreflopDefenceRake,
  omahaPreflopDefenceRangeWidth,
  omahaPreflopDefenceShape,
} from './HorseOmahaPreflopReraiseDefence.js';
import { preflopRaiseCount } from './HorseOmahaReraisedPot.js';
import { postedBlindSeatsOf, seatRing } from './HorseSeatRoles.js';
import { computePairwiseTournamentBubbleFactor } from './HorseTournamentStackPreservation.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';

export const OMAHA_HU_AND_COMMIT_VARIANTS: ReadonlySet<string> = new Set(['plo4', 'plo5', 'plo6']);

export function isOmahaHuCashAndCommitDefenseActive(opts: HorseDecideOpts): boolean {
  return opts.omahaOpponentLifetimeHud === true;
}

export const HU_OMAHA_CASH_OPEN_DEFEND_MAX_POT_ODDS = 0.36;
export const HU_OMAHA_CASH_LIMP_DEFEND_MAX_POT_ODDS = 0.3;
export const HU_OMAHA_CASH_FOUR_BET_MAX_SPR = 1.1;
export const HU_OMAHA_CASH_FOUR_BET_MIN_EQUITY = 0.59;
export const HU_OMAHA_CASH_MIN_SHAPE = -0.045;

/** Equilibrium-anchored 2-handed Omaha cash priors when no shared opponent evidence is held. */
export const HU_OMAHA_CASH_THREE_BET_EQUILIBRIUM_ANCHOR = 0.12;
export const HU_OMAHA_CASH_ISO_RAISE_EQUILIBRIUM_ANCHOR = 0.28;

/**
 * W9A: Lowered from `0.28` to `0.075` so ANY prior voluntary open (`2.0-3.5bb` off `10-35bb`)
 * facing a 3-bet (including `Spot #1` `3bb -> 5bb` IP getting `4:1` or `2bb -> 6bb` pot-3-bet)
 * is priced on exact card-ID Monte Carlo equity + nonlinear Malmuth-Harville ICM price instead
 * of `p.plo_commit_fold` / `V38`'s uncalibrated fixed domination bar.
 */
export const OMAHA_TOURNEY_COMMIT_MIN_EFFECTIVE_INVESTED = 0.075;
export const OMAHA_TOURNEY_COMMIT_MAX_POT_ODDS = 0.4;
export const OMAHA_TOURNEY_COMMIT_JAM_MAX_SPR = W9A_PLO_TOURNEY_OOP_FOUR_BET_MAX_SPR;
export const OMAHA_TOURNEY_COMMIT_JAM_MIN_EQUITY = 0.5;
export const OMAHA_TOURNEY_COMMIT_OOP_JAM_MIN_EQUITY = W9A_PLO_TOURNEY_OOP_FOUR_BET_MIN_EQUITY;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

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

function decisionAtMsOf(gs: HorseGameStateV2, fallbackMs: number | undefined): number {
  let latest = 0;
  const hist = gs.actionHistory;
  if (Array.isArray(hist)) {
    for (let i = hist.length - 1; i >= 0; i--) {
      const ts = hist[i]?.timestamp;
      if (fin(ts) && ts > latest) latest = ts;
    }
  }
  if (latest > 0) return latest;
  return fin(fallbackMs) && fallbackMs > 0 ? fallbackMs : 0;
}

const isRaiseAction = (action: string): boolean =>
  action === 'raise' || action === 'bet' || action === 'all_in';

function mapIsoRaiseRateToRangeWidth(rate: number): number {
  const r = fin(rate) ? clamp(rate, 0.06, 0.85) : HU_OMAHA_CASH_ISO_RAISE_EQUILIBRIUM_ANCHOR;
  // Smooth concave mapping from iso-raise rate to perceived range percentile width in [0.14, 0.68].
  return clamp(0.72 * (1 - Math.exp(-r / 0.24)), 0.14, 0.68);
}

function mapHuThreeBetRateToRangeWidth(rate: number): number {
  const r = fin(rate) ? clamp(rate, 0.01, 0.65) : HU_OMAHA_CASH_THREE_BET_EQUILIBRIUM_ANCHOR;
  // Uses HorseOmahaPreflopReraiseDefence's calibrated curve, bounded in [0.04, 0.55] so verified AA-only nits contract.
  return clamp(omahaPreflopDefenceRangeWidth(r, 2), 0.04, 0.55);
}

function potLimitMaxRaiseTo(
  pot: number,
  currentBet: number,
  toCall: number,
  heroBet: number,
  heroStack: number,
  gsMaxRaiseTo: number | null | undefined
): number {
  const potRaise = currentBet + pot + toCall;
  const heroCap = heroBet + heroStack;
  const menuCap = fin(gsMaxRaiseTo) && gsMaxRaiseTo > 0 ? gsMaxRaiseTo : heroCap;
  return Math.min(potRaise, heroCap, menuCap);
}

function buildCallOrAllInCallDecision(
  toCall: number,
  heroStack: number,
  legalActions: readonly string[] | undefined,
  thinkTime: number
): HorseDecision | null {
  const callAmt = Math.min(toCall, heroStack);
  if (!(callAmt > 0)) return null;
  const isAllInCall = callAmt >= heroStack - 1e-6;
  if (isAllInCall && (!Array.isArray(legalActions) || legalActions.includes('all_in'))) {
    return { action: 'all_in', thinkTime };
  }
  if (!Array.isArray(legalActions) || legalActions.includes('call')) {
    return { action: 'call', amount: callAmt, thinkTime };
  }
  if (Array.isArray(legalActions) && legalActions.includes('all_in')) {
    return { action: 'all_in', thinkTime };
  }
  return null;
}

/**
 * 3a. Heads-Up Omaha Cash (`PLO4`, `PLO5`, `PLO6`, `activePlayers === 2`, `!isTournament`):
 * Prices 2-handed button open facing BB 3-bet (`potOdds <= 0.36`) and SB limp facing BB iso-raise
 * (`potOdds <= 0.30`) using deterministic card-id equity conditioned on `decisionOpponentKnowledge`.
 */
export function evaluateOmahaHuCashPreflopDefense(input: {
  readonly decision: HorseDecision;
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly opts: HorseDecideOpts;
}): HorseDecision | null {
  const { decision, player, gs, opts } = input;
  if (decision.action !== 'fold' || gs.stage !== 'preflop') return null;

  const variant = String(gs.gameVariant ?? '').toLowerCase();
  if (!OMAHA_HU_AND_COMMIT_VARIANTS.has(variant)) return null;

  const hole = player.cards ?? [];
  if (hole.length < 4 || hole.length > 6) return null;
  const isHiLo = gs.variantRules
    ? gs.variantRules.splitLow8OrBetter
    : variantInfo(gs.gameVariant).isHiLo;
  if (isHiLo) return null;
  if (gs.bombPot === true || gs.allInOrFold === true) return null;
  if ((gs.communityCards2?.length ?? 0) > 0 || (gs.communityCards3?.length ?? 0) > 0) return null;

  const players = gs.players ?? [];
  const activeSeats = players.filter((p) => !p.is_sitting_out || p.is_all_in);
  const dealtCount =
    Array.isArray(gs.dealtSeatIds) && gs.dealtSeatIds.length > 0
      ? gs.dealtSeatIds.length
      : activeSeats.length;
  const unfoldedSeats = activeSeats.filter((p) => !p.is_folded);
  if (dealtCount !== 2 || unfoldedSeats.length !== 2) return null;

  const villain = unfoldedSeats.find((p) => p.seat !== player.seat);
  if (!villain) return null;

  const stack = fin(player.stack) ? Math.max(0, player.stack) : 0;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const currentBet = fin(gs.currentBet) ? Math.max(0, gs.currentBet) : 0;
  const toCall = fin(gs.toCall) ? Math.max(0, gs.toCall) : Math.max(0, currentBet - heroBet);
  const pot = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
  if (!(toCall > 0.005) || !(stack > 0) || !(pot > 0)) return null;

  const history = gs.actionHistory ?? [];
  const raises = preflopRaiseCount(history);
  if (raises !== 1 && raises !== 2) return null;

  // Verify last raiser is villain and inspect Hero's prior voluntary preflop action.
  let heroRaised = false;
  let heroLimped = false;
  let lastRaiserSeat = -1;
  for (const act of history) {
    if (act.stage !== 'preflop') continue;
    if (isRaiseAction(act.action)) {
      if (act.seat === player.seat) heroRaised = true;
      lastRaiserSeat = act.seat;
    } else if (act.action === 'call' && act.seat === player.seat) {
      heroLimped = true;
    }
  }
  if (lastRaiserSeat !== villain.seat) return null;

  // Determine postflop position: in 2-handed play, dealer/button (SB) acts last postflop (IP).
  const dealtSeatNums = activeSeats.map((p) => p.seat).sort((a, b) => a - b);
  const ring = seatRing(
    gs.dealerSeat ?? player.seat,
    dealtSeatNums,
    postedBlindSeatsOf(gs, dealtSeatNums)
  );
  const heroRingIdx = ring.indexOf(player.seat);
  const villainRingIdx = ring.indexOf(villain.seat);
  const inPosition =
    heroRingIdx >= 0 && villainRingIdx >= 0
      ? heroRingIdx > villainRingIdx
      : player.seat === gs.dealerSeat;

  const isButtonOpenFacingThreeBet = raises === 2 && heroRaised && inPosition;
  const isSbLimpFacingIsoRaise = raises === 1 && heroLimped && !heroRaised;
  if (!isButtonOpenFacingThreeBet && !isSbLimpFacingIsoRaise) return null;

  const call = Math.min(toCall, stack);
  const grossPotAfterCall = pot + call;
  const rawPotOdds = call / grossPotAfterCall;
  const maxPotOdds = isButtonOpenFacingThreeBet
    ? HU_OMAHA_CASH_OPEN_DEFEND_MAX_POT_ODDS
    : HU_OMAHA_CASH_LIMP_DEFEND_MAX_POT_ODDS;
  if (rawPotOdds > maxPotOdds + 1e-9) return null;

  if (!isPlayableConnectedOrSuitedOmahaHand(hole)) return null;

  const rake = omahaPreflopDefenceRake(grossPotAfterCall, bb, gs.rakeConfig, 2);
  const netPotAfterCall = Math.max(call + 1e-6, grossPotAfterCall - rake);
  const effectivePotOdds = call / netPotAfterCall;

  const atMs = decisionAtMsOf(gs, opts.decisionTimeMs);
  let villainWidth: number;
  if (isButtonOpenFacingThreeBet) {
    const read3Bet =
      opts.mind !== false && villain.user_id
        ? decisionOpponentKnowledge(villain.user_id, 'omaha.cash.threeBet', {
            prior: HU_OMAHA_CASH_THREE_BET_EQUILIBRIUM_ANCHOR,
            atMs,
          })
        : null;
    const rate = read3Bet ? read3Bet.p : HU_OMAHA_CASH_THREE_BET_EQUILIBRIUM_ANCHOR;
    villainWidth = mapHuThreeBetRateToRangeWidth(rate);
  } else {
    const readPfr =
      opts.mind !== false && villain.user_id
        ? decisionOpponentKnowledge(villain.user_id, 'omaha.cash.preflopRaise', {
            prior: HU_OMAHA_CASH_ISO_RAISE_EQUILIBRIUM_ANCHOR,
            atMs,
          })
        : null;
    const rate = readPfr ? readPfr.p : HU_OMAHA_CASH_ISO_RAISE_EQUILIBRIUM_ANCHOR;
    villainWidth = mapIsoRaiseRateToRangeWidth(rate);
  }

  const equity = omahaPreflopDefenceEquity(hole, player.knownDeadCards ?? [], villainWidth);
  if (equity === null || !fin(equity)) return null;

  const villainBehind = fin(villain.stack) ? Math.max(0, villain.stack) : 0;
  const effBehindAfterCall = Math.max(0, Math.min(stack - call, villainBehind));
  const sprAfterCall = effBehindAfterCall / grossPotAfterCall;
  const depthFactor = clamp(sprAfterCall / 3, 0, 1);
  const cardCardMargin = 0.02 * Math.max(0, hole.length - 4);
  const baseMargin = isButtonOpenFacingThreeBet
    ? 0.015 + cardCardMargin
    : (inPosition ? 0.022 : 0.045) + cardCardMargin;
  const shapeCredit = clamp(omahaPreflopDefenceShape(hole) * 0.25, -0.015, 0.015);
  const realizationMargin = Math.max(0.005, baseMargin * depthFactor - shapeCredit);

  if (equity + 1e-9 < effectivePotOdds + realizationMargin) {
    return null;
  }

  // Coordinated premium 4-bet commitment when shallow SPR in position facing a non-tiny 3-bet:
  if (
    isButtonOpenFacingThreeBet &&
    rawPotOdds > 0.15 &&
    villainBehind > 0.005 &&
    stack > call + bb * 0.5 &&
    sprAfterCall <= HU_OMAHA_CASH_FOUR_BET_MAX_SPR &&
    equity >= HU_OMAHA_CASH_FOUR_BET_MIN_EQUITY + cardCardMargin
  ) {
    const raiseTo = potLimitMaxRaiseTo(pot, currentBet, call, heroBet, stack, gs.maxRaiseTo);
    const minTo = fin(gs.minRaiseTo) ? gs.minRaiseTo : currentBet + call;
    const legal = gs.legalActions;
    if (
      raiseTo >= minTo - 1e-6 &&
      raiseTo > currentBet + 1e-6 &&
      (!Array.isArray(legal) || legal.includes('raise') || legal.includes('all_in'))
    ) {
      if (
        raiseTo >= (heroBet + stack) * 0.95 &&
        (!Array.isArray(legal) || legal.includes('all_in'))
      ) {
        return { action: 'all_in', thinkTime: decision.thinkTime };
      }
      if (!Array.isArray(legal) || legal.includes('raise')) {
        return { action: 'raise', amount: raiseTo, thinkTime: decision.thinkTime };
      }
    }
  }

  return buildCallOrAllInCallDecision(toCall, stack, gs.legalActions, decision.thinkTime);
}

/**
 * 3b. Omaha Tournament Preflop Open-vs-3-Bet, SB-Limp-vs-Iso, & Commit-Zone Price Floor
 * (`PLO4`, `PLO5`, `PLO6`, `isTournament && !isSatellite`):
 *  - Rescues fixed-bar folds (`p.plo_commit_fold`, `p.three_bet_faced_fold`, `p.fold_to_open`,
 *    and `V38` domination-padded `p.price_fold`) across `PLO4`, `PLO5`, and `PLO6` tournaments
 *    whenever Hero already voluntarily opened (`investedEffectiveShare >= 0.075`) or completed SB
 *    facing a single iso-raise IP, and Hero's deterministic card-ID equity (`omahaPreflopDefenceEquity`)
 *    clears exact nonlinear Malmuth-Harville `(potOdds * effBF) / (1 + potOdds * (effBF - 1)) + postflopMargin`.
 *  - Upgrades `sprAfterCall < 0.45` OOP continuations with `equity >= 0.48 + icmMargin` (and IP
 *    continuations with `equity >= 0.50 + icmMargin`) to pot-4-bet commitment when `allowCommitRaise`
 *    is permitted on the active route.
 */
export function evaluateOmahaTournamentCommitZonePriceFloor(input: {
  readonly decision: HorseDecision;
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly trustedTournament: NonNullable<HorseGameStateV2['tournament']> | undefined;
  readonly icmRiskPremium: number;
  readonly allowCommitRaise: boolean;
  readonly opts: HorseDecideOpts;
}): HorseDecision | null {
  const { decision, player, gs, trustedTournament, icmRiskPremium, allowCommitRaise, opts } = input;
  if (decision.action !== 'fold' || gs.stage !== 'preflop') return null;

  // One owner per decision when the dedicated commit-zone reraise option is explicitly enabled.
  if (opts.omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced === true) return null;

  const variant = String(gs.gameVariant ?? '').toLowerCase();
  if (!OMAHA_HU_AND_COMMIT_VARIANTS.has(variant)) return null;

  const hole = player.cards ?? [];
  if (hole.length < 4 || hole.length > 6) return null;
  const isHiLo = gs.variantRules
    ? gs.variantRules.splitLow8OrBetter
    : variantInfo(gs.gameVariant).isHiLo;
  if (isHiLo) return null;
  if (gs.bombPot === true || gs.allInOrFold === true) return null;
  if ((gs.communityCards2?.length ?? 0) > 0 || (gs.communityCards3?.length ?? 0) > 0) return null;

  // Must have a verified non-satellite tournament context (stands aside in satellites or unknown kind).
  if (!trustedTournament || trustedTournament.satellite === true) return null;
  const statusField = (trustedTournament as { status?: unknown }).status;
  if (statusField !== undefined && statusField !== 'captured') return null;
  if (trustedTournament.satellite !== false) return null;

  const stack = fin(player.stack) ? Math.max(0, player.stack) : 0;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const currentBet = fin(gs.currentBet) ? Math.max(0, gs.currentBet) : 0;
  const toCall = fin(gs.toCall) ? Math.max(0, gs.toCall) : Math.max(0, currentBet - heroBet);
  const pot = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
  if (!(toCall > 0.005) || !(stack > 0) || !(pot > 0) || !(heroBet > 0)) return null;

  const history = gs.actionHistory ?? [];
  const raises = preflopRaiseCount(history);
  if (raises < 1) return null;

  let heroRaised = false;
  let heroLimped = false;
  let lastRaiserSeat = -1;
  for (const act of history) {
    if (act.stage !== 'preflop') continue;
    if (isRaiseAction(act.action)) {
      if (act.seat === player.seat) heroRaised = true;
      lastRaiserSeat = act.seat;
    } else if (act.action === 'call' && act.seat === player.seat) {
      heroLimped = true;
    }
  }
  const heroVoluntarilyInvested = heroRaised || heroLimped;
  if (!heroVoluntarilyInvested || lastRaiserSeat < 0 || lastRaiserSeat === player.seat) {
    return null;
  }

  const players = gs.players ?? [];
  const raiser = players.find((p) => p.seat === lastRaiserSeat && !p.is_folded);
  if (!raiser) return null;

  // Heads-up in the active pot so pairwise range equity is exact.
  const othersLive = players.filter(
    (p) =>
      p.seat !== player.seat &&
      p.seat !== raiser.seat &&
      !p.is_folded &&
      (!p.is_sitting_out || p.is_all_in)
  );
  if (othersLive.length > 0) return null;

  const activeSeats = players.filter((p) => !p.is_sitting_out || p.is_all_in);
  const dealtSeatNums = activeSeats.map((p) => p.seat).sort((a, b) => a - b);
  const ring = seatRing(
    gs.dealerSeat ?? player.seat,
    dealtSeatNums,
    postedBlindSeatsOf(gs, dealtSeatNums)
  );
  const heroRingIdx = ring.indexOf(player.seat);
  const raiserRingIdx = ring.indexOf(raiser.seat);
  const inPosition =
    heroRingIdx >= 0 && raiserRingIdx >= 0
      ? heroRingIdx > raiserRingIdx
      : player.seat === gs.dealerSeat;

  // `raises === 1` applies strictly to SB limper IP facing BB iso-raise; `raises >= 2` applies to any voluntary open/call facing a 3-bet+.
  const isSbLimpFacingIso = raises === 1 && heroLimped && !heroRaised && inPosition;
  if (raises === 1 && !isSbLimpFacingIso) return null;

  const heroTotal = stack + heroBet;
  const raiserStack = fin(raiser.stack) ? Math.max(0, raiser.stack) : 0;
  const raiserBet = fin(raiser.bet) ? Math.max(0, raiser.bet) : currentBet;
  const raiserTotal = raiserStack + raiserBet;
  const effectiveStack = Math.min(heroTotal, raiserTotal);
  if (!(effectiveStack > 0)) return null;

  const investedEffectiveShare = Math.min(heroBet, effectiveStack) / effectiveStack;
  if (
    !isSbLimpFacingIso &&
    investedEffectiveShare + 1e-9 < OMAHA_TOURNEY_COMMIT_MIN_EFFECTIVE_INVESTED
  ) {
    return null;
  }

  const call = Math.min(toCall, stack);
  const potAfterCall = pot + call;
  const potOdds = call / potAfterCall;
  const maxAllowedPotOdds = isSbLimpFacingIso
    ? 0.34
    : investedEffectiveShare >= 0.22
      ? OMAHA_TOURNEY_COMMIT_MAX_POT_ODDS
      : 0.37;
  if (potOdds > maxAllowedPotOdds + 1e-9) {
    return null;
  }

  if (isStructurallySelfDeadOmahaHand(hole)) return null;
  const playable = isPlayableConnectedOrSuitedOmahaHand(hole);
  if (
    !playable &&
    investedEffectiveShare < 0.25 &&
    !(inPosition && potOdds <= 0.21 && raises >= 2)
  ) {
    return null;
  }

  // Opponent reraise / iso-raise range width conditioned on shared read when available, anchored to equilibrium.
  const atMs = decisionAtMsOf(gs, opts.decisionTimeMs);
  let villainWidth: number;
  if (isSbLimpFacingIso) {
    const baseIsoPrior = HU_OMAHA_CASH_ISO_RAISE_EQUILIBRIUM_ANCHOR;
    const readIso =
      opts.mind !== false && raiser.user_id
        ? decisionOpponentKnowledge(raiser.user_id, 'omaha.tournament.preflopRaise', {
            prior: baseIsoPrior,
            atMs,
          })
        : null;
    villainWidth = mapIsoRaiseRateToRangeWidth(readIso ? readIso.p : baseIsoPrior);
  } else {
    const baseThreeBetPrior =
      activeSeats.length <= 2 ? 0.11 : activeSeats.length === 3 ? 0.09 : 0.075;
    const read3Bet =
      opts.mind !== false && raiser.user_id
        ? decisionOpponentKnowledge(raiser.user_id, 'omaha.tournament.threeBet', {
            prior: baseThreeBetPrior,
            atMs,
          })
        : null;
    const reraiseRate = read3Bet ? read3Bet.p : baseThreeBetPrior;
    villainWidth = clamp(omahaPreflopDefenceRangeWidth(reraiseRate, raises), 0.08, 0.52);
  }

  const equity = omahaPreflopDefenceEquity(hole, player.knownDeadCards ?? [], villainWidth);
  if (equity === null || !fin(equity)) return null;

  const effBehindAfterCall = Math.max(0, Math.min(stack - call, raiserStack));
  const sprAfterCall = effBehindAfterCall / potAfterCall;

  // Compute exact pairwise Malmuth-Harville ICM required equity when full tournament ladder is present;
  // fall back smoothly to risk-scaled icmRiskPremium for minimal test stubs lacking payout ladders.
  let icmRequiredEq = potOdds;
  const hasFullLadder =
    Array.isArray(trustedTournament.payoutPct) &&
    trustedTournament.payoutPct.length >= 2 &&
    (trustedTournament.spotsPaid ?? trustedTournament.payoutPct.length) >= 2;
  if (hasFullLadder) {
    const bfRead = computePairwiseTournamentBubbleFactor({
      gs,
      tournament: trustedTournament,
      heroUserId: player.user_id,
      heroTotalChips: heroTotal,
      opponentUserId: raiser.user_id,
      opponentTotalChips: raiserTotal,
      riskChips: Math.min(heroTotal, raiserTotal),
    });
    const callBf = effectiveCallBubbleFactor(bfRead.bubbleFactor, call, stack, heroTotal);
    icmRequiredEq = icmNonlinearRequiredEquity(potOdds, callBf);
  } else if (fin(icmRiskPremium) && icmRiskPremium > 0) {
    const riskShare = clamp(call / Math.max(1, heroTotal), 0, 1);
    icmRequiredEq = clamp(potOdds + icmRiskPremium * Math.sqrt(riskShare), 0, 0.98);
  }
  const icmMargin = Math.max(0, icmRequiredEq - potOdds);

  const shapeCredit = clamp(omahaPreflopDefenceShape(hole) * 0.25, -0.015, 0.015);
  const postflopMargin = Math.max(
    0,
    clamp(sprAfterCall, 0, 1.2) *
      ((inPosition ? 0.014 : 0.042) + 0.008 * Math.max(0, hole.length - 4)) -
      shapeCredit
  );

  if (equity + 1e-9 < icmRequiredEq + postflopMargin) {
    return null;
  }

  // Upgrade `sprAfterCall < 0.45` OOP dead flats (`>= 0.48 + icmMargin`) and shallow IP commits (`>= 0.50 + icmMargin`)
  // to pot-4-bet commitment whenever `allowCommitRaise` is permitted on the active reference route.
  const minFourBetEq =
    (inPosition ? OMAHA_TOURNEY_COMMIT_JAM_MIN_EQUITY : OMAHA_TOURNEY_COMMIT_OOP_JAM_MIN_EQUITY) +
    icmMargin;
  if (
    allowCommitRaise &&
    !isSbLimpFacingIso &&
    potOdds > 0.15 &&
    sprAfterCall < OMAHA_TOURNEY_COMMIT_JAM_MAX_SPR &&
    raiserStack > 0.005 &&
    stack > call + 0.005 &&
    equity + 1e-9 >= minFourBetEq
  ) {
    const raiseTo = potLimitMaxRaiseTo(pot, currentBet, call, heroBet, stack, gs.maxRaiseTo);
    const minTo = fin(gs.minRaiseTo) ? gs.minRaiseTo : currentBet + call;
    const legal = gs.legalActions;
    if (
      raiseTo >= minTo - 1e-6 &&
      raiseTo > currentBet + 1e-6 &&
      (!Array.isArray(legal) || legal.includes('raise') || legal.includes('all_in'))
    ) {
      if (
        raiseTo >= (heroBet + stack) * 0.95 &&
        (!Array.isArray(legal) || legal.includes('all_in'))
      ) {
        return { action: 'all_in', thinkTime: decision.thinkTime };
      }
      if (!Array.isArray(legal) || legal.includes('raise')) {
        return { action: 'raise', amount: raiseTo, thinkTime: decision.thinkTime };
      }
    }
  }

  return buildCallOrAllInCallDecision(toCall, stack, gs.legalActions, decision.thinkTime);
}
