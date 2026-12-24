/**
 * THE REPLY TO A RAISE OF THE HORSE'S OWN SMALL BET READS THE RAISER'S RAISE RATE
 * (omahaSmallBetRaiseReplyReadsRaiseRate; PLO/NLH Strategy lane lead-24 worker raiseresp25, 2026-12-22; default OFF, read
 * `=== true`).
 *
 * WHY (docs/horse-root-causes.d/a-bet-time-plan-folded-without-the-raisers-raise-rate.md). When a Horse's small flop or
 * turn bet is raised, the fold is decided by a plan fixed at bet time (the V23 raise-response plan: fold to a raise when
 * the bet-time equity is under 0.33) and, after it, by the street's facing-bet price with one stated non-value share for
 * every raiser. How often THIS opponent raises small bets was not an input. Against raisers at the population rate those
 * folds are right on actual cards (PLO5 turn -20.7 +/- 4.9 bb a fold, PLO4 turn -19.0 +/- 2.3, flop -7.2 / -4.2; Dec
 * 14-22, n 17 / 128 / 95 / 808). Against a raiser whose record is far above the population rate (turn 21.6% of 1,185
 * faced small bets against 10.8%; flop 17.0% of 2,443 against 12.0%) the Horses folded 86% on the turn and 60% on the
 * flop, and his shown raising hands were non-value 67% (turn, n 12) and 54% (flop, n 50) of the time against 8% and 14%
 * for raisers at the population rate.
 *
 * WHAT. PLO4/PLO5 cash, one board, high only, no bomb pot, pot limit; the flop or the turn; HEADS-UP; the Horse made the
 * street's first wager, under 40% of the pot before it (the record's own size bucket); the other player raised it once;
 * the call does not commit the whole stack; the answer every rule arrived at is a FOLD. Then:
 *   rho    = the raiser's own public rate of raising a first wager of that size on that street: the decision record the
 *            engine's main thread attaches to every decision (opponent HUD cell f.rBet.s / t.rBet.s), shrunk to the
 *            population rate by the record's own weight n / (n + k). No sample threshold.
 *   narrow = rho minus one standard error. STAND DOWN (the fold stands, nothing is priced) with no decision record, no
 *            record of him, or narrow at or below the population rate.
 *   q      = 1 - (1 - q_base) x population rate / narrow: his value raises come at the population's rate, the raises above
 *            it are the non-value part. q_base is the street verdict's own non-value share for a raise, so at the
 *            population rate the price is the price the rules already used. (Measured: the non-value share of the excess
 *            raises is at least this; the fitted coefficient was above 1 on both streets and is held at 1.)
 *   price  = the street's own exact facing-bet verdict (flop omahaFlopFacingBetEvVerdict, turn omahaFacingBetEvVerdict)
 *            with that q: equity against the range, the pot, the call, rake, the chips left behind. Out of position counts
 *            against the call: the turn realization out of position keeps the engine's in-position / out-of-position
 *            ratio below the chips-behind ceiling that otherwise makes the two seats equal.
 * Where the price calls, the Horse calls. Fold -> call only: never a raise, never call -> fold, never a whole-stack call.
 * The same arithmetic for every raiser: no person/Horse flag, no account, no name, no unshown card.
 *
 * What it takes from its neighbours. From omahaRaisedOwnBetReadsRaiserRecord (OFF, Evidence NOT MET): the node finder
 * and the excess-over-population form of q. It differs where that option's record shows it failed or stopped: no price is
 * made without a record above the population rate (version 2 priced the prior alone); the prior is the population rate
 * the record itself is shrunk to (not a people-only table); q is not capped at the call's indifference share (that cap
 * removed every turn call); small bets only; position is priced. From omahaSmallBetIsPriced (OFF): nothing in code. Its
 * raise shares are keyed by the opponent's kind (a person or a Horse); this option reads the opponent's own record
 * instead, which is the form the owner's order requires.
 */
import type { HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  omahaFlopFacingBetEvSpot,
  omahaFlopFacingBetEvVerdict,
} from './HorseOmahaFlopFacingBetEv.js';
import {
  omahaFacingBetEvSpot,
  type OmahaFacingBetEvRead,
  type OmahaFacingBetEvSpot,
} from './HorseOmahaFacingBetEv.js';
import {
  OMAHA_BET_RAISE_REPLY_MAX_FRAC,
  omahaBetRaiseReplyShareAtSize,
  type OmahaBetRaiseReplyBand,
  type OmahaBetRaiseReplyCell,
} from './HorseOmahaBetRaiseReplyAtSize.js';
import { omahaRaisedOwnBetSpotOf } from './HorseOmahaRaisedOwnBetRecord.js';
import { OMAHA_RERAISED_FLOP_FOLD_RIVERS } from './HorseOmahaReraisedFlopFoldPriced.js';

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The raiser's record as the decision HUD reads it (OpponentHud.hudStat): shrunk rate, opportunities, k, the prior. */
export interface OmahaSmallBetRaiseReplyRecord {
  p: number | null;
  n: number;
  k: number;
  prior: number | null;
}

/** What the record says about this raise; null = stand down (no record, or not above the population rate). */
export function omahaSmallBetRaiseReplyShare(
  record: OmahaSmallBetRaiseReplyRecord | null,
  qBase: number
): { q: number; rho: number; narrow: number; population: number; n: number } | null {
  if (!record || !fin(record.p) || !fin(record.prior) || !fin(record.n) || !fin(record.k))
    return null;
  if (!(record.n > 0) || !(record.prior > 0) || !(record.prior < 1) || !fin(qBase)) return null;
  const rho = Math.max(0, Math.min(1, record.p));
  const weight = record.n + Math.max(0, record.k);
  const se = Math.sqrt((rho * (1 - rho)) / weight);
  const narrow = rho - se;
  if (!(narrow > record.prior)) return null;
  const base = Math.max(0, Math.min(1, qBase));
  const q = 1 - ((1 - base) * record.prior) / narrow;
  return {
    q: Math.max(base, Math.min(0.98, q)),
    rho,
    narrow,
    population: record.prior,
    n: record.n,
  };
}

