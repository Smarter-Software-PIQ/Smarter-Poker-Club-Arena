import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_HORSE_SIMULATED_PRESENCE_CONFIG,
  HorseSimulatedPresence,
  horsePresenceTierForUser,
} from './HorseSimulatedPresence.js';

describe('HorseSimulatedPresence', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-05T18:00:00Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('defaults to 30% break disconnect rate and 10–15s mid-hand fold disconnect duration', () => {
    expect(DEFAULT_HORSE_SIMULATED_PRESENCE_CONFIG.breakDisconnectProbability).toBe(0.3);
    expect(DEFAULT_HORSE_SIMULATED_PRESENCE_CONFIG.midHandDurationMinMs).toBe(10_000);
    expect(DEFAULT_HORSE_SIMULATED_PRESENCE_CONFIG.midHandDurationMaxMs).toBe(15_000);
    expect(DEFAULT_HORSE_SIMULATED_PRESENCE_CONFIG.tournamentMoveBlipProbability).toBe(0.1);
  });

  it('assigns deterministic persona tiers whose multipliers average 1.00 across a fleet', () => {
    const counts = { casual: 0, regular: 0, grinder: 0 };
    let sum = 0;
    for (let i = 0; i < 300; i += 1) {
      const id = `horse-fleet-user-${i}`;
      const first = horsePresenceTierForUser(id);
      const second = horsePresenceTierForUser(id);
      expect(second).toEqual(first);
      counts[first.tier] += 1;
      sum += first.multiplier;
    }
    expect(counts.casual).toBeGreaterThan(70);
    expect(counts.regular).toBeGreaterThan(70);
    expect(counts.grinder).toBeGreaterThan(70);
    expect(sum / 300).toBeGreaterThan(0.95);
    expect(sum / 300).toBeLessThan(1.05);
  });

  it('supports all three break curves (quick, coffee/bathroom, last-second returner) and reconnects before break end', () => {
    // Pattern 1 (quick): roll 0.05 (< 0.4), start 10s, duration 20s
    // Pattern 2 (coffee): roll 0.50 (0.4..0.8), start 3s, duration 120s
    // Pattern 3 (last-second returner): roll 0.90 (>= 0.8), start 5s, returnLead 5s => duration 290s (reconnects at 295s of 300s)
    const rngValues = [
      0.01,
      0.05,
      0.0,
      0.0, // horse-quick
      0.01,
      0.5,
      0.0,
      0.0, // horse-coffee
      0.01,
      0.9,
      0.0,
      0.0, // horse-returner
      0.99, // horse-connected (stays connected)
    ];
    let idx = 0;
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => rngValues[idx++] ?? 0.99,
    });

    presence.onBreakStarted(
      ['horse-quick', 'horse-coffee', 'horse-returner', 'horse-connected'],
      300_000
    );

    // At t=0 nobody is disconnected yet
    expect(presence.getDisconnectedUserIds()).toEqual([]);

    // At t=3s: horse-coffee disconnects
    vi.advanceTimersByTime(3_000);
    expect(presence.isDisconnected('horse-coffee')).toBe(true);
    expect(presence.isDisconnected('horse-quick')).toBe(false);
    expect(presence.isDisconnected('horse-returner')).toBe(false);

    // At t=5s: horse-returner disconnects
    vi.advanceTimersByTime(2_000);
    expect(presence.isDisconnected('horse-returner')).toBe(true);

    // At t=10s: horse-quick disconnects
    vi.advanceTimersByTime(5_000);
    expect(presence.isDisconnected('horse-quick')).toBe(true);
    expect(presence.isDisconnected('horse-connected')).toBe(false);

    // At t=30s: horse-quick has reconnected (10s + 20s)
    vi.advanceTimersByTime(20_000);
    expect(presence.isDisconnected('horse-quick')).toBe(false);
    expect(presence.isDisconnected('horse-coffee')).toBe(true);
    expect(presence.isDisconnected('horse-returner')).toBe(true);

    // At t=123s: horse-coffee has reconnected (3s + 120s), horse-returner still out
    vi.advanceTimersByTime(93_000);
    expect(presence.isDisconnected('horse-coffee')).toBe(false);
    expect(presence.isDisconnected('horse-returner')).toBe(true);

    // At t=295s (5s before 300s break end): horse-returner pops back in right before break ends!
    vi.advanceTimersByTime(172_000);
    expect(presence.isDisconnected('horse-returner')).toBe(false);
    expect(presence.getDisconnectedUserIds()).toEqual([]);
    expect(presence.getStats().breakDisconnects).toBe(3);
  });

  it('evaluates mid-break late-registration arrivals and clears departed horses on syncBreakHorses', () => {
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => 0.0, // select every horse, quick pattern, min start & duration
    });

    presence.onBreakStarted(['horse-1'], 300_000);
    vi.advanceTimersByTime(10_000);
    expect(presence.isDisconnected('horse-1')).toBe(true);

    // Mid-break: horse-1 leaves, horse-late arrives with 40s remaining
    presence.syncBreakHorses(['horse-late'], 40_000);
    expect(presence.isDisconnected('horse-1')).toBe(false);

    // horse-late disconnects within the remaining window and reconnects before break end
    vi.advanceTimersByTime(15_000);
    expect(presence.isDisconnected('horse-late')).toBe(true);
    vi.advanceTimersByTime(30_000);
    expect(presence.isDisconnected('horse-late')).toBe(false);
  });

  it('immediately reconnects all break-disconnected horses when break ends', () => {
    let notifyCount = 0;
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {
        notifyCount += 1;
      },
      random: () => 0.0,
    });

    presence.onBreakStarted(['horse-1', 'horse-2'], 300_000);
    vi.advanceTimersByTime(10_000);
    expect(presence.getDisconnectedUserIds().sort()).toEqual(['horse-1', 'horse-2']);

    const beforeEnd = notifyCount;
    presence.onBreakEnded();
    expect(presence.getDisconnectedUserIds()).toEqual([]);
    expect(notifyCount).toBe(beforeEnd + 1);

    vi.advanceTimersByTime(120_000);
    expect(presence.getDisconnectedUserIds()).toEqual([]);
  });

  it('disconnects a folded horse in cash or tournament play for 10–15 seconds and then reconnects', () => {
    const events: Array<{ at: number; ids: string[] }> = [];
    let elapsed = 0;
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => events.push({ at: elapsed, ids: presence.getDisconnectedUserIds() }),
      random: () => 0.0,
      now: () => elapsed,
    });

    presence.onHandStarted(42);
    presence.onHorseFolded('horse-7', 42, () => true, 3);

    expect(presence.isDisconnected('horse-7')).toBe(false);

    elapsed += 1_200;
    vi.advanceTimersByTime(1_200);
    expect(presence.isDisconnected('horse-7')).toBe(true);

    elapsed += 9_900;
    vi.advanceTimersByTime(9_900);
    expect(presence.isDisconnected('horse-7')).toBe(true);

    elapsed += 100;
    vi.advanceTimersByTime(100);
    expect(presence.isDisconnected('horse-7')).toBe(false);
    expect(events).toEqual([
      { at: 1_200, ids: ['horse-7'] },
      { at: 11_200, ids: [] },
    ]);
    expect(presence.getStats().foldDisconnects).toBe(1);
  });

  it('skips post-fold disconnect when <= 1 active player remains (hand is already ending)', () => {
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => 0.0,
    });

    presence.onHandStarted(7);
    presence.onHorseFolded('horse-hu', 7, () => true, 1);
    vi.advanceTimersByTime(5_000);
    expect(presence.isDisconnected('horse-hu')).toBe(false);
    expect(presence.getStats().foldDisconnects).toBe(0);
  });

  it('NEVER leaves a horse disconnected when a new hand is dealt in (break, fold, idle, or move)', () => {
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => 0.0,
    });

    // 1. Fold disconnect cleared at HAND_START
    presence.onHandStarted(10);
    presence.onHorseFolded('horse-1', 10, () => true, 3);
    vi.advanceTimersByTime(1_200);
    expect(presence.isDisconnected('horse-1')).toBe(true);
    presence.onHandStarted(11);
    expect(presence.isDisconnected('horse-1')).toBe(false);

    // 2. Pending pre-disconnect timer cancelled at HAND_START
    presence.onHorseFolded('horse-2', 11, () => true, 3);
    presence.onHandStarted(12);
    vi.advanceTimersByTime(5_000);
    expect(presence.isDisconnected('horse-2')).toBe(false);

    // 3. Tournament table-move blip cleared at HAND_START
    presence.onHorseSeatedAfterMove('horse-moved');
    expect(presence.isDisconnected('horse-moved')).toBe(true);
    presence.onHandStarted(13);
    expect(presence.isDisconnected('horse-moved')).toBe(false);

    // 4. Idle cash-table disconnect cleared at HAND_START
    presence.onCashTableIdle(['horse-cash']);
    vi.advanceTimersByTime(25_000);
    expect(presence.isDisconnected('horse-cash')).toBe(true);
    presence.onHandStarted(14);
    expect(presence.isDisconnected('horse-cash')).toBe(false);
  });

  it('triggers brief 2–5s reconnect blip on ~10% of tournament table-balance moves', () => {
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => 0.05, // < 0.10
    });

    presence.onHorseSeatedAfterMove('horse-move-1');
    expect(presence.isDisconnected('horse-move-1')).toBe(true);
    expect(presence.getStats().moveDisconnects).toBe(1);

    vi.advanceTimersByTime(5_000);
    expect(presence.isDisconnected('horse-move-1')).toBe(false);
  });

  it('occasionally disconnects and reconnects seated horses on idle cash tables', () => {
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => 0.0,
    });

    presence.onCashTableIdle(['horse-cash-1']);
    expect(presence.isDisconnected('horse-cash-1')).toBe(false);

    // After first idle check (25s), disconnects for min 15s
    vi.advanceTimersByTime(25_000);
    expect(presence.isDisconnected('horse-cash-1')).toBe(true);
    expect(presence.getStats().idleDisconnects).toBe(1);

    vi.advanceTimersByTime(15_000);
    expect(presence.isDisconnected('horse-cash-1')).toBe(false);
  });

  it('aborts mid-hand disconnect if the horse is no longer folded when the delay fires', () => {
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => 0.0,
    });

    let stillFolded = true;
    presence.onHandStarted(5);
    presence.onHorseFolded('horse-3', 5, () => stillFolded, 3);

    stillFolded = false;
    vi.advanceTimersByTime(5_000);
    expect(presence.isDisconnected('horse-3')).toBe(false);
  });

  it('respects per-horse cooldown and max concurrent mid-hand disconnects', () => {
    let clock = 1_000_000;
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => 0.0,
      now: () => clock,
    });

    presence.onHandStarted(1);
    presence.onHorseFolded('horse-1', 1, () => true, 4);
    presence.onHorseFolded('horse-2', 1, () => true, 4);
    presence.onHorseFolded('horse-3', 1, () => true, 4);

    clock += 1_200;
    vi.advanceTimersByTime(1_200);
    expect(presence.getDisconnectedUserIds().sort()).toEqual(['horse-1', 'horse-2']);
    expect(presence.isDisconnected('horse-3')).toBe(false);

    clock += 30_000;
    presence.onHandStarted(2);
    presence.onHorseFolded('horse-1', 2, () => true, 4);
    clock += 5_000;
    vi.advanceTimersByTime(5_000);
    expect(presence.isDisconnected('horse-1')).toBe(false);
  });

  it('cancels all timers cleanly on stop() and clearPlayer()', () => {
    let notifies = 0;
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {
        notifies += 1;
      },
      random: () => 0.0,
    });

    presence.onBreakStarted(['horse-1', 'horse-2'], 300_000);
    vi.advanceTimersByTime(10_000);
    expect(presence.isDisconnected('horse-1')).toBe(true);

    presence.clearPlayer('horse-1');
    expect(presence.isDisconnected('horse-1')).toBe(false);
    expect(presence.isDisconnected('horse-2')).toBe(true);

    const beforeStop = notifies;
    presence.stop();
    expect(presence.getDisconnectedUserIds()).toEqual([]);
    vi.advanceTimersByTime(120_000);
    expect(notifies).toBe(beforeStop);
  });

  it('clamps early-parked break timers when a shorter true break_ends_at_ms lands via syncBreakHorses', () => {
    // Table parks early with pauseMaxWaitMs = 600s, rolling a last-second returner
    // scheduled to reconnect at ~595s (returnLead = 5s).
    const rngValues = [0.01, 0.9, 0.0, 0.0];
    let idx = 0;
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => rngValues[idx++] ?? 0.99,
      now: () => Date.now(),
    });

    presence.onBreakStarted(['horse-early'], 600_000);
    vi.advanceTimersByTime(5_000);
    expect(presence.isDisconnected('horse-early')).toBe(true);

    // 15s later, beginBreakCountdown stamps the real 60s remaining break.
    vi.advanceTimersByTime(15_000);
    presence.syncBreakHorses(['horse-early'], 60_000);

    // Still disconnected at 54s after sync (6s before true break end)
    vi.advanceTimersByTime(54_000);
    expect(presence.isDisconnected('horse-early')).toBe(true);

    // Reconnects at 55s after sync (5s before true break end), NOT at 595s!
    vi.advanceTimersByTime(1_000);
    expect(presence.isDisconnected('horse-early')).toBe(false);
  });

  it('removes departed horses from cashIdleHorseIds on clearPlayer so future idle ticks never re-disconnect them', () => {
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => 0.0,
    });

    presence.onCashTableIdle(['horse-leaving', 'horse-staying']);
    presence.clearPlayer('horse-leaving');

    vi.advanceTimersByTime(25_000);
    expect(presence.isDisconnected('horse-leaving')).toBe(false);
    expect(presence.isDisconnected('horse-staying')).toBe(true);

    // Clearing the last idle horse stops the idle loop completely.
    presence.clearPlayer('horse-staying');
    vi.advanceTimersByTime(120_000);
    expect(presence.getDisconnectedUserIds()).toEqual([]);
  });
});
