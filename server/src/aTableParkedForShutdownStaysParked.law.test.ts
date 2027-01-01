/**
 * LAW: A TABLE THE SHUTDOWN DRAIN PARKED DEALS NO HAND BEFORE IT IS STOPPED
 * (Nightly 35K restart, December 30 2026).
 *
 * GameServer.performStop asks every table to park after its current hand,
 * waits up to twelve seconds for them to arrive, and then stops them all.
 * The pause carried those same twelve seconds as its own safety timeout,
 * counted from the moment each table parked. At 21:25:37 Chicago the first
 * table parked 3.9 s into shutdown, the drain window closed at 15.8 s, and
 * from 15.9 s to 20.0 s seventeen tables timed out of the pause and went back
 * to dealing, into the dealer stop that began at 20.0 s.
 *
 * This file drives the real engine's pause gate at that timing, and pins the
 * arithmetic that keeps the hold longer than the shutdown itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ServerTableEngine } from './engine/ServerTableEngine.js';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const GAME_SERVER = read('./GameServer.ts');
const INDEX = read('./index.ts');

const constant = (source: string, name: string): number => {
  const match = new RegExp(`const ${name} = ([0-9_]+);`).exec(source);
  expect(match, name).not.toBeNull();
  return Number(match![1]!.replaceAll('_', ''));
};

const DRAIN_BUDGET_MS = constant(GAME_SERVER, 'DRAIN_BUDGET_MS');
const SHUTDOWN_PARK_HOLD_MS = constant(GAME_SERVER, 'SHUTDOWN_PARK_HOLD_MS');
const SHUTDOWN_DEADLINE_MS = constant(INDEX, 'SHUTDOWN_DEADLINE_MS');

/** The measured shutdown of 2026-12-31 03:25:37Z, in ms since SIGTERM. */
const FIRST_TABLE_PARKED_AT = 3_900;
const DEALER_STOPS_BEGAN_AT = 20_000;

const TABLE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function engineBetweenHands(): any {
  const e = new ServerTableEngine(TABLE) as any;
  e.running = true;
  e.isCurrentEngine = () => true;
  e.handCount = 7;
  e.handController = null;
  e.tableInfo = { action_time_seconds: 15, game_variant: 'nlh' };
  e.seatedPlayers = [1, 2, 3].map((seat) => ({
    seat_number: seat,
    user_id: `u${seat}`,
    username: `p${seat}`,
    stack: 1500,
    is_horse: seat !== 1,
  }));
  e.waitingForBB = new Set<string>();
  e.disconnectEngine = { isSittingOut: () => false };
  e.persistPresenceForRestart = async () => undefined;
  e.markProgress();
  return e;
}

/** Park at the gate the way the dealing loop does, and say when the loop is back. */
function parkAtGate(e: any): { back: () => boolean } {
  let returned = false;
  void (e.awaitPauseGate() as Promise<void>).then(() => {
    returned = true;
  });
  return { back: () => returned };
}

describe('LAW: a table the shutdown drain parked deals no hand before it is stopped', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-12-31T03:25:37Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('with the hold the drain now asks for, a parked table is still parked when the dealers are stopped, and at the hard deadline', async () => {
    const e = engineBetweenHands();
    e.pauseAfterHand(SHUTDOWN_PARK_HOLD_MS, { beforeNextHand: true });
    await vi.advanceTimersByTimeAsync(FIRST_TABLE_PARKED_AT);
    const gate = parkAtGate(e);
    await vi.advanceTimersByTimeAsync(DEALER_STOPS_BEGAN_AT - FIRST_TABLE_PARKED_AT);
    expect(gate.back()).toBe(false);
    expect(e.isDrained()).toBe(true);
    await vi.advanceTimersByTimeAsync(SHUTDOWN_DEADLINE_MS - DEALER_STOPS_BEGAN_AT);
    expect(gate.back()).toBe(false);
    expect(e.isDrained()).toBe(true);
  });

  it('with the drain window as its hold, the same table was back at the deal 15.9 s in: the defect', async () => {
    const e = engineBetweenHands();
    e.pauseAfterHand(DRAIN_BUDGET_MS, { beforeNextHand: true });
    await vi.advanceTimersByTimeAsync(FIRST_TABLE_PARKED_AT);
    const gate = parkAtGate(e);
    await vi.advanceTimersByTimeAsync(DRAIN_BUDGET_MS - 1);
    expect(gate.back()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(gate.back()).toBe(true);
    expect(FIRST_TABLE_PARKED_AT + DRAIN_BUDGET_MS).toBeLessThan(DEALER_STOPS_BEGAN_AT);
  });

  it('the hold outlasts the whole shutdown, and the wait for hands is unchanged', () => {
    // Nothing but the stop ends the park: the process exits at the hard
    // deadline before the hold can run out, even for a table that parks at
    // the very end of the drain window.
    expect(SHUTDOWN_PARK_HOLD_MS).toBeGreaterThan(SHUTDOWN_DEADLINE_MS + DRAIN_BUDGET_MS);
    expect(DRAIN_BUDGET_MS).toBe(12_000);
    expect(SHUTDOWN_DEADLINE_MS).toBe(40_000);
  });

  it('the drain asks every table for that hold, before the next hand, and still waits only the drain window', () => {
    const stop = GAME_SERVER.slice(
      GAME_SERVER.indexOf('const DRAIN_BUDGET_MS = 12_000;'),
      GAME_SERVER.indexOf("markShutdownStep('final-lifecycle-drain')")
    );
    expect(stop).toMatch(
      /engine\.pauseAfterHand\(SHUTDOWN_PARK_HOLD_MS,\s*\{\s*beforeNextHand:\s*true\s*\}\)/
    );
    expect(stop).not.toMatch(/pauseAfterHand\(DRAIN_BUDGET_MS/);
    expect(stop).toContain('const drainDeadline = Date.now() + DRAIN_BUDGET_MS;');
    // Nothing in the shutdown path resumes a table it parked.
    expect(stop).not.toMatch(/resumeDealing\(/);
  });
});
