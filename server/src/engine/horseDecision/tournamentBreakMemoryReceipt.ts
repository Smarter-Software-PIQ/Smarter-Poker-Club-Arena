/**
 * aTournamentBreakKeepsTheHorsesMemory PER-HAND RECEIPT (PLO lead-26 worker seat37, 2026-12-25). The option changes
 * an input, not a rule: the observer memory a decision reads while the tournament's level clock is paused.
 * observerReads marks the decision that read a context through the engine's mark; HorseLogic's outermost decision
 * takes the mark and names the action it left (receipt tournament_break_memory_kept_decided, before none), the
 * input-option pattern of own_public_history_as_of_read_decided. Synchronous and worker-local; never the action.
 */
let pending = false;

export function markTournamentBreakMemoryKept(): void {
  pending = true;
}

export function takeTournamentBreakMemoryKept(): boolean {
  const was = pending;
  pending = false;
  return was;
}
