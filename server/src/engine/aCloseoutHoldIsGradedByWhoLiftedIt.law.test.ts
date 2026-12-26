/**
 * A satellite parks every table at a bust until the authority answers whether
 * the field has reached its tickets. That wait used to be graded under the
 * label an EARLIER pause left on the table. December 24 2026, 11:36:59 PM CST,
 * table 7f90507b: 10.6 s behind a lost reply, entry still open, no break on,
 * recorded as 'scheduled_break' and forgiven by the hand-gap watch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerTableEngineBase } from './ServerTableEngineBase.js';
import { WATCH_GRADED_RULE_HOLD_KINDS } from './handCadenceSpec.js';

function table(): any {
  const engine = Object.create(ServerTableEngineBase.prototype) as any;
  engine.running = true;
  engine.tableId = '00000000-0000-4000-8000-000000000001';
  engine.handForHandPaused = false;
  engine.maintenancePaused = false;
  engine.terminalCloseoutPaused = false;
  engine.finalTableDealPaused = false;
  engine.tournamentMovePauseOwners = new Set();
  engine.claimedTournamentMovePauseOwners = new Set();
  engine.tournamentMovePauseExpiryTimers = new Map();
  engine.tournamentMoveOperations = new Set();
  engine.boundaryPauseWaiters = new Set();
  engine.handForHandResolve = null;
  engine.handController = null;
  engine.postHandTasksPromise = null;
  engine.settlementInFlight = new Set();
  engine.terminalBoundaryPendingGenerations = new Set();
  engine.terminalBoundaryPersistenceFailed = false;
  engine.pausedSinceMs = 0;
  engine.activeTournamentRuleHoldKind = null;
  engine.closeoutHoldKind = null;
  engine.pendingRuleHoldMs = 0;
  engine.pendingRuleHoldMaxSliceMs = 0;
  engine.pendingRuleHoldKind = null;
  engine.tableFSM = { state: 'waiting', transition: vi.fn() };
  return engine;
}

async function heldFor(engine: any, ms: number, release: () => void): Promise<void> {
  void engine.parkForTerminalCloseout(0);
  const gate = engine.awaitPauseGate();
  await vi.advanceTimersByTimeAsync(ms);
  release();
  await gate;
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-25T18:00:00Z') });
});
afterEach(() => vi.useRealTimers());

describe('the hold is graded by what it was, not by the last label on the table', () => {
  it.each(['scheduled_break', 'addon_break', null] as const)(
    'a stop the authority did not need is the engine own wait (label left behind: %s)',
    async (stale) => {
      const engine = table();
      engine.activeTournamentRuleHoldKind = stale;
      await heldFor(engine, 10_629, () => {
        engine.setCloseoutHoldKind('balance_park');
        engine.releaseTerminalCloseoutPause();
      });
      expect(engine.pendingRuleHoldKind).toBe('balance_park');
      expect(engine.pendingRuleHoldMs).toBe(10_629);
      expect(WATCH_GRADED_RULE_HOLD_KINDS).not.toContain('balance_park');
    }
  );

  it('the bubble stop is owed, even where a seat move left its label', async () => {
    const engine = table();
    engine.activeTournamentRuleHoldKind = 'balance_park';
    await heldFor(engine, 34_630, () => {
      engine.setCloseoutHoldKind('hand_for_hand');
      engine.releaseTerminalCloseoutPause();
    });
    expect(engine.pendingRuleHoldKind).toBe('hand_for_hand');
    expect(WATCH_GRADED_RULE_HOLD_KINDS).toContain('hand_for_hand');
  });

  it('a break that also holds the table keeps its own name', async () => {
    const engine = table();
    engine.activeTournamentRuleHoldKind = 'scheduled_break';
    engine.handForHandPaused = true;
    await heldFor(engine, 5_000, () => {
      engine.setCloseoutHoldKind('balance_park');
      engine.handForHandPaused = false;
      engine.releaseTerminalCloseoutPause();
    });
    expect(engine.pendingRuleHoldKind).toBe('scheduled_break');
  });

  it('one hold is never graded by the release of the one before it', async () => {
    const engine = table();
    await heldFor(engine, 1_000, () => {
      engine.setCloseoutHoldKind('balance_park');
      engine.releaseTerminalCloseoutPause();
    });
    engine.pendingRuleHoldKind = null;
    engine.pendingRuleHoldMaxSliceMs = 0;
    engine.activeTournamentRuleHoldKind = 'final_table_redraw';
    await heldFor(engine, 2_000, () => engine.releaseTerminalCloseoutPause());
    expect(engine.pendingRuleHoldKind).toBe('final_table_redraw');
  });
});
