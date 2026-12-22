/**
 * THE OPPONENT RECORD SIZES OF A DECISION (moved here 2026-12-21, PLO lead-24 worker inputs24, from workerRuntime.ts,
 * unchanged), so the live worker and the replay read them by ONE function: the live worker stores them in the decision
 * record (`or`), the memory-on replay (benchmark/MemoryOnRealNodeReplay.ts) reads them from its own memory at the same
 * node and the guard replay compares the two (docs/horse-root-causes.d/the-replay-did-not-hold-what-the-live-worker-held.md).
 */
import { HorseMind } from '../HorseMind.js';

/**
 * WHAT THE DECISION HAD (2026-12-18, HorseDecisionRecord `or`). RECORD ONLY: how many hands of each live opponent
 * this worker's memory holds, by seat, read AFTER the decision is final. HorseMind.getStats is a plain map read: no
 * telemetry, no random draw, no write. Total; never read to decide.
 */
export function opponentRecordSizesBySeat(request: {
  player?: { user_id?: unknown } | null;
  gameState?: { players?: unknown } | null;
}): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  try {
    const hero = request.player?.user_id;
    const players = request.gameState?.players;
    if (!Array.isArray(players)) return out;
    for (const p of players as Array<{
      user_id?: unknown;
      seat?: unknown;
      is_folded?: unknown;
      is_sitting_out?: unknown;
    } | null>) {
      if (!p || typeof p.user_id !== 'string' || p.user_id === hero) continue;
      if (p.is_folded === true || p.is_sitting_out === true || typeof p.seat !== 'number') continue;
      out.push([p.seat, HorseMind.getStats(p.user_id)?.hands ?? 0]);
    }
  } catch {
    /* evidence only */
  }
  return out;
}
