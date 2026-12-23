/**
 * horseHoldsOneMemoryOfAnOpponent (default OFF; oneOpponentMemory.ts): the per-hand receipt mark. No imports, so the
 * observer read view and HorseLogic can share it without a cycle. Telemetry only: the mark never feeds an action.
 */
export interface OneMemoryMark {
  /** the store was still seeding: the decision read today's view */
  readonly seeding: boolean;
}
let mark: OneMemoryMark | null = null;
export function markOneMemoryRead(value: OneMemoryMark): void {
  mark = value;
}
/** The mark of the decision just made, cleared by the take (HorseLogic, outermost decision only). */
export function takeOneMemoryRead(): OneMemoryMark | null {
  const m = mark;
  mark = null;
  return m;
}
