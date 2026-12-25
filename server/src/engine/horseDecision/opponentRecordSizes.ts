/**
 * THE OPPONENT RECORD SIZES OF A DECISION (moved here 2026-12-21, PLO lead-24 worker inputs24, from workerRuntime.ts,
 * unchanged), so the live worker and the replay read them by ONE function: the live worker stores them in the decision
 * record (`or`), the memory-on replay (benchmark/MemoryOnRealNodeReplay.ts) reads them from its own memory at the same
 * node and the guard replay compares the two (docs/horse-root-causes.d/the-replay-did-not-hold-what-the-live-worker-held.md).
 */
import { HorseMind } from '../HorseMind.js';
import { countedOpponentSeats } from './countedOpponentSeats.js';

/**
 * WHAT THE DECISION HAD (2026-12-18, HorseDecisionRecord `or`). RECORD ONLY: how many hands of each live opponent
 * (every dealt seat that has not folded: countedOpponentSeats.ts)
 * this worker's memory holds, by seat, read AFTER the decision is final. HorseMind.getStats is a plain map read: no
 * telemetry, no random draw, no write. Total; never read to decide.
 */
export function opponentRecordSizesBySeat(request: {
  player?: { user_id?: unknown } | null;
  gameState?: { players?: unknown; dealtSeatIds?: unknown } | null;
}): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  try {
    // WHO IS COUNTED (2026-12-25): every dealt opponent who has not folded, a sat-out one included (countedOpponentSeats).
    for (const p of countedOpponentSeats(
      request.gameState?.players,
      request.player?.user_id,
      request.gameState?.dealtSeatIds
    ))
      out.push([p.seat, HorseMind.getStats(p.userId)?.hands ?? 0]);
  } catch {
    /* evidence only */
  }
  return out;
}
