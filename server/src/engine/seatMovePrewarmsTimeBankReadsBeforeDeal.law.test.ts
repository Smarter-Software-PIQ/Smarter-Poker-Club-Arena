/**
 * SEAT MOVES PRE-WARM TIME-BANK READS BEFORE DEAL (2027-01-01).
 *
 * When a tournament player moves to a new table, their time-bank allowance and
 * auto-activate preference are not yet initialized on the destination table.
 * Waiting until `deal_time_bank_reads` inside `dealHand` adds a serial DB round
 * trip to the dealing critical path — especially when the table was in
 * `tournament_move_pause` or had no active between-hand rest left.
 *
 * Pre-warming on seat-move announcement (`TournamentManager`) and roster
 * adoption (`adoptSeatRoster`) starts both read-only queries immediately in a
 * fire-and-forget, idempotent, lifecycle-guarded path so `deal_time_bank_reads`
 * resolves in 0 ms when the next hand deals.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { readAutoTimeBankPreferences } = vi.hoisted(() => ({
  readAutoTimeBankPreferences: vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, true]))),
}));

vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(),
    rpc: vi.fn(),
  },
  isTransientSupabaseError: () => false,
}));

vi.mock('../services/supabase/timeBankPreferences.js', () => ({
  readAutoTimeBankPreferences,
  writeAutoTimeBankPreference: vi.fn(async () => true),
}));

import { ServerTableEngine } from './ServerTableEngine.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function makeTournamentEngine(): any {
  const engine = new ServerTableEngine('table-dest-prewarm') as any;
  engine.tableInfo = {
    id: 'table-dest-prewarm',
    tournament_id: 'tourn-prewarm-1',
    club_id: 'club-1',
    game_variant: 'plo4',
    max_players: 8,
    small_blind: 50,
    big_blind: 100,
    ante: 0,
    turn_time_seconds: 15,
    time_bank_seconds: 30,
  };

  engine.running = true;
  engine.isCurrentEngine = () => true;
  engine.lifecycleCanMutate = () => true;
  engine.terminalCloseoutPaused = false;
  engine.maintenancePaused = false;
  engine.tournamentMovePauseOwners = new Set();
  engine.canUseTournamentTimeBankCache = () => null;
  return engine;
}

describe('seatMovePrewarmsTimeBankReadsBeforeDeal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readAutoTimeBankPreferences.mockImplementation(
      async (ids: string[]) => new Map(ids.map((id) => [id, true]))
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pre-warms moved players even during tournament_move_pause and resolves deal_time_bank_reads in 0 ms with zero extra DB reads', async () => {
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 1, 5, 0, 0) });
    const engine = makeTournamentEngine();

    // Destination table is currently paused for the incoming tournament move.
    engine.tournamentMovePauseOwners.add('balancer-move-1');

    const fetchExtras = vi.fn(async (ids: string[]) => {
      await new Promise((r) => setTimeout(r, 120));
      return new Map(ids.map((id) => [id, { extraSeconds: 45, unlimitedActivations: true }]));
    });
    engine.fetchTimeBankExtras = fetchExtras;

    readAutoTimeBankPreferences.mockImplementation(async (ids: string[]) => {
      await new Promise((r) => setTimeout(r, 90));
      return new Map(ids.map((id) => [id, true]));
    });

    // Seat move announced for arriving player -> fires non-blocking pre-warm immediately.
    engine.prewarmTimeBankReadsForArrivals(['u-moved-1']);
    expect(fetchExtras).toHaveBeenCalledTimes(1);
    expect(fetchExtras).toHaveBeenCalledWith(['u-moved-1']);
    expect(readAutoTimeBankPreferences).toHaveBeenCalledTimes(1);
    expect(readAutoTimeBankPreferences).toHaveBeenCalledWith(['u-moved-1']);

    // Idempotent: repeated announcement + roster adoption + prepareTimeBankReads do not re-fetch.
    engine.prewarmTimeBankReadsForArrivals(['u-moved-1']);
    engine.adoptSeatRoster([
      {
        seat_number: 3,
        user_id: 'u-moved-1',
        username: 'MovedHero',
        occupancy_id: 'occ-moved-1',
        stack: 5000,
      },
    ]);
    engine.tournamentMovePauseOwners.clear();
    engine.prepareTimeBankReads(engine.seatedPlayers);
    expect(fetchExtras).toHaveBeenCalledTimes(1);
    expect(readAutoTimeBankPreferences).toHaveBeenCalledTimes(1);

    // Move RPC / pause completes while pre-warmed reads settle in the background.
    await vi.advanceTimersByTimeAsync(150);

    // Deal time: takePreparedTimeBankExtras + takePreparedAutoTimeBankPreferences resolve
    // immediately (0 ms) without issuing another DB query.
    let resolved = false;
    let extras!: Map<string, { extraSeconds: number; unlimitedActivations: boolean }>;
    let prefs!: Map<string, boolean>;
    const dealReadPromise = Promise.all([
      engine.takePreparedTimeBankExtras(['u-moved-1']),
      engine.takePreparedAutoTimeBankPreferences(['u-moved-1']),
    ]).then(([e, p]) => {
      extras = e;
      prefs = p;
      resolved = true;
    });

    await vi.advanceTimersByTimeAsync(0);
    await dealReadPromise;

    expect(resolved).toBe(true);
    expect(fetchExtras).toHaveBeenCalledTimes(1);
    expect(readAutoTimeBankPreferences).toHaveBeenCalledTimes(1);
    expect(extras.get('u-moved-1')).toEqual({ extraSeconds: 45, unlimitedActivations: true });
    expect(prefs.get('u-moved-1')).toBe(true);
  });

  it('triggers pre-warming automatically from adoptSeatRoster for newly arriving tournament players', async () => {
    const engine = makeTournamentEngine();
    const fetchExtras = vi.fn(
      async (ids: string[]) =>
        new Map(ids.map((id) => [id, { extraSeconds: 20, unlimitedActivations: false }]))
    );
    engine.fetchTimeBankExtras = fetchExtras;

    engine.adoptSeatRoster([
      {
        seat_number: 1,
        user_id: 'u-arrived-2',
        username: 'ArrivedPlayer',
        occupancy_id: 'occ-arrived-2',
        stack: 3000,
      },
    ]);

    expect(fetchExtras).toHaveBeenCalledTimes(1);
    expect(fetchExtras).toHaveBeenCalledWith(['u-arrived-2']);
    expect(readAutoTimeBankPreferences).toHaveBeenCalledTimes(1);
    expect(readAutoTimeBankPreferences).toHaveBeenCalledWith(['u-arrived-2']);

    const [extras, prefs] = await Promise.all([
      engine.takePreparedTimeBankExtras(['u-arrived-2']),
      engine.takePreparedAutoTimeBankPreferences(['u-arrived-2']),
    ]);
    expect(fetchExtras).toHaveBeenCalledTimes(1);
    expect(readAutoTimeBankPreferences).toHaveBeenCalledTimes(1);
    expect(extras.get('u-arrived-2')?.extraSeconds).toBe(20);
    expect(prefs.get('u-arrived-2')).toBe(true);
  });

  it('respects lifecycle guards, never throws into seat-move paths, and falls back inline on pre-warm failure', async () => {
    const engine = makeTournamentEngine();
    let attempt = 0;
    const fetchExtras = vi.fn(async (ids: string[]) => {
      attempt++;
      if (attempt === 1) throw new Error('transient_prewarm_failure');
      return new Map(ids.map((id) => [id, { extraSeconds: 60, unlimitedActivations: false }]));
    });
    engine.fetchTimeBankExtras = fetchExtras;

    // Stopped or superseded engine never fires speculative reads.
    engine.running = false;
    engine.prewarmTimeBankReadsForArrivals(['u-stopped']);
    expect(fetchExtras).not.toHaveBeenCalled();

    engine.running = true;
    engine.isCurrentEngine = () => false;
    engine.prewarmTimeBankReadsForArrivals(['u-superseded']);
    expect(fetchExtras).not.toHaveBeenCalled();

    // Active engine: rejecting pre-warm never throws or leaks unhandledRejection,
    // and deal time falls back cleanly inline.
    engine.isCurrentEngine = () => true;
    expect(() => engine.prewarmTimeBankReadsForArrivals(['u-retry'])).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();

    const extras = await engine.takePreparedTimeBankExtras(['u-retry']);
    expect(fetchExtras).toHaveBeenCalledTimes(2);
    expect(extras.get('u-retry')?.extraSeconds).toBe(60);

    // Synchronous throw inside fetchTimeBankExtras is swallowed safely.
    engine.fetchTimeBankExtras = vi.fn(() => {
      throw new Error('sync_boom');
    });
    expect(() => engine.prewarmTimeBankReadsForArrivals(['u-sync-boom'])).not.toThrow();
  });

  it('wires seat-move announcement and roster adoption to prewarmTimeBankReadsForArrivals', () => {
    const managerSrc = readFileSync(
      join(REPO, 'server/src/tournament/TournamentManager.ts'),
      'utf8'
    );
    const baseSrc = readFileSync(join(REPO, 'server/src/engine/ServerTableEngineBase.ts'), 'utf8');
    expect(managerSrc).toContain('?.prewarmTimeBankReadsForArrivals?.([input.userId])');
    expect(managerSrc).toContain('?.prewarmTimeBankReadsForArrivals?.([member.user_id])');
    expect(baseSrc).toContain('this.prewarmTimeBankReadsForArrivals(newTournamentArrivals)');
  });
});
