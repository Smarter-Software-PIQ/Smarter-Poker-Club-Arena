/**
 * THE EFFECTIVE STACK: the most the hero can win or lose on this street against
 * whoever is still in the hand (2026-12-31).
 *
 * The smaller of the hero's chips and the deepest live opponent's. Chips already
 * bet this street count for both, so it reads on the same scale as a raise-to:
 * raising past it can win nothing more.
 *
 * The desktop dock had its own copy that skipped only players sitting out, so a
 * deep player who had already folded still set the number. One function now, and
 * it counts a player only while his cards can still win.
 */
export interface EffectiveStackPlayer {
  id?: string;
  stack: number;
  status: string;
  stackPending?: boolean;
  seatArrival?: unknown;
  waitingForButton?: boolean;
}

const OUT_OF_THE_HAND = new Set(['folded', 'sitting_out', 'waiting']);

export function effectiveStack(
  heroSeat: number,
  players: readonly (EffectiveStackPlayer | null | undefined)[],
  streetBets: readonly (number | null | undefined)[] = [],
  /** Seated and waiting for a blind, so not dealt into this hand. */
  waitingUserIds: readonly string[] = []
): number | null {
  const committed = (index: number): number | null => {
    const player = players[index];
    if (!player || player.stackPending) return null;
    const total = Number(player.stack) + (Number(streetBets[index]) || 0);
    return Number.isFinite(total) && total > 0 ? total : null;
  };
  const hero = heroSeat > 0 ? committed(heroSeat - 1) : null;
  if (hero === null) return null;
  let deepest: number | null = null;
  players.forEach((player, index) => {
    if (!player || index === heroSeat - 1) return;
    if (OUT_OF_THE_HAND.has(player.status) || player.seatArrival || player.waitingForButton) return;
    if (player.id && waitingUserIds.includes(player.id)) return;
    const total = committed(index);
    if (total !== null && (deepest === null || total > deepest)) deepest = total;
  });
  return deepest === null ? null : Math.min(hero, deepest);
}
