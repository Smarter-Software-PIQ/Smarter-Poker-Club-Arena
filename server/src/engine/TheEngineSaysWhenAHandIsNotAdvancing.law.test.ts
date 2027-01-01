/**
 * LAW: THE ENGINE SAYS WHEN A HAND IS NOT ADVANCING, AND NEVER DURING A
 * LEGITIMATE WAIT (owner order, December 30 2026).
 *
 * On December 30 tables of the Nightly 35K stopped in the middle of a hand for
 * minutes. The client cannot tell a table whose engine is not advancing from a
 * player using a time bank, so the felt said nothing. The engine now publishes
 * its own verdict, `engine_no_progress_since_ms`, on every table snapshot:
 *
 *  1. It is the table watchdog's mid-hand stall verdict: a live hand, no
 *     progress for WATCHDOG_STALL_MS, and no server-owned decision clock.
 *  2. It is null during a turn clock, a time bank, a break or hold that has
 *     parked the table, a mid-hand fence, the maintenance freeze, between
 *     hands and on a stopped engine.
 *  3. A stalled hand publishes nothing by itself, so the heartbeat pushes one
 *     snapshot when the verdict turns on and one when it turns off, after the
 *     watchdog has had its turn.
 *  4. It reads no seat: nothing in it asks who is a horse.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerTableEngine } from './ServerTableEngine.js';
import { setMaintenanceFrozen } from '../maintenance/freezeState.js';

const TABLE = 'f76f9d68-0000-4000-8000-000000000001';
const PLAYER = '08e6ca56-5cdf-4fda-9443-a01b2f7a158b';
const OPPONENT = '2610f833-88cd-4a55-b255-75b75070b5da';
const SEAT = 3;
const STALL_MS = (ServerTableEngine as any).WATCHDOG_STALL_MS as number;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 31, 2, 45, 0));
});
afterEach(() => {
  setMaintenanceFrozen(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function buildEngine() {
  const engine = new ServerTableEngine(TABLE) as any;
  engine.running = true;
  engine.isCurrentEngine = () => true;
  engine.lifecycleCanMutate = () => true;
  engine.tableInfo = { action_time_seconds: 15 };
  const state = {
    currentPlayerSeat: SEAT,
    currentBet: 10,
    stage: 'flop',
    pot: 100,
    players: [
      { user_id: PLAYER, seat: SEAT, bet: 0, stack: 1000, is_folded: false, is_all_in: false },
      { user_id: OPPONENT, seat: 4, bet: 10, stack: 1000, is_folded: false, is_all_in: false },
    ],
  };
  engine.handController = { getState: () => state, continueRunout: vi.fn() };
  engine.seatedPlayers = [
    { seat_number: SEAT, user_id: PLAYER, stack: 1000 },
    { seat_number: 4, user_id: OPPONENT, stack: 1000 },
  ];
  engine.killForRestart = vi.fn();
  engine.broadcastCurrentState = vi.fn(async () => {});
  return engine;
}

describe('the verdict', () => {
  it('names when the table last advanced once a live hand has not moved for the stall window', () => {
    expect(STALL_MS).toBe(45_000);
    const engine = buildEngine();
    const lastMoved = Date.now() - STALL_MS - 1;
    engine.lastProgressAtMs = lastMoved;
    expect(engine.handNotAdvancingSinceMs()).toBe(lastMoved);
    // Not a moment before the watchdog's own window.
    engine.lastProgressAtMs = Date.now() - STALL_MS;
    expect(engine.handNotAdvancingSinceMs()).toBe(null);
    engine.preciseTimer.dispose();
  });

  it('is null during a turn clock and a time bank, however long they run', () => {
    const engine = buildEngine();
    engine.tableInfo.action_time_seconds = 90;
    engine.startTurnTimer(PLAYER, SEAT, 90);
    engine.lastProgressAtMs = Date.now() - 60_000;
    expect(engine.hasLiveDecisionClock()).toBe(true);
    expect(engine.handNotAdvancingSinceMs()).toBe(null);
    // The clock has run out and nothing happened: now it is a stall.
    const deadline = engine.preciseTimer.getDeadline(TABLE, PLAYER);
    engine.preciseTimer.dispose();
    expect(engine.handNotAdvancingSinceMs(deadline + STALL_MS)).toBe(engine.lastProgressAtMs);
  });

  it('is null between hands, on a stopped engine and through the maintenance freeze', () => {
    const between = buildEngine();
    between.handController = null;
    between.lastProgressAtMs = Date.now() - 10 * 60_000;
    expect(between.handNotAdvancingSinceMs()).toBe(null);
    between.preciseTimer.dispose();

    const stopped = buildEngine();
    stopped.running = false;
    stopped.lastProgressAtMs = Date.now() - 10 * 60_000;
    expect(stopped.handNotAdvancingSinceMs()).toBe(null);
    stopped.preciseTimer.dispose();

    const frozen = buildEngine();
    frozen.lastProgressAtMs = Date.now() - 10 * 60_000;
    setMaintenanceFrozen(true);
    expect(frozen.handNotAdvancingSinceMs()).toBe(null);
    setMaintenanceFrozen(false);
    expect(frozen.handNotAdvancingSinceMs()).toBe(frozen.lastProgressAtMs);
    frozen.preciseTimer.dispose();
  });

  it('is null under every hold that has parked the table or fenced the hand', () => {
    for (const fence of ['finalTableDealPaused', 'terminalCloseoutPaused'] as const) {
      const engine = buildEngine();
      engine.lastProgressAtMs = Date.now() - 10 * 60_000;
      expect(engine.handNotAdvancingSinceMs()).not.toBe(null);
      engine[fence] = true;
      expect(engine.isParkedByDesign()).toBe(true);
      expect(engine.handNotAdvancingSinceMs(), fence).toBe(null);
      engine.preciseTimer.dispose();
    }
    // Whatever isParkedByDesign answers is honoured: break, hand-for-hand and
    // a table move park between hands, where no hand exists to be stalled.
    const engine = buildEngine();
    engine.lastProgressAtMs = Date.now() - 10 * 60_000;
    engine.isParkedByDesign = () => true;
    expect(engine.handNotAdvancingSinceMs()).toBe(null);
    engine.preciseTimer.dispose();
  });
});

describe('the snapshot that carries it', () => {
  it('is pushed once when the verdict turns on and once when it turns off', () => {
    const engine = buildEngine();
    engine.lastProgressAtMs = Date.now() - 10_000;
    engine.publishHandNotAdvancingIfChanged();
    expect(engine.broadcastCurrentState).not.toHaveBeenCalled();
    engine.lastProgressAtMs = Date.now() - STALL_MS - 5_000;
    engine.publishHandNotAdvancingIfChanged();
    engine.publishHandNotAdvancingIfChanged();
    engine.publishHandNotAdvancingIfChanged();
    expect(engine.broadcastCurrentState).toHaveBeenCalledTimes(1);
    // The hand moves again.
    engine.lastProgressAtMs = Date.now();
    engine.publishHandNotAdvancingIfChanged();
    engine.publishHandNotAdvancingIfChanged();
    expect(engine.broadcastCurrentState).toHaveBeenCalledTimes(2);
    engine.preciseTimer.dispose();
  });

  it('a snapshot that fails to publish never throws into the heartbeat', () => {
    const engine = buildEngine();
    engine.broadcastCurrentState = vi.fn(async () => {
      throw new Error('hub gone');
    });
    engine.lastProgressAtMs = Date.now() - STALL_MS - 5_000;
    expect(() => engine.publishHandNotAdvancingIfChanged()).not.toThrow();
    // Nor does a publish, or a verdict, that throws on the spot.
    engine.handNotAdvancingPublished = false;
    engine.broadcastCurrentState = vi.fn(() => {
      throw new Error('no hub');
    });
    expect(() => engine.publishHandNotAdvancingIfChanged()).not.toThrow();
    engine.handController = {
      getState: () => {
        throw new Error('hand state unreadable');
      },
    };
    expect(() => engine.publishHandNotAdvancingIfChanged()).not.toThrow();
    // Inside a snapshot an unreachable verdict is no verdict, never a throw.
    expect(engine.handNotAdvancingSinceMs()).toBe(null);
    engine.preciseTimer.dispose();
  });

  const read = (file: string) =>
    readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
  const strip = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

  it('rides every table snapshot, and the idle one clears it', () => {
    const engine = strip(read('./ServerTableEngine.ts'));
    expect(
      engine.match(/engine_no_progress_since_ms: this\.handNotAdvancingSinceMs\(\)/g)
    ).toHaveLength(2);
    expect(engine.match(/engine_no_progress_since_ms: null/g)).toHaveLength(1);
  });

  it('is published after the watchdog has had its turn, on the same tick', () => {
    const base = strip(read('./ServerTableEngineBase.ts'));
    expect(base).toMatch(
      /this\.runTableWatchdog\(\);\s*this\.publishHandNotAdvancingIfChanged\(\);/
    );
  });

  it('is the watchdog verdict and reads no seat', () => {
    const base = strip(read('./ServerTableEngineBase.ts'));
    const at = base.indexOf('public handNotAdvancingSinceMs(');
    expect(at).toBeGreaterThan(-1);
    const body = base.slice(at, base.indexOf('\n  }', at));
    expect(body).toContain('ServerTableEngineBase.WATCHDOG_STALL_MS');
    expect(body).toContain('this.hasLiveDecisionClock(now)');
    expect(body).toContain('this.isParkedByDesign()');
    expect(body).toContain('isMaintenanceFrozen()');
    expect(body).not.toMatch(/is_horse|seatedPlayers|isHorse/);
    // The watchdog it mirrors still judges a mid-hand stall the same way.
    const turns = strip(read('./ServerTableEngineTurns.ts'));
    expect(turns).toMatch(
      /if \(idleMs <= ServerTableEngineBase\.WATCHDOG_STALL_MS\) return;[\s\S]{0,200}if \(this\.hasLiveDecisionClock\(\)\) return;/
    );
  });
});
