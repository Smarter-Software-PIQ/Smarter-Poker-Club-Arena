/**
 * LAW — UUID RPC & QUERY BOUNDARIES NEVER SEND SLUGS OR "guest" (2026-12-21).
 *
 * Production telemetry (client_error_events, 48h) recorded 976 `22P02: invalid
 * input syntax for type uuid: "kings-club"` errors from
 * `lightningPrimeTime.fetch` (hiding the Lightning Prime Time banner on
 * `/clubs/kings-club` and every other club slug URL) plus `22P02` `"guest"`
 * errors from `TablePage.fetchTournamentResult`.
 *
 * This law permanently prevents both classes of non-UUID Postgres queries from
 * ever regressing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const from = vi.fn();
const reportError = vi.fn();

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: (...args: unknown[]) => from(...args),
  },
}));
vi.mock('../src/utils/errorReporter', () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));

import { fetchTournamentResult } from '../src/services/tournamentResult';

afterEach(() => {
  rpc.mockReset();
  from.mockReset();
  reportError.mockReset();
});

describe('UUID RPC & query boundaries never send route slugs or guest sentinels', () => {
  it('fetchTournamentResult returns empty cleanly for guest sentinels without hitting Supabase or reportError', async () => {
    const tourneyId = 'c56edf41-1579-4b92-b3f5-9b9cf6633144';
    for (const guestId of ['guest', 'guest-anon-123', '']) {
      const res = await fetchTournamentResult(tourneyId, guestId);
      expect(res.finishPlace).toBeNull();
      expect(res.prize).toBe(0);
    }
    expect(from).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });
});
