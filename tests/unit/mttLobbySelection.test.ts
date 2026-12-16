import { describe, expect, it } from 'vitest';
import {
  defaultLobbyLimits,
  missingMttArtworkColumn,
  withinLobbyLimits,
} from '../../src/utils/mttLobbySelection';

describe('MTT lobby selection', () => {
  const event = { isRegistered: true, buyIn: 35, guaranteedPrize: 35000, startingChips: 15000 };
  const limits = { mine: true, maxBuyIn: '35', minGuarantee: '35000', minStack: '15000' };
  it('applies inclusive bounds and excludes unknown or absent registrations only in My Tournaments', () => {
    expect(withinLobbyLimits(event, limits)).toBe(true);
    for (const isRegistered of [false, null]) {
      expect(withinLobbyLimits({ ...event, isRegistered }, limits)).toBe(false);
      expect(withinLobbyLimits({ ...event, isRegistered }, defaultLobbyLimits)).toBe(true);
    }
    for (const change of [{ buyIn: 36 }, { guaranteedPrize: 34999 }, { startingChips: 14999 }]) {
      expect(withinLobbyLimits({ ...event, ...change }, limits)).toBe(false);
    }
  });
  it('accepts a zero chip ceiling for freerolls', () => {
    const free = { ...defaultLobbyLimits, maxBuyIn: '0' };
    expect(withinLobbyLimits(event, free)).toBe(false);
    expect(withinLobbyLimits({ ...event, buyIn: 0 }, free)).toBe(true);
  });
  it('limits schema fallback to missing art and preserves other errors', () => {
    expect(
      missingMttArtworkColumn({
        code: '42703',
        message: 'column tournaments.mtt_artwork does not exist',
      })
    ).toBe(true);
    expect(missingMttArtworkColumn({ code: 'PGRST204', message: "missing 'mtt_artwork'" })).toBe(
      true
    );
    expect(missingMttArtworkColumn({ code: '42501', message: 'mtt_artwork' })).toBe(false);
    expect(missingMttArtworkColumn({ code: '42703', message: 'column mtt_artwork_backup' })).toBe(
      false
    );
    expect(missingMttArtworkColumn(null)).toBe(false);
  });
});
