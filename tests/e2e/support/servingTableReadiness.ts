import {
  GAMEPLAY_WAIT_MS,
  gameplayHasResumed,
  msUntilNextAnnouncement,
} from '../../../scripts/ci/await-engine-gameplay.mjs';
import { awaitPlatformThaw } from '../../../scripts/ci/platform-freeze-window.mjs';

// A client proof needs playable tables on whichever engine is serving. It
// never selects an engine, schedules a break, or certifies a replacement.
// Leave one final health request outside the bounded observation interval.
// An idle fleet can still park while the browser opens the lobby. Reserve
// the longest lobby group (three 90s checks), including the independent
// 240s desktop layout measurement. Keep the full thaw allowance after it.
const BROWSER_LEAD_MS = 3 * 90_000;
const READINESS_BUDGET_MS = BROWSER_LEAD_MS + GAMEPLAY_WAIT_MS;
export const TABLE_READINESS_TIMEOUT = READINESS_BUDGET_MS + 20_000;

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
  sleep?: (ms: number) => Promise<void>,
  wallClock: () => number = Date.now
): Promise<void> {
  const result = await awaitPlatformThaw({
    budgetMs: READINESS_BUDGET_MS,
    sleep,
    isFrozen: async () => {
      const raw = await read();
      const health = JSON.parse(raw);
      if (!gameplayHasResumed(raw, health.releaseSha)) return true;
      const schedule = health.maintenance.schedule;
      if (!schedule) throw new Error('Table readiness requires the serving maintenance schedule');
      return msUntilNextAnnouncement(wallClock(), schedule) <= BROWSER_LEAD_MS;
    },
  });
  if (result.outcome !== 'thawed') {
    throw new Error(
      `Table readiness ${result.outcome}: ${result.lastError ?? 'maintenance or resume waves still active'}`
    );
  }
}
