/**
 * Confirmed Tournament Add-On Stack Display (Dan 2026-12-27).
 *
 * When a player accepts a tournament add-on, `process_tournament_rebuy`
 * atomically updates `tournament_players.chips` and `table_seats.stack` and
 * returns the exact new stack (`purchase.newStack`). Applying that receipt
 * immediately to the hero's idle table seat ensures their displayed stack
 * updates the instant they click Accept — never waiting for the add-on period
 * to close — while preserving strict engine ownership as soon as a live hand
 * begins, a newer hand arrives, or an engine snapshot reports the new stack.
 */

export interface ConfirmedAddOnStackHold {
  readonly tournamentId: string;
  readonly userId: string;
  readonly stack: number;
  readonly handNumber: number;
}

export function createConfirmedAddOnStackHold(params: {
  tournamentId: string | null | undefined;
  userId: string | null | undefined;
  newStack: number | null | undefined;
  handNumber: number | null | undefined;
}): ConfirmedAddOnStackHold | null {
  const { tournamentId, userId, newStack, handNumber } = params;
  if (!tournamentId || !userId) return null;
  if (typeof newStack !== 'number' || !Number.isFinite(newStack) || newStack <= 0) return null;
  const normalizedHandNumber =
    typeof handNumber === 'number' && Number.isFinite(handNumber) && handNumber >= 0
      ? handNumber
      : 0;
  return {
    tournamentId,
    userId,
    stack: newStack,
    handNumber: normalizedHandNumber,
  };
}

export function applyConfirmedAddOnStackToPlayers<T extends { id?: string; stack: number } | null>(
  players: readonly T[],
  userId: string,
  confirmedStack: number
): T[] {
  if (!userId || !Number.isFinite(confirmedStack) || confirmedStack <= 0) {
    return players as T[];
  }
  let changed = false;
  const next = players.map((player) => {
    if (!player || player.id !== userId) return player;
    if (
      typeof player.stack === 'number' &&
      Number.isFinite(player.stack) &&
      player.stack >= confirmedStack
    ) {
      return player;
    }
    changed = true;
    return { ...player, stack: confirmedStack };
  });
  return changed ? next : (players as T[]);
}

export function reconcileConfirmedAddOnStackOnSnapshot(
  hold: ConfirmedAddOnStackHold | null,
  snapshot: {
    tournamentId?: string | null;
    userId?: string | null;
    isHandInProgress: boolean;
    handNumber?: number | null;
    heroStack?: number | null;
  }
): {
  nextHold: ConfirmedAddOnStackHold | null;
  displayStack: number | null;
} {
  if (!hold) return { nextHold: null, displayStack: null };
  if (snapshot.tournamentId !== hold.tournamentId || snapshot.userId !== hold.userId) {
    return { nextHold: null, displayStack: null };
  }
  if (snapshot.isHandInProgress) {
    return { nextHold: null, displayStack: null };
  }
  if (
    typeof snapshot.handNumber === 'number' &&
    Number.isFinite(snapshot.handNumber) &&
    snapshot.handNumber > hold.handNumber
  ) {
    return { nextHold: null, displayStack: null };
  }
  if (
    typeof snapshot.heroStack === 'number' &&
    Number.isFinite(snapshot.heroStack) &&
    snapshot.heroStack >= hold.stack
  ) {
    return { nextHold: null, displayStack: null };
  }
  return { nextHold: hold, displayStack: hold.stack };
}
