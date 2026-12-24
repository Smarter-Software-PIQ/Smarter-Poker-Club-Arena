/**
 * BREAK POPUPS WAIT FOR A LIVE HAND TO FINISH (Dan 2026-12-23).
 *
 * "ANY POP UPS LIKE THIS, 'LAST HAND' OR GOING ON BREAK, SHOULD NOT APPEAR IF
 * A PLAYER HAS A LIVE HAND, IT SHOULD WAIT UNTIL THAT PLAYER FOLDS, OR THE
 * HAND IS OVER BEFORE ANYTHING EVER POPS UP. IT BLOCKS THE HAND IN PROGRESS
 * AND DISTURBS PLAYERS WITH ACTIVE HANDS."
 *
 * Returns true while the hero is actively holding live cards in an ongoing
 * hand (not folded, not sitting out, not eliminated, and the hand is not over).
 * Both MaintenanceBreakScreen ("Last Hand In Play") and TournamentBreakScreen
 * ("Going On Break") stay hidden while this returns true, and appear
 * automatically the moment the player folds or the hand completes.
 */
export function heroHasLiveHandForBreakPopup(input: {
  isHandInProgress: boolean;
  heroHandIsOver: boolean;
  heroStatus?: string | null;
  heroCardCount: number;
}): boolean {
  if (!input.isHandInProgress || input.heroHandIsOver) return false;
  if (input.heroCardCount <= 0) return false;
  const status = String(input.heroStatus ?? '').toLowerCase();
  if (status === 'folded' || status === 'sitting_out' || status === 'eliminated') return false;
  return true;
}
