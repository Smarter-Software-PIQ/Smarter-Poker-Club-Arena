import {
  GAMEPLAY_WAIT_MS,
  gameplayHasResumed,
} from '../../../scripts/ci/await-engine-gameplay.mjs';
import { awaitPlatformThaw } from '../../../scripts/ci/platform-freeze-window.mjs';

// A client proof needs playable tables on whichever engine is serving. It
// never selects an engine, schedules a break, or certifies a replacement.
// Leave one final health request outside the bounded observation interval.
export const TABLE_READINESS_TIMEOUT = GAMEPLAY_WAIT_MS + 20_000;

async function readServingHealth(): Promise<string> {
  const response = await fetch('https://engine.smarter.poker/health', {
    headers: { 'cache-control': 'no-store' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Table readiness returned HTTP ${response.status}`);
  return response.text();
}

export async function requirePlayableTables(
  read = readServingHealth,
  sleep?: (ms: number) => Promise<void>
): Promise<void> {
  const result = await awaitPlatformThaw({
    budgetMs: GAMEPLAY_WAIT_MS,
    sleep,
    isFrozen: async () => {
      const raw = await read();
      return !gameplayHasResumed(raw, JSON.parse(raw).releaseSha);
    },
  });
  if (result.outcome !== 'thawed') {
    throw new Error(
      `Table readiness ${result.outcome}: ${result.lastError ?? 'maintenance or resume waves still active'}`
    );
  }
}
