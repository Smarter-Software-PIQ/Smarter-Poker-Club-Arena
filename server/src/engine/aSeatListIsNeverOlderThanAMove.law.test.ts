/**
 * LAW: no hand is dealt from a seat list read before the table last paused
 * (2026-12-22, Morning Free Buy a977ebe2 and Midday Free Buy 1b2e02f0).
 *
 * #13961 reads the next roster 650 ms before a long showdown hold ends. A
 * balance move can then park the table, take a player away and release it, all
 * inside the 1.5 s that read was trusted for. The table dealt the player who
 * had gone, the database refused the hand, and the refusal stopped the whole
 * event. All 13 refusals of the day followed a move out of that table 0.5 to
 * 1.1 s earlier.
 *
 * A seat leaves a live table only while the table stands at the pause gate, so
 * reaching the gate throws the early read away.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../services/supabase/client.js', () => ({
  supabase: { rpc: vi.fn() },
  maintenanceSupabase: { rpc: vi.fn() },
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  reportWarning: vi.fn(),
}));
import { ServerTableEngine } from './ServerTableEngine.js';

const NOW = Date.UTC(2026, 11, 22, 19, 24, 28);

function table() {
  const engine = Object.create(ServerTableEngine.prototype) as any;
  const state: Record<string, unknown> = {
    tableId: '11111111-1111-4111-8111-111111111111',
    running: true,
    isTournamentTable: () => true,
    lifecycleCanMutate: () => true,
    dealingHaltLock: false,
    handForHandPaused: false,
    maintenancePaused: false,
    finalTableDealPaused: false,
    terminalCloseoutPaused: false,
    weeklyPayoutPauseOwners: new Set(),
    weeklyPayoutBoundaryListeners: new Set(),
    tournamentMovePauseOwners: new Set(),
    parkedBetweenHandsSinceMs: 0,
    pauseMaxWaitMs: null,
    tableFSM: { state: 'waiting', transition: vi.fn() },
    setLoopPhase: vi.fn(),
    notifyPauseOwnersSnapshot: vi.fn(),
    armUnclaimedTournamentMovePauseExpiry: vi.fn(),
    notifyBoundaryPauseWaiters: vi.fn(),
    isNextHandPaused(this: any) {
      return this.tournamentMovePauseOwners.size > 0;
    },
  };
  // Some of these are getters on the real engine, so each is defined here.
  for (const [key, value] of Object.entries(state))
    Object.defineProperty(engine, key, { value, writable: true, configurable: true });
  engine.preparedLoadSeats = {
    at: Date.now(),
    arrivalGeneration: 0,
    promise: Promise.resolve([{ user_id: 'the-player-about-to-move' }]),
  };
  return engine;
}

afterEach(() => vi.useRealTimers());

describe('a seat list is never older than a move', () => {
  it('throws the early read away when a move parks and releases the table inside its age limit', async () => {
    vi.useFakeTimers({ now: NOW });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const engine = table();
    engine.tournamentMovePauseOwners.add('balance');
    void engine.awaitPauseGate();
    await vi.advanceTimersByTimeAsync(500);
    engine.tournamentMovePauseOwners.delete('balance'); // the player has gone
    expect(engine.isNextHandPaused()).toBe(false);
    expect(engine.takePreparedLoadSeats()).toBeNull();
  });

  it('keeps it for a table that never paused', async () => {
    vi.useFakeTimers({ now: NOW });
    const engine = table();
    const early = engine.preparedLoadSeats.promise;
    await engine.awaitPauseGate();
    expect(engine.takePreparedLoadSeats()).toBe(early);
  });
});
