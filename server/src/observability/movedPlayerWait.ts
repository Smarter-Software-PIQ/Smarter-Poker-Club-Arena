/**
 * HOW LONG A MOVED PLAYER WAITS FOR A HAND (2026-12-22).
 *
 * Every existing between-hands number measures a TABLE: the time from one hand
 * at a table to the next hand at that same table. A player who is moved belongs
 * to neither side of it. The old table may never deal again and the new table's
 * own rhythm looks perfect while the arrival sits out, which is how 92 of 862
 * moved players in one Nightly 35K missed a hand with every gauge green.
 *
 * This measures the player: from the moment the seat move is committed to the
 * start of the first hand they are dealt into. Each hand their new table starts
 * without them is counted with its reason:
 *   held_for_button  the chair the button is about to land on (owner ruling
 *                    2026-11-11: dealt in as soon as the button passes)
 *   missed_deal      they were seated and simply not in the roster
 * Measurement only; nothing decides on it.
 */
import { alwaysOnRegistry } from './engineInstruments.js';
import type { Counter, Histogram } from './Metrics.js';

const EXPIRES_AFTER_MS = 30 * 60_000;

export const movedPlayerWaitMs: Histogram = alwaysOnRegistry.histogram(
  'poker_tournament_moved_player_wait_ms',
  'Milliseconds from a committed tournament seat move to the first hand that player is dealt into',
  [1000, 2500, 5000, 10000, 20000, 30000, 45000, 60000, 90000, 120000, 300000]
);
export const movedPlayerHandsMissedTotal: Counter = alwaysOnRegistry.counter(
  'poker_tournament_moved_player_hands_missed_total',
  'Hands a new table started without a player already moved to it, by reason=held_for_button|missed_deal'
);
for (const reason of ['held_for_button', 'missed_deal'])
  movedPlayerHandsMissedTotal.inc(0, { reason });

const waitingByTable = new Map<string, Map<string, number>>();

export function noteTournamentPlayerMoved(
  tableId: string,
  userId: string,
  landedAtMs: number = Date.now()
): void {
  // A player moved again before a hand is waiting at the newer table only, and
  // a table that will never deal again cannot keep its entries.
  for (const [otherTable, others] of waitingByTable) {
    for (const [otherUser, since] of others)
      if ((otherTable !== tableId && otherUser === userId) || landedAtMs - since > EXPIRES_AFTER_MS)
        others.delete(otherUser);
    if (others.size === 0) waitingByTable.delete(otherTable);
  }
  const waiting = waitingByTable.get(tableId) ?? new Map<string, number>();
  waiting.set(userId, landedAtMs);
  waitingByTable.set(tableId, waiting);
}

export function noteHandStartedForMovedPlayers(
  tableId: string,
  dealtUserIds: Iterable<string>,
  heldUserIds: Iterable<string>,
  startedAtMs: number = Date.now()
): void {
  const waiting = waitingByTable.get(tableId);
  if (!waiting) return;
  const dealt = new Set(dealtUserIds);
  const held = new Set(heldUserIds);
  for (const [userId, landedAtMs] of waiting) {
    if (dealt.has(userId)) {
      movedPlayerWaitMs.observe(Math.max(0, startedAtMs - landedAtMs));
      waiting.delete(userId);
    } else if (startedAtMs - landedAtMs > EXPIRES_AFTER_MS) {
      waiting.delete(userId);
    } else {
      movedPlayerHandsMissedTotal.inc(1, {
        reason: held.has(userId) ? 'held_for_button' : 'missed_deal',
      });
    }
  }
  if (waiting.size === 0) waitingByTable.delete(tableId);
}

export function movedPlayersWaitingForTest(): number {
  let total = 0;
  for (const waiting of waitingByTable.values()) total += waiting.size;
  return total;
}
