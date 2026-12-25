/**
 * ONE ANNOUNCEMENT PER MOVE (2026-10-04)
 *
 * A tournament move reaches the multi-table page on two transports (the old
 * table's socket and the hero's own seat row), and the player must be told
 * once. `announced` holds the moves already spoken, keyed `from->to`.
 *
 * Returns true when the caller should announce, and records the move.
 *
 * The key is the MOVE, not the destination, and a move stops counting the
 * moment the hero leaves the table it led to: announcing `from -> to` forgets
 * every earlier move INTO `from`. So A to B, back to A, then to B again is
 * three announcements, while the same move heard on both transports is one.
 */
export function claimMoveAnnouncement(
  announced: Set<string>,
  fromId: string,
  toId: string
): boolean {
  const key = `${fromId}->${toId}`;
  if (announced.has(key)) return false;
  for (const earlier of Array.from(announced)) {
    if (earlier.endsWith(`->${fromId}`)) announced.delete(earlier);
  }
  announced.add(key);
  return true;
}
