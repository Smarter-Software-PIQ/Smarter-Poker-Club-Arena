import { describe, expect, it } from 'vitest';

import {
  PLAYER_HUD_RATE_LIMIT_MAX,
  PLAYER_HUD_RATE_LIMIT_WINDOW_MS,
  createPlayerHudRateLimiter,
} from '../handlers/playerHud.js';
import {
  PLAYER_HUD_BUDGET_WINDOW_MS,
  PLAYER_HUD_ENGINE_REQUESTS_PER_MINUTE,
  PLAYER_HUD_TABLE_READS_PER_MINUTE,
  PLAYER_HUD_VIEWER_TAPS_PER_MINUTE,
} from './playerHudRequestBudget.js';

/**
 * The engine's HUD cap is the client's pace, computed (2026-12-21). The real limiter, at the cap the handler
 * exports, admits a whole minute of the most the client can send and refuses the request after it.
 */
describe('the HUD cap is computed from the pace the client keeps', () => {
  it('the handler exports the shared numbers, and they add up', () => {
    expect(PLAYER_HUD_RATE_LIMIT_MAX).toBe(PLAYER_HUD_ENGINE_REQUESTS_PER_MINUTE);
    expect(PLAYER_HUD_RATE_LIMIT_WINDOW_MS).toBe(PLAYER_HUD_BUDGET_WINDOW_MS);
    expect(PLAYER_HUD_ENGINE_REQUESTS_PER_MINUTE).toBe(
      PLAYER_HUD_TABLE_READS_PER_MINUTE + PLAYER_HUD_VIEWER_TAPS_PER_MINUTE
    );
    // Not lowered by the change that made it computed.
    expect(PLAYER_HUD_RATE_LIMIT_MAX).toBeGreaterThanOrEqual(60);
  });

  it('a minute of every automatic read plus every tap is served; one more is refused', () => {
    let at = 1_000_000;
    const limit = createPlayerHudRateLimiter(() => at);
    const step =
      PLAYER_HUD_BUDGET_WINDOW_MS /
      (PLAYER_HUD_TABLE_READS_PER_MINUTE + PLAYER_HUD_VIEWER_TAPS_PER_MINUTE + 1);
    for (
      let i = 0;
      i < PLAYER_HUD_TABLE_READS_PER_MINUTE + PLAYER_HUD_VIEWER_TAPS_PER_MINUTE;
      i++
    ) {
      expect(limit('viewer'), `request ${i + 1}`).toBe(true);
      at += step;
    }
    expect(limit('viewer')).toBe(false);
    // Another viewer is counted alone.
    expect(limit('someone-else')).toBe(true);
    at = 1_000_000 + PLAYER_HUD_BUDGET_WINDOW_MS;
    expect(limit('viewer')).toBe(true);
  });
});
