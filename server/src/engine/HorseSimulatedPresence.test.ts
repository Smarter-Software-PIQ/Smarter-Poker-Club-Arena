import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_HORSE_SIMULATED_PRESENCE_CONFIG,
  HorseSimulatedPresence,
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
  });

  it('disconnects ~30% of seated AI horses during break for a short time and then reconnects them', () => {
    const changes: string[][] = [];
    // Deterministic RNG sequence: 10 horses, first 3 roll < 0.30, next 7 roll >= 0.30.
    // For each selected horse, 2 additional calls select startDelay and duration.
    const rngValues = [
      0.05,
      0.0,
      0.0, // horse-1: selected, min start delay, min duration
      0.15,
      0.5,
      0.5, // horse-2: selected, mid start delay, mid duration
      0.29,
      0.99,
      0.99, // horse-3: selected, max start delay, max duration
      0.3,
      0.45,
      0.55,
      0.65,
      0.75,
      0.85,
      0.95, // horses 4..10: stay connected
    ];
    let idx = 0;
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => changes.push(presence.getDisconnectedUserIds().sort()),
      random: () => rngValues[idx++] ?? 0.99,
    });

    const horses = Array.from({ length: 10 }, (_, i) => `horse-${i + 1}`);
    presence.onBreakStarted(horses, 300_000);

    // Nobody disconnects instantaneously at t=0.
    expect(presence.getDisconnectedUserIds()).toEqual([]);

    // After min start delay (3s), horse-1 disconnects.
    vi.advanceTimersByTime(3_000);
    expect(presence.isDisconnected('horse-1')).toBe(true);
    expect(presence.isDisconnected('horse-4')).toBe(false);

    // After max start delay (35s), horse-1 already reconnected (3s + 25s = 28s),
    // while horse-2 and horse-3 have disconnected.
    vi.advanceTimersByTime(32_000);
    expect(presence.isDisconnected('horse-1')).toBe(false);
    expect(presence.isDisconnected('horse-2')).toBe(true);
    expect(presence.isDisconnected('horse-3')).toBe(true);

    // Advance past max duration (90s): all horses have come back.
    vi.advanceTimersByTime(95_000);
    expect(presence.getDisconnectedUserIds()).toEqual([]);
    expect(changes.length).toBeGreaterThanOrEqual(6);
  });

  it('immediately reconnects all break-disconnected horses when break ends', () => {
    let notifyCount = 0;
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {
        notifyCount += 1;
      },
      random: () => 0.0, // select every horse, min delay & duration
    });

    presence.onBreakStarted(['horse-1', 'horse-2'], 300_000);
    vi.advanceTimersByTime(3_000);
    expect(presence.getDisconnectedUserIds().sort()).toEqual(['horse-1', 'horse-2']);

    const beforeEnd = notifyCount;
    presence.onBreakEnded();
    expect(presence.getDisconnectedUserIds()).toEqual([]);
    expect(notifyCount).toBe(beforeEnd + 1);

    // Advancing timers afterward never re-disconnects them.
    vi.advanceTimersByTime(120_000);
    expect(presence.getDisconnectedUserIds()).toEqual([]);
  });

  it('disconnects a folded horse during tournament play for 10–15 seconds and then reconnects', () => {
    const events: Array<{ at: number; ids: string[] }> = [];
    let elapsed = 0;
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => events.push({ at: elapsed, ids: presence.getDisconnectedUserIds() }),
      // 0.0 => passes probability roll, picks min fold delay (1200ms), min duration (10000ms)
      random: () => 0.0,
      now: () => elapsed,
    });

    presence.onHandStarted(42);
    presence.onHorseFolded('horse-7', 42, () => true);

    expect(presence.isDisconnected('horse-7')).toBe(false);

    elapsed += 1_200;
    vi.advanceTimersByTime(1_200);
    expect(presence.isDisconnected('horse-7')).toBe(true);

    // Still disconnected at 9.9s after disconnect
    elapsed += 9_900;
    vi.advanceTimersByTime(9_900);
    expect(presence.isDisconnected('horse-7')).toBe(true);

    // Reconnects at 10.0s
    elapsed += 100;
    vi.advanceTimersByTime(100);
    expect(presence.isDisconnected('horse-7')).toBe(false);
    expect(events).toEqual([
      { at: 1_200, ids: ['horse-7'] },
      { at: 11_200, ids: [] },
    ]);
  });

  it('NEVER leaves a horse disconnected when a new hand is dealt in', () => {
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => 0.0,
    });

    presence.onHandStarted(10);
    presence.onHorseFolded('horse-1', 10, () => true);
    vi.advanceTimersByTime(1_200);
    expect(presence.isDisconnected('horse-1')).toBe(true);

    // Next hand starts 2 seconds later while horse-1 was still in its 10–15s window.
    vi.advanceTimersByTime(2_000);
    presence.onHandStarted(11);
    expect(presence.isDisconnected('horse-1')).toBe(false);

    // And a pending pre-disconnect timer from hand 10 cannot fire in hand 11.
    presence.onHorseFolded('horse-2', 11, () => true);
    presence.onHandStarted(12);
    vi.advanceTimersByTime(5_000);
    expect(presence.isDisconnected('horse-2')).toBe(false);
  });

  it('aborts mid-hand disconnect if the horse is no longer folded when the delay fires', () => {
    const presence = new HorseSimulatedPresence({
      onPresenceChanged: () => {},
      random: () => 0.0,
    });

    let stillFolded = true;
    presence.onHandStarted(5);
    presence.onHorseFolded('horse-3', 5, () => stillFolded);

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
    presence.onHorseFolded('horse-1', 1, () => true);
    presence.onHorseFolded('horse-2', 1, () => true);
    // Third horse in the same hand is blocked by midHandMaxConcurrent = 2.
    presence.onHorseFolded('horse-3', 1, () => true);

    clock += 1_200;
    vi.advanceTimersByTime(1_200);
    expect(presence.getDisconnectedUserIds().sort()).toEqual(['horse-1', 'horse-2']);
    expect(presence.isDisconnected('horse-3')).toBe(false);

    // Next hand starts 30s later: horse-1 is still within 180s cooldown.
    clock += 30_000;
    presence.onHandStarted(2);
    presence.onHorseFolded('horse-1', 2, () => true);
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
    vi.advanceTimersByTime(3_000);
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
});