/** What HorseLogic hands the rule: the decision HUD read and its own pricing context. */
export interface OmahaSmallBetRaiseReplyDeps {
  /** the raiser's record of raising a small first wager on this street (decision HUD); null when there is none */
  record: (
    raiserId: string,
    game: 'plo4' | 'plo5',
    street: 'flop' | 'turn'
  ) => OmahaSmallBetRaiseReplyRecord | null;
  /**
   * omahaBetRaiseReplyReadsRateAtBetSize: the same record, cell by cell. Present = the rate is read at the bet's own size
   * (HorseOmahaBetRaiseReplyAtSize.ts) the node reaches to 75% of the pot and is the flop alone; absent = the small cell alone, under 40%.
   */
  recordAtSize?: (
    raiserId: string,
    game: 'plo4' | 'plo5',
    band: OmahaBetRaiseReplyBand
  ) => OmahaBetRaiseReplyCell | null;
  rake: number;
  inPosition: boolean;
  /** the turn facing-bet verdict on a spot with this read (HorseLogic's context: rake, the position's realization) */
  turnVerdict: (
    spot: OmahaFacingBetEvSpot,
    read: OmahaFacingBetEvRead
  ) => { call: boolean; ev: number; margin: number } | null;
}

/**
 * What happened, for the caller's receipts: 'outside' = not this node (nothing was asked); 'stand_down' = the record was
 * asked for and there is none, it is not above the population rate, or the spot could not be priced; 'fold' = priced
 * and the fold stands; 'call' = priced and the fold became the call.
 */
export type OmahaSmallBetRaiseReplyOutcome = 'outside' | 'stand_down' | 'fold' | 'call';

/**
 * The rule. A heads-up flop/turn FOLD facing a raise of the Horse's own small first wager becomes a call where the
 * street's verdict calls against the range the raiser's own raise rate implies. Anything else returns the decision given.
 * Pure: no telemetry, no random draw; the caller fires the receipts from the outcome.
 */
export function omahaSmallBetRaiseReplyRule(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  deps: OmahaSmallBetRaiseReplyDeps
): { decision: HorseDecision; outcome: OmahaSmallBetRaiseReplyOutcome } {
  const outside = { decision, outcome: 'outside' as const };
  if (decision.action !== 'fold') return outside;
  const spot = omahaRaisedOwnBetSpotOf(player, gs);
  if (!spot || !spot.raiserId) return outside;
  const recordAtSize = deps.recordAtSize;
  // read at the bet's own size: the flop only (the turn has no evidence for it), up to 75% of the pot
  if (
    recordAtSize
      ? spot.street !== 'flop' || !(spot.frac < OMAHA_BET_RAISE_REPLY_MAX_FRAC)
      : spot.band !== 's'
  )
    return outside;
  const flopSpot = spot.street === 'flop' ? omahaFlopFacingBetEvSpot(player, gs) : null;
  const turnSpot = spot.street === 'turn' ? omahaFacingBetEvSpot(player, gs) : null;
  const s = flopSpot ?? turnSpot;
  if (!s || !s.isRaise || (turnSpot && turnSpot.street !== 'turn')) return outside;
  // a call for the whole stack stays with the rules
  if (s.allIn) return outside;
  // THE RECORD IS CONSULTED HERE: every fold at this node, the bet-time plan's fold included, asks for it.
  const { raiserId, game, street } = spot;
  const share = recordAtSize
    ? omahaBetRaiseReplyShareAtSize(
        {
          s: recordAtSize(raiserId, game, 's'),
          m: recordAtSize(raiserId, game, 'm'),
        },
        spot.frac,
        s.priorBluff
      )
    : omahaSmallBetRaiseReplyShare(deps.record(raiserId, game, street), s.priorBluff);
  if (!share) return { decision, outcome: 'stand_down' };
  const price = (q: number): { call: boolean; ev: number; margin: number } | null => {
    const read = {
      measured: false,
      betCheckedToRatio: null,
      pricedShare: q,
    } as OmahaFacingBetEvRead;
    if (flopSpot)
      return omahaFlopFacingBetEvVerdict(
        flopSpot,
        player.cards ?? [],
        gs.communityCards ?? [],
        player.knownDeadCards ?? [],
        read,
        {
          rake: deps.rake,
          inPosition: deps.inPosition,
          riversPerTurn: OMAHA_RERAISED_FLOP_FOLD_RIVERS,
        }
      );
    return turnSpot ? deps.turnVerdict(turnSpot, read) : null;
  };
  const priced = price(share.q);
  let calls = priced ? priced.call : null;
  if (priced && calls && recordAtSize) {
    // What the raiser's record ADDS must carry the call: the price at his rate, less what the same price already finds at
    // the population rate, has to beat the margin. Where it calls at the population rate too, the rules folded for a reason
    // that is not his raise rate, and a record a hair above the population must not overturn it.
    const atPopulation = price(s.priorBluff);
    if (!atPopulation) calls = null;
    else calls = priced.ev - Math.max(0, atPopulation.ev) > priced.margin;
  }
  if (calls === null) return { decision, outcome: 'stand_down' };
  if (!calls) return { decision, outcome: 'fold' };
  const called: HorseDecision = { ...decision, action: 'call', amount: s.paid };
  delete called.continuationGuard;
  return { decision: called, outcome: 'call' };
}
