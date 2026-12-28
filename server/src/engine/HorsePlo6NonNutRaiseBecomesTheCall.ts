/**
 * plo6NonNutRaiseBecomesTheCall (default OFF, read `=== true`; PLO lane worker bettor3 for lead-28, 2026-12-28).
 * Root cause: docs/horse-root-causes.d/plo6-never-had-the-two-raise-rules.md.
 *
 * THE DEFECT. The owner's two standing raise rules (2026-11-15: a hand that is not the nuts does not raise the turn or
 * the river; a draw does not raise out of position) were written behind the PLO4/PLO5 game gate. PLO6 enters that gate
 * only with omahaStrategyInPlo6, which is held off because it opens 27 options at once. So neither rule ever ran with
 * six cards, in cash or in a tournament, although both read only the Horse's own hand and the board and need no number
 * measured for six cards.
 *
 * THE RULE. PLO6 high, one board, facing a wager after the flop, any number of opponents, cash and tournaments: a raise
 * (an all-in for more than the call included) becomes the CALL when
 *  (a) turn or river: the hand is not in the nut class the PLO4/PLO5 rule keeps (omahaNutClassNow) and is not the combo
 *      draw in position that rule allows on the turn; or
 *  (b) flop or turn, out of position: the hand is a draw the PLO4/PLO5 bar names (omahaDrawRaiseBar: below two pair and
 *      a set, with a flush draw or eight or more straight outs).
 * ONE DIFFERENCE from four and five cards: never a fold. There the raise is handed to an exact price; for six cards the
 * turn has none, and its stand-in (fold at a third of the pot) would fold hands good enough to raise.
 *
 * It only restrains: no fold, no bet, no other size. Not a bomb pot, not All-In-Or-Fold, not Lightning, not Hi-Lo.
 * Reads no opponent, no identity, no random draw; an error leaves the decision as it was and is reported by the caller.
 */
import type { HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { variantInfo } from './HorseEval.js';
import { omahaDrawRaiseBar } from './HorseOmahaBigDrawAggression.js';
import { omahaNutClassNow } from './HorseOmahaMadeHandDefense.js';
import { withOmahaStrategyGameScope } from './HorseOmahaStrategyGame.js';
import {
  type OmahaRaiseNeedsNutsScope,
  omahaDecisionRaises,
  omahaRaiseNeedsNutsCall,
  omahaRaiseNeedsNutsInPosition,
  omahaRaiseNeedsNutsToCall,
  omahaTurnComboDrawRaisePermitted,
} from './HorseOmahaTurnRiverRaiseNeedsNuts.js';

export type Plo6RaiseRefusal = 'not_the_nuts' | 'draw_out_of_position';

const finite = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const SIX_CARDS = Object.freeze({ plo6: true });

/** The public spot, or null outside it. */
export function plo6RaiseSpot(
  player: SeatPlayer,
  gs: HorseGameStateV2
): (Omit<OmahaRaiseNeedsNutsScope, 'street'> & { street: 'flop' | 'turn' | 'river' }) | null {
  if (String(gs.gameVariant ?? '').toLowerCase() !== 'plo6') return null;
  const vi = variantInfo('plo6');
  if (gs.bettingStructure === 'fixed_limit') return null;
  if (gs.variantRules ? gs.variantRules.splitLow8OrBetter === true : vi.isHiLo) return null;
  if (
    (gs.boardCount ?? 1) !== 1 ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0 ||
    gs.bombPot === true ||
    gs.allInOrFold === true
  )
    return null;
  if (
    (gs as { publicMemoryDomain?: { speed?: string } | null }).publicMemoryDomain?.speed ===
    'lightning'
  )
    return null;
  const street = gs.stage;
  if (street !== 'flop' && street !== 'turn' && street !== 'river') return null;
  const cards = street === 'flop' ? 3 : street === 'turn' ? 4 : 5;
  if ((gs.communityCards ?? []).length !== cards) return null;
  if (!Array.isArray(player.cards) || player.cards.length !== vi.holeCount) return null;
  if (player.is_folded || player.is_all_in || player.is_sitting_out) return null;
  const toCall = omahaRaiseNeedsNutsToCall(player, gs);
  const stack = Math.max(0, finite(player.stack));
  if (!(toCall > 0.005) || !(stack > 0)) return null;
  // no call on offer: neither the rule nor its receipt check may answer with one
  if (Array.isArray(gs.legalActions) && !gs.legalActions.includes('call')) return null;
  const paid = Math.min(stack, toCall);
  return {
    street,
    toCall,
    paid,
    allIn: stack <= toCall + 0.005,
    potAfterCall: Math.max(0, Math.max(0, finite(gs.pot)) - (toCall - paid)) + paid,
    inPosition: omahaRaiseNeedsNutsInPosition(player, gs),
  };
}

/** An all-in that puts in more than the call. One that does not IS the call, and the rule hands it back like one. */
export function plo6AllInRaises(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2
): boolean {
  return (
    decision.action === 'all_in' &&
    Math.max(0, finite(player.stack)) > omahaRaiseNeedsNutsToCall(player, gs) + 0.005
  );
}

/** Why a raise of this hand in this spot does not stand, or null when it does. */
export function plo6RaiseRefusal(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  spot: NonNullable<ReturnType<typeof plo6RaiseSpot>>
): Plo6RaiseRefusal | null {
  if (spot.street !== 'river' && !spot.inPosition) {
    const bar = withOmahaStrategyGameScope(SIX_CARDS, () =>
      omahaDrawRaiseBar({
        variant: 'plo6',
        street: spot.street,
        hole: player.cards ?? [],
        board: gs.communityCards ?? [],
        dead: player.knownDeadCards ?? [],
        inPosition: false,
        hiLo: false,
        multiBoard: false,
        bombPot: false,
        tournament: false,
        allInOrFold: false,
      })
    );
    if (bar === 'out_of_position') return 'draw_out_of_position';
  }
  if (spot.street === 'flop') return null;
  const scope: OmahaRaiseNeedsNutsScope = { ...spot, street: spot.street };
  if (omahaNutClassNow(player, gs)) return null;
  if (omahaTurnComboDrawRaisePermitted(player, gs, scope)) return null;
  return 'not_the_nuts';
}

/** The call in place of the raise with the reason, or null when the decision stands. */
export function plo6NonNutRaiseBecomesTheCall(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2
): { decision: HorseDecision; why: Plo6RaiseRefusal } | null {
  if (decision.action !== 'raise' && decision.action !== 'bet' && decision.action !== 'all_in')
    return null;
  const spot = plo6RaiseSpot(player, gs);
  if (spot === null || spot.allIn) return null;
  const scope = { ...spot, street: spot.street === 'flop' ? 'turn' : spot.street } as const;
  if (!omahaDecisionRaises(decision, player, scope)) return null;
  const why = plo6RaiseRefusal(player, gs, spot);
  return why === null ? null : { decision: omahaRaiseNeedsNutsCall(decision, scope), why };
}

/** Receipt validation: a raise that became the call, re-run on the request, for the exact chips of the call. */
export function plo6NonNutRaiseAdmitsCall(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  amount: number | null | undefined
): boolean {
  try {
    const spot = plo6RaiseSpot(player, gs);
    if (spot === null || spot.allIn || plo6RaiseRefusal(player, gs, spot) === null) return false;
    return typeof amount === 'number' && Math.abs(amount - spot.paid) < 1e-9;
  } catch {
    return false;
  }
}
