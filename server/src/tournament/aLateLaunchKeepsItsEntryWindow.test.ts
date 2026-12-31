import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  LATE_LAUNCH_STARTS_FRESH_AFTER_MS,
  launchesPastItsAdvertisedClock,
} from './lateLaunchStart.js';

/**
 * AN EVENT THAT WAITED FOR ITS FIELD STARTS WHEN IT STARTS (2026-12-30). See
 * lateLaunchStart.ts for the rule and the database functions it protects.
 */
const START = Date.parse('2026-12-30T21:15:00Z');
const minutes = (n: number) => n * 60_000;

/** The clock half of fn_tournament_late_registration_open. */
const entryOpen = (startedAtMs: number, lateRegMins: number, nowMs: number) =>
  nowMs < startedAtMs + minutes(lateRegMins);

/** What the launch books, as the manager decides it for an advertised event. */
const booked = (claimMs: number) =>
  launchesPastItsAdvertisedClock(START, claimMs) ? claimMs : START;

describe('the start a late launch books', () => {
  it('is the advertised start for an ordinary launch, early or a little behind', () => {
    for (const lateBy of [-minutes(1), 0, 8_000, minutes(2), LATE_LAUNCH_STARTS_FRESH_AFTER_MS])
      expect(booked(START + lateBy)).toBe(START);
  });

  it('is the launch itself once the event has waited for its field', () => {
    const claim = START + minutes(20);
    expect(entryOpen(START, 18, claim), 'the defect: closed before the first hand').toBe(false);
    expect(entryOpen(booked(claim), 18, claim)).toBe(true);
    expect(entryOpen(booked(claim), 18, claim + minutes(17))).toBe(true);
    expect(entryOpen(booked(claim), 18, claim + minutes(18))).toBe(false);
  });

  it('leaves an event with no readable start to the existing null path', () => {
    expect(launchesPastItsAdvertisedClock(Number.NaN, START)).toBe(false);
  });

  it('is read by the launch where the advertised start is chosen', () => {
    const manager = readFileSync(new URL('./TournamentManagerBase.ts', import.meta.url), 'utf8');
    expect(manager).toMatch(
      /const scheduledStartIsAdvertised =[\s\S]{0,260}!launchesPastItsAdvertisedClock\(scheduledStartMs, Date\.now\(\)\) &&[\s\S]{0,120};\s*const requestedStartedAtIso = Number\.isFinite\(existingStartMs\)/
    );
  });
});
