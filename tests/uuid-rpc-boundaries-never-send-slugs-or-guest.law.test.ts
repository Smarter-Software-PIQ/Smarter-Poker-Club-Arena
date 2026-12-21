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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

import {
  PRIME_TIME_CLOSED,
  fetchLightningPrimeTime,
  isLightningClubUuid,
  resolveLightningClubUuid,
} from '../src/lightning/lightningPrimeTime';
import { fetchTournamentResult } from '../src/services/tournamentResult';

const ROOT = join(__dirname, '..');

afterEach(() => {
  rpc.mockReset();
  from.mockReset();
  reportError.mockReset();
});

describe('UUID RPC & query boundaries never send route slugs or guest sentinels', () => {
  it('fetchLightningPrimeTime resolves known slugs to UUID, rejects unknown slugs without calling Supabase or reportError, and accepts valid UUIDs', async () => {
    const validUuid = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
    expect(isLightningClubUuid(validUuid)).toBe(true);
    expect(resolveLightningClubUuid('kings-club')).toBe(validUuid);
    for (const bad of ['midway-union', 'poker-club-3be9560c-80638', 'not-a-uuid', '', '   ']) {
      expect(isLightningClubUuid(bad)).toBe(false);
      expect(resolveLightningClubUuid(bad)).toBeNull();
      const res = await fetchLightningPrimeTime(bad);
      expect(res).toEqual(PRIME_TIME_CLOSED);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();

    rpc.mockResolvedValueOnce({ data: { in_window: false, games: [] }, error: null });
    await fetchLightningPrimeTime('kings-club');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('fn_lightning_prime_time_lobby', { p_club_id: validUuid });

    rpc.mockResolvedValueOnce({ data: { in_window: false, games: [] }, error: null });
    await fetchLightningPrimeTime(validUuid);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenLastCalledWith('fn_lightning_prime_time_lobby', { p_club_id: validUuid });
  });

  it('ClubHomePage passes resolved club.id (UUID) to LightningPrimeTimeBanner', () => {
    const lobbySrc = readFileSync(join(ROOT, 'src/pages/ClubHomePage.tsx'), 'utf8');
    expect(lobbySrc).toMatch(/<LightningPrimeTimeBanner\s+clubId=\{club\.id\}/);
    expect(lobbySrc).not.toMatch(/<LightningPrimeTimeBanner\s+clubId=\{clubId\}/);
  });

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
