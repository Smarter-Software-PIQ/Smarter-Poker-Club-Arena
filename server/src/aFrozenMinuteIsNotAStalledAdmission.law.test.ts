/**
 * A FROZEN MINUTE IS NOT A MINUTE OF FAILING ADMISSION (2026-12-31).
 *
 * Two sealed engine releases (December 29, run 52586432081; December 31, run
 * 52894426609) were told to roll back because /health said one table was
 * stalled. On both days the database log shows the same loop from the first
 * seconds of the new process until the thaw: a parked table's admission is
 * refused, the engine withdraws the park, and the withdrawal is refused with
 * "PLATFORM_FROZEN: withdrawal refused". No release can end that wait during a
 * break. /health counted it anyway, and at 120 s the canary blamed the release.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameServer } from './GameServer.js';
import { maintenanceFrozenMsSince, setMaintenanceFrozen } from './maintenance/freezeState.js';

const TABLE = '4f6b8c6f-85a3-4e58-9f9a-34d05a06c6fe';
const at = (clock: string) => Date.parse(`2026-12-31T${clock}Z`);

/** A server whose one manager has failed to admit TABLE since `since`. */
function serverFailingSince(since: number): GameServer {
  const server = new GameServer();
  (server as unknown as { tournamentEngines: Map<string, unknown> }).tournamentEngines.set(
    'event',
    {
      getPublicLiveTableFormat: () => 'mtt',
      hasSatelliteTarget: () => false,
      getPublicLiveTableClubId: () => null,
      getTableIds: () => [],
      getTablesFailingAdmission: (now: number) => [{ tableId: TABLE, msFailing: now - since }],
    }
  );
  return server;
}

const stalledAt = (server: GameServer, clock: string) => {
  vi.setSystemTime(at(clock));
  return server.getStatus().stalledTableCount;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T03:00:00Z') });
});
afterEach(() => {
  setMaintenanceFrozen(false);
  vi.useRealTimers();
});

describe('a table that cannot be admitted during a break', () => {
  it('is not the new release stalling, and is counted 120 s after the thaw', () => {
    // The new process adopts the running break, then meets its first refusal.
    vi.setSystemTime(at('04:01:17'));
    setMaintenanceFrozen(true);
    const server = serverFailingSince(at('04:01:19'));

    // The two canary samples that asked for the rollback.
    expect(stalledAt(server, '04:03:27')).toBe(0);
    expect(stalledAt(server, '04:03:42')).toBe(0);

    vi.setSystemTime(at('04:05:00'));
    setMaintenanceFrozen(false);
    expect(stalledAt(server, '04:06:59')).toBe(0);
    // Still refused once the platform is open: a real stall, with its whole wait.
    expect(stalledAt(server, '04:07:01')).toBe(1);
    expect(server.getStatus().stalledTables[0]).toMatchObject({
      tableId: TABLE,
      admission: 'failing',
      secsIdle: 342,
    });
  });

  it('stays counted through a break when it was already stalled before it', () => {
    const server = serverFailingSince(at('03:50:00'));
    vi.setSystemTime(at('03:58:00'));
    setMaintenanceFrozen(true);
    expect(stalledAt(server, '03:58:01')).toBe(1);
    expect(stalledAt(server, '04:04:00')).toBe(1);
  });

  it('is counted after 120 s when no break is running', () => {
    const server = serverFailingSince(at('10:00:00'));
    expect(stalledAt(server, '10:01:59')).toBe(0);
    expect(stalledAt(server, '10:02:01')).toBe(1);
  });
});

describe('the frozen part of a wait', () => {
  it('counts only the overlap, over finished and running freezes', () => {
    vi.setSystemTime(at('12:00:00'));
    setMaintenanceFrozen(true);
    vi.setSystemTime(at('12:05:00'));
    setMaintenanceFrozen(false);
    vi.setSystemTime(at('15:00:00'));
    setMaintenanceFrozen(true);
    const minutes = (since: string, now: string) =>
      maintenanceFrozenMsSince(at(since), at(now)) / 60_000;
    expect(minutes('11:00:00', '15:02:00')).toBe(7);
    expect(minutes('12:03:00', '14:00:00')).toBe(2);
    expect(minutes('12:06:00', '14:59:00')).toBe(0);
  });
});
