export type InProcessTournamentWakeReason =
  | 'rebuy'
  | 'reentry'
  | 'addon'
  | 'late_registration'
  | 'deal_vote'
  | 'bounty_settled';

type InProcessWakeListener = (tournamentId: string, reason: InProcessTournamentWakeReason) => void;

const listeners = new Set<InProcessWakeListener>();

export function registerInProcessTournamentWakeListener(
  listener: InProcessWakeListener
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitInProcessTournamentWake(
  tournamentId: string,
  reason: InProcessTournamentWakeReason
): void {
  if (!tournamentId) return;
  for (const listener of listeners) {
    try {
      listener(tournamentId, reason);
    } catch {
      /* in-process wake delivery hint must never fail a committed RPC caller */
    }
  }
}
