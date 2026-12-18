/**
 * ownPublicHistoryIsAsOfItsRead PER-HAND RECEIPT (determ21, 2026-12-17). The option changes an input, not a rule:
 * the own public history a worker memory hydrates from (a window never served past an own committed hand, stamped
 * with its read instant). observerReads marks the decision that hydrated with the option on; HorseLogic's outermost
 * decision takes the mark and names the action it left (receipt own_public_history_as_of_read_decided, before none),
 * the input-option pattern of omaha_record_own_cell_decided. Synchronous and worker-local; never affects the action.
 */
let pending = false;

export function markOwnHistoryAsOfReadHydrated(): void {
  pending = true;
}

export function takeOwnHistoryAsOfReadHydrated(): boolean {
  const was = pending;
  pending = false;
  return was;
}
