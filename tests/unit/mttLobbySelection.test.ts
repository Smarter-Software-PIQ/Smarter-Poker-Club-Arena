import { describe, expect, it } from 'vitest';
import {
  calendarEntry,
  activeLobbyTableId,
  defaultLobbyLimits,
  missingMttArtworkColumn,
  withinLobbyLimits,
} from '../../src/utils/mttLobbySelection';

describe('MTT lobby selection', () => {
  it('keeps late registration seats reachable without offering a stale or eliminated seat', () => {
    const seat = { status: 'playing', table_id: 'my-table' };
    for (const status of ['RUNNING', 'LATE_REG']) {
      expect(activeLobbyTableId(status, seat)).toBe('my-table');
      expect(activeLobbyTableId(status, { ...seat, status: 'registered' })).toBe('my-table');
      expect(activeLobbyTableId(status, { ...seat, status: 'eliminated' })).toBeNull();
      expect(activeLobbyTableId(status, { ...seat, table_id: null })).toBeNull();
      expect(activeLobbyTableId(status)).toBeNull();
    }
    for (const status of ['REGISTERING', 'BAGGED', 'COMPLETED', 'CANCELLED'])
      expect(activeLobbyTableId(status, seat)).toBeNull();
  });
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

describe('personal schedule and discovery', () => {
  const row = {
    isRegistered: true,
    buyIn: 10,
    guaranteedPrize: 500,
    startingChips: 1000,
    gameType: 'PLO',
    clubName: 'Club A',
    unionId: 'u',
    blind_speed: 'Turbo',
    is_reentry: true,
    startTime: '2026-12-17T00:00:59',
  };
  it('combines game, club, re-entry, buy-in and local start filters inclusively', () => {
    const options = {
      ...defaultLobbyLimits,
      minBuyIn: '10',
      game: 'PLO',
      club: 'union',
      speed: 'turbo',
      reentry: 'yes',
      startsAfter: '2026-12-17T00:00',
      startsBefore: '2026-12-17T00:00',
    };
    expect(withinLobbyLimits(row, options)).toBe(true);
    for (const change of [
      { game: 'NLH' },
      { club: 'club' },
      { club: 'name:Another' },
      { speed: 'slow' },
      { reentry: 'no' },
      { minBuyIn: '11' },
      { startsAfter: '2026-12-17T00:01' },
      { startsBefore: '2026-12-16T23:59' },
    ]) {
      expect(withinLobbyLimits(row, { ...options, ...change })).toBe(false);
    }
    expect(withinLobbyLimits({ ...row, startTime: '' }, options)).toBe(false);
    expect(withinLobbyLimits({ ...row, unionId: null }, { ...options, club: 'name:Club A' })).toBe(
      true
    );
  });
  it('exports UTC starts and only includes alerts after an explicit choice', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const title = 'PLO, final; ' + '🎟️'.repeat(40) + '\r\nATTENDEE:someone';
    const start = '2026-12-16T20:00:00-06:00';
    const event = { id: 'evt-1', is_private: false };
    const file = calendarEntry(event, title, start, false, now)!;
    expect(file).toContain('DTSTART:20261217T020000Z');
    expect(file).not.toContain('VALARM');
    expect(file).toContain('CLASS:PRIVATE');
    for (const is_private of [true, null, undefined])
      expect(calendarEntry({ ...event, is_private }, title, start, true, now)).toBeNull();
    expect(calendarEntry(event, title, '2026-12-01T00:14:59Z', true, now)).toBeNull();
    expect(file).not.toContain('\r\nATTENDEE:');
    expect(file).toContain('PLO\\, final\\;');
    for (const line of file.split('\r\n'))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(calendarEntry(event, title, start, true, now)).toContain('TRIGGER:-PT15M');
    expect(calendarEntry(event, title, '', true, now)).toBeNull();
    expect(calendarEntry(event, title, '2026-11-01', false, now)).toBeNull();
  });
});
