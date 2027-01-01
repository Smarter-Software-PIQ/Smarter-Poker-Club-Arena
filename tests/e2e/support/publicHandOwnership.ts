/**
 * Which finished hands must the table page have counted?
 *
 * The lobby warms a table's subscription before the table page exists, so a
 * hand that ends while the page is still opening reaches the socket with
 * nobody there to count it (run 52945779613, 2026-12-31: it landed 1.2s before
 * the page mounted). Such a hand is owed only when the page did count it,
 * because its players' totals then include it. Every hand that lands once the
 * page is up is owed, counted or not: a dropped one still fails.
 */
export function handsTheTableOwes<T extends { at: number; receipt: string }>(
  landed: readonly T[],
  evidence: { tableOpenAt: number; before: readonly string[]; now: readonly string[] }
): T[] {
  const before = new Set(evidence.before);
  const now = new Set(evidence.now);
  const owed = new Map<string, T>();
  for (const hand of landed) {
    if (before.has(hand.receipt)) continue;
    if (hand.at < evidence.tableOpenAt && !now.has(hand.receipt)) continue;
    owed.set(hand.receipt, hand);
  }
  return [...owed.values()];
}
