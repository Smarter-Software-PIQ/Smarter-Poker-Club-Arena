/**
 * Consecutive turns whose clock ran out after which the player is warned.
 * The engine sits a player out at the SECOND (owner directive, 2026-12-06,
 * the engine's sit-out ladder), so the warning comes on the first: it is the
 * only turn left on which a tap still keeps the seat in play.
 */
export const STILL_HERE_AFTER_TIMEOUTS = 1;

export const STILL_HERE_MESSAGE =
  'Your Clock Ran Out. Are You Still Here? Miss One More Turn And You Will Be Sat Out';

/** The player's clock ran out on their own turn. */
export function noteHeroTimeout(streak: number): { streak: number; warn: boolean } {
  const next = Math.max(0, streak) + 1;
  return { streak: next, warn: next === STILL_HERE_AFTER_TIMEOUTS };
}

/** Any tap the player makes is proof they are there: the streak starts again. */
export function noteHeroTapped(): number {
  return 0;
}
