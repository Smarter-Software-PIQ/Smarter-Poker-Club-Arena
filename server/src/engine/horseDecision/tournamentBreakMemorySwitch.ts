/**
 * aTournamentBreakKeepsTheHorsesMemory as the engine's main thread last handed the switch to the decision workers
 * (PLO lead-26 worker seat37, 2026-12-25). The tournament snapshot of a Horse decision is built on the main thread
 * (ServerTableEngineTurns.horseTournamentContext), so the option that marks a paused-clock snapshot as
 * memory-readable is read here, from the same delivered configuration the workers decide under (the pattern of
 * ownPublicHistoryAsOfReadSwitch.ts). The mark travels inside the request, so the main thread and every worker
 * derive the same observer context from the same bytes: no thread reads this switch to derive a context.
 * Unreadable or absent: OFF. Never throws. Imports nothing: no decision digest moves.
 */
let on = false;

/** Called where the client hands a worker the switch configuration (responseValidation.tournamentBreakKeepsMemoryGate). */
export function noteTournamentBreakMemorySwitchDelivered(optionOn: boolean): void {
  on = optionOn === true;
}

/** Whether the main thread marks a paused-clock tournament snapshot as memory-readable (the option is ON). */
export function tournamentBreakKeepsMemoryOn(): boolean {
  return on;
}

/** Tests only. */
export function setTournamentBreakKeepsMemoryForTest(value: boolean): void {
  on = value;
}
