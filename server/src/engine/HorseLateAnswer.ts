/**
 * A LATE ANSWER: an option that answers after the decision is complete (after the policy graph has sealed its record).
 * PLO/NLH lane worker huopen3 for lead-28, 2026-12-28; docs/horse-root-causes.d/a-late-answer-lost-the-decisions-record.md.
 *
 * Such an option used to hand back a bare action, or the old record with a new action. The live client binds the record
 * to the public state and to the returned action, refused both, and the seat folded or checked. handBackLateAnswer is the
 * one way: everything the decision carried stays, the action changes, and the change is written down as one row of
 * `lateAnswers`. The policy graph is not rewritten: it says what the graph decided. The live client checks the decision as
 * it stood before the rows by its unchanged code, then the rows (horseDecision/lateAnswer.ts).
 */
import type { ActionType, HorseDecision } from '../types.js';

export const HORSE_LATE_ANSWER_VERSION = 'horse-late-answer-v1' as const;
/** The options that may answer late. A name that is not here is refused by the live client. */
export const HORSE_LATE_ANSWER_OPTIONS = [
  'holdemTournamentShortStackReshoveIsPricedWithOverCalls',
  'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls',
  'holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses',
  'holdemTournamentReraisedOpenerAllInIsRobustlyPriced',
  'holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables',
  'holdemCashPreflopAllInCallIsPriced',
  'horseBetsWhenEveryOpponentIsSatOut',
  'horseAllInOrFoldJamsWhenEveryOpponentIsSatOut',
] as const;
export type HorseLateAnswerOption = (typeof HORSE_LATE_ANSWER_OPTIONS)[number];

export interface HorseLateAction {
  action: ActionType;
  amount: number | null;
}
export interface HorseLateAnswer {
  version: typeof HORSE_LATE_ANSWER_VERSION;
  option: HorseLateAnswerOption;
  before: HorseLateAction;
  after: HorseLateAction;
}
const actionOf = (d: HorseDecision): HorseLateAction => ({
  action: d.action,
  amount: d.amount ?? null,
});

/**
 * The decision an option hands back after the graph: `handed` itself (the same object) where the answer is the one it was
 * given, else everything `handed` carries with the option's action, amount and think time, and the change recorded.
 */
export function handBackLateAnswer(
  option: HorseLateAnswerOption,
  handed: HorseDecision,
  answer: HorseDecision
): HorseDecision {
  if (answer === handed) return handed;
  const before = actionOf(handed);
  const after = actionOf(answer);
  if (before.action === after.action && before.amount === after.amount) return handed;
  const out: HorseDecision = {
    ...handed,
    action: answer.action,
    thinkTime: answer.thinkTime,
    lateAnswers: [
      ...(handed.lateAnswers ?? []),
      { version: HORSE_LATE_ANSWER_VERSION, option, before, after },
    ],
  };
  if (answer.amount === undefined) delete out.amount;
  else out.amount = answer.amount;
  return out;
}
