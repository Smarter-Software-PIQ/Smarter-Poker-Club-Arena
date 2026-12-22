/**
 * PLAYERS LEFT IS THE RECORDED FIELD, NEVER A COUNT OF CHAIRS (2026-12-22).
 * Numbers are Nightly 35K 18f7c294 at 04:16Z: 134 in, 126 paid, two tables
 * breaking. See recordedHudField.ts.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TournamentManagerBase } from './TournamentManagerBase.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import { SeatArrivalDisplay } from '../engine/SeatArrivalDisplay.js';
import { RecordedHudFieldTracker } from './recordedHudField.js';
import { forgetTournamentHudSnapshot, tournamentHudSnapshotFor } from './tournamentHudRegistry.js';

const ID = 'nightly-35k';
const STACK = 1_000;
const seats = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({ userId: `p${from + i}`, stack: STACK }));

type Table = { seats: ReturnType<typeof seats> | null };
function manager(tables: Table[], opts: { closed?: boolean } = {}) {
  const engines = new Map(
    tables.map((t, i) => [
      String(i),
      { getLiveRosterStacks: () => t.seats, refreshHudSnapshotBroadcast: vi.fn() },
    ])
  );
  const m = Object.create(TournamentManagerBase.prototype);
  Object.assign(m, {
    tournamentId: ID,
    running: true,
    tournamentCache: { id: ID, prize_pool: 63_448, prize_pool_finalized: opts.closed ?? true },
    currentLevel: 16,
    tableEngines: engines,
    prizePoolFinalized: opts.closed ?? true,
    tournamentEntryWindowClosed: opts.closed ?? true,
    recordedHudField: new RecordedHudFieldTracker(),
    lastHudFieldRefreshAtMs: 0,
    handForHandActive: false,
    blindTimerStartedAt: 0,
  });
  return {
    m,
    engines,
    sync: () => m.syncTournamentHudSnapshot({ forceField: true }),
    left: () => tournamentHudSnapshotFor(ID)?.players_remaining,
    avg: () => tournamentHudSnapshotFor(ID)?.average_stack,
  };
}

afterEach(() => forgetTournamentHudSnapshot(ID));

describe('players left is the recorded field', () => {
  it('does not move while a table break has its players between two rosters', () => {
    const tables: Table[] = [{ seats: seats(0, 126) }, { seats: seats(126, 8) }];
    const f = manager(tables);
    f.m.noteRecordedPlaying(134, true);
    f.sync();
    expect([f.left(), f.avg()]).toEqual([134, STACK]);

    // What the rosters added up to at 22:16:10, :15, :35 and :40 Chicago.
    for (const onRosters of [128, 130, 126, 128]) {
      tables[0].seats = seats(0, onRosters);
      tables[1].seats = [];
      f.sync();
      expect([f.left(), f.avg()]).toEqual([134, STACK]);
    }
  });

  it('does not count a partly loaded event after an engine restart', () => {
    const f = manager([{ seats: seats(0, 9) }, { seats: null }]);
    f.sync();
    // Nothing recorded yet: say nothing, and the client reads the field itself.
    expect(f.left()).toBeUndefined();
    expect(f.avg()).toBeUndefined();
    f.m.noteRecordedPlaying(134, true);
    expect(f.left()).toBe(134);
    expect(tournamentHudSnapshotFor(ID)?.players_recorded).toBe(true);
    expect(f.avg()).toBeUndefined();
  });

  it('counts a busted player until the bust is recorded, then tells watched tables', () => {
    const table = { seats: seats(0, 127) };
    const f = manager([table]);
    f.m.noteRecordedPlaying(127, true);
    table.seats = table.seats.map((s, i) => (i === 0 ? { ...s, stack: 0 } : s));
    f.sync();
    expect(f.left()).toBe(127);

    const engine = f.engines.get('0')!;
    engine.refreshHudSnapshotBroadcast.mockClear();
    f.m.noteRecordedPlaying(126, true);
    expect(f.left()).toBe(126);
    expect(engine.refreshHudSnapshotBroadcast).toHaveBeenCalledTimes(1);
  });

  it('publishes no count while entry is open, or from a read begun before it closed', () => {
    const f = manager([{ seats: seats(0, 40) }], { closed: false });
    f.m.noteRecordedPlaying(40, false);
    f.sync();
    expect(f.left()).toBeUndefined();
    f.m.prizePoolFinalized = true;
    f.sync();
    expect(f.left()).toBeUndefined();
  });

  it('keeps the last recorded count when a read fails', () => {
    const f = manager([{ seats: seats(0, 134) }]);
    f.m.noteRecordedPlaying(134, true);
    for (const unread of [null, 0, Number.NaN]) f.m.noteRecordedPlaying(unread, true);
    f.sync();
    expect(f.left()).toBe(134);
  });

  it('never throws into the sweep that finishes and pays the event', () => {
    const f = manager([{ seats: seats(0, 2) }]);
    f.m.syncTournamentHudSnapshot = () => {
      throw new Error('display failed');
    };
    expect(() => f.m.noteRecordedPlaying(1, true)).not.toThrow();
    f.m.recordedHudField = undefined;
    expect(() => f.m.noteRecordedPlaying(1, true)).not.toThrow();
  });

  it('holds the chips of a player who has moved in but not yet been dealt in', () => {
    const seatArrivals = new SeatArrivalDisplay();
    seatArrivals.confirm({
      user_id: 'mover',
      seat_number: 4,
      stack: 700,
      username: 'm',
      avatar_url: '',
      equipped_frame: '',
      equipped_aura: '',
    });
    const engine = Object.create(ServerTableEngine.prototype);
    Object.assign(engine, {
      tableInfo: { tournament_id: ID },
      seatedPlayers: [{ user_id: 'here', seat_number: 1, stack: 500 }],
      seatArrivals,
      isTournamentTable: () => true,
    });
    expect(engine.getLiveRosterStacks()).toEqual([
      { userId: 'here', stack: 500 },
      { userId: 'mover', stack: 700 },
    ]);
  });

  it('feeds the bar the same count the bubble and the finish decide on', () => {
    const source = readFileSync(
      new URL('./TournamentManagerEliminations.ts', import.meta.url),
      'utf8'
    );
    expect(source).toContain('noteRecordedPlaying?.(playingNow, entryClosedAtPlayingRead)');
    expect(source).toContain('noteRecordedPlaying?.(remainingRead, entryClosedAtRemainingRead)');
  });
});
