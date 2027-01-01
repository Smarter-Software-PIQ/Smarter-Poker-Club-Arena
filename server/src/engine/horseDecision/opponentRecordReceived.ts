/**
 * WHAT THE WORKER RECEIVED OF THE SHARED RECORD (2026-12-27, shared memory swarm, worker shm-store; HorseDecisionRecord
 * `rk`). RECORD ONLY.
 *
 * WHY. The platform keeps one lifetime public record of every player (services/OpponentHudStore.ts) and the stored
 * decision record could say how many hands the ENGINE held of each opponent (`kh`) and how many the deciding Horse's
 * own private view held (`or`), never what the deciding WORKER was handed of the shared record. On Dec 27 a player's
 * 107th heads-up match read `or` 0 while `kh` read 813, and nothing on file could say that no worker had been handed
 * the record at all (docs/horse-root-causes.d/the-shared-record-was-kept-only-while-a-dead-option-was-on.md).
 *
 * WHAT. For a decision whose request carries the one opponent record's packet (`opponentRecord`), one entry per
 * counted opponent (countedOpponentSeats: every dealt opponent who has not folded), by SEAT, never by a person's id:
 *   [seat, exact, otherContexts, otherGames]
 * the hands of his the packet's read stood on: in this decision's own context, in his other contexts of this game,
 * and in his other games (the `n` of the read's vpip statistic, whose opportunities are hands). A cold opponent
 * (the engine had not loaded his rows: the packet lists him as null) is [seat, -1, 0, 0]. Undefined when the request
 * carries no packet. A plain read of the request, after the decision is final: no telemetry, no random draw, no
 * write; nothing reads it to decide; total, never throws.
 */
import { countedOpponentSeats } from './countedOpponentSeats.js';

export type OpponentRecordReceivedEntry = [
  seat: number,
  exact: number,
  other: number,
  games: number,
];

const count = (x: unknown): number =>
  typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : 0;

export function opponentRecordReceivedBySeat(request: {
  player?: { user_id?: unknown } | null;
  gameState?: { players?: unknown; dealtSeatIds?: unknown } | null;
  opponentRecord?: unknown;
}): OpponentRecordReceivedEntry[] | undefined {
  try {
    const packet = request.opponentRecord as { opponents?: unknown } | null | undefined;
    const opponents = packet?.opponents;
    if (!opponents || typeof opponents !== 'object' || Array.isArray(opponents)) return undefined;
    const out: OpponentRecordReceivedEntry[] = [];
    for (const p of countedOpponentSeats(
      request.gameState?.players,
      request.player?.user_id,
      request.gameState?.dealtSeatIds
    )) {
      if (!Object.prototype.hasOwnProperty.call(opponents, p.userId)) continue;
      const read = (opponents as Record<string, unknown>)[p.userId];
      if (read === null) {
        out.push([p.seat, -1, 0, 0]);
        continue;
      }
      // a read that was DELIVERED but holds no hand count is [seat, 0, 0, 0], never a missing seat: "handed a record
      // of zero hands" and "handed nothing" must not look the same to the first-decision measure
      const n = (read as { vpip?: { n?: unknown } } | undefined)?.vpip?.n;
      const c = Array.isArray(n) ? n : [];
      out.push([p.seat, count(c[0]), count(c[1]), count(c[2])]);
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}
