/**
 * The final-step option probe (lead-21 worker reraise21, 2026-12-17; aFinalStepOptionAnswerIsOneFunctionOfTheState.law).
 *
 * A "final-step" option prices the decision's FINAL answer as the last step of HorseLogic.decide (its HorseLogic wrapper's
 * doc says "the LAST step of the decision"). The option-off answer it is handed can differ from seed to seed (the engine
 * draws sizes and mixes), so a final-step option is deterministic only if, at every node, it either passes the answer it
 * was handed through untouched or gives one answer whatever it was handed. An option that keeps SOME handed answers and
 * replaces others carries the seed into its answer: holdemTournamentOpenerFacingReraiseIsPriced failed its grade's
 * determinism bar that way (hand 828881f8 seat 6: a kept non-all-in 4-bet on two seeds, a priced call on the third).
 *
 * This probe hands one node every answer the engine could have given there (fold, call, a non-all-in raise at the
 * minimum, at the middle and just under all in, a raise to all in, all_in) and classifies the option's answers.
 */
import type { HorseDecision, SeatPlayer } from '../../types.js';
import type { HorseGameStateV2 } from '../HorseLogic.js';

export type FinalStepVerdict = 'pass_through' | 'one_answer' | 'mixed';

/** Every answer the option-off engine could hand the final step at this node (legal by the node's own limits). */
export function possibleOffAnswers(gs: HorseGameStateV2, player: SeatPlayer): HorseDecision[] {
  const toCall = Math.max(0, gs.currentBet - player.bet);
  const all = player.stack + player.bet;
  const out: HorseDecision[] = [{ action: 'fold', thinkTime: 1000 }];
  out.push(
    toCall > 0
      ? { action: 'call', amount: Math.min(toCall, player.stack), thinkTime: 1000 }
      : { action: 'check', thinkTime: 1000 }
  );
  const minTo = Number(gs.minRaiseTo);
  if (Number.isFinite(minTo) && minTo < all - 1e-9) {
    const sizes = [minTo, (minTo + all) / 2, all - Math.max(1, gs.bigBlind / 10)];
    for (const to of sizes)
      if (to >= minTo - 1e-9 && to < all - 1e-9)
        out.push({ action: 'raise', amount: Math.round(to), thinkTime: 1000 });
  }
  out.push({ action: 'raise', amount: all, thinkTime: 1000 });
  out.push({ action: 'all_in', thinkTime: 1000 });
  return out;
}

const key = (d: HorseDecision) => `${d.action}|${d.amount ?? ''}`;

/** How the option answers the handed answers at one node. */
export function classifyFinalStep(
  handed: readonly HorseDecision[],
  answers: readonly HorseDecision[]
): FinalStepVerdict {
  if (answers.every((a, i) => key(a) === key(handed[i]))) return 'pass_through';
  if (new Set(answers.map(key)).size === 1) return 'one_answer';
  return 'mixed';
}
