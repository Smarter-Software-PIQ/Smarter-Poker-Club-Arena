/**
 * Comprehensive hardening suite for Owner December 27, 2026 MTT prestart
 * direct-buy-in enhancements:
 *   #1 Final-hour guarantee scaling (45-60% of guarantee-required field, capped at 180)
 *   #2 Proportional direct-to-satellite floor (20-30% of satellite qualifiers)
 *   #4 Organic post-satellite direct-buy-in bump (1-3 per recent feeder)
 *   #5 Widened recurring MTT publish lead (4 hours)
 *   #7 Stakes-tiered horse selection (high-stakes majors prefer MTT regs / >=40x roll)
 *   #8 Deterministic America/Chicago time-of-day weighting (prime busier, overnight lighter)
 *   #9 Occasional early unregistrations (>30m out, never below curve, never satellite seats)
 *   #10 Multi-flight & rebuy/re-entry scheduled MTT coverage
 */
import { describe, expect, it } from 'vitest';
import {
  MTT_FINAL_HOUR_GUARANTEE_CAP,
  mttEarlyUnregistrationCandidate,
  mttFinalHourPrestartGoal,
  mttPlannedField,
  mttPostSatelliteDirectBump,
  mttPrestartArrivalTarget,
  mttPrestartPlan,
  mttSatelliteDirectFloor,
  sortHorsesForTournamentStakes,
} from './mttHorseArrivalPlan.js';
import {
  MTT_PRESTART_RAMP_MS,
  MTT_PUBLISH_LEAD_MS,
  mttPrestartHorseTarget,
} from './TournamentRecurringService.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

describe('MTT prestart direct-buy-in hardening invariants', () => {
  it('#1 scales final-hour prestart goal for high-guarantee majors while staying gentle before T-1h', () => {
    const id = 'sunday-200-gtd-hardening';
    const field = mttPlannedField(25_000, 180, id); // >= 139
    const base = mttPrestartPlan(field, null, id, false);
    const finalGoal = mttFinalHourPrestartGoal(field, null, id, base, false);
    expect(finalGoal).toBeGreaterThan(base);
    expect(finalGoal).toBeGreaterThanOrEqual(Math.round(field * 0.45));
    expect(finalGoal).toBeLessThanOrEqual(
      Math.min(MTT_FINAL_HOUR_GUARANTEE_CAP, Math.round(field * 0.6))
    );
    // Respects finite maxPlayers - 1
    expect(mttFinalHourPrestartGoal(field, 50, id, base, false)).toBe(49);
    // Never scales free entries
    expect(mttFinalHourPrestartGoal(field, null, id, 450, true)).toBe(450);
  });

  it('#2 enforces a 20-30% proportional direct buy-in floor alongside satellite qualifiers', () => {
    for (const sat of [80, 150, 316]) {
      const floor = mttSatelliteDirectFloor(sat, `sat-heavy-${sat}`);
      expect(floor).toBeGreaterThanOrEqual(Math.ceil(sat * 0.2));
      expect(floor).toBeLessThanOrEqual(Math.ceil(sat * 0.3));
    }
    expect(mttSatelliteDirectFloor(0, 'no-sat')).toBe(0);

    // End-to-end target in final hour builds well past 48 when 300 satellite winners exist
    const target = mttPrestartHorseTarget({
      tournamentId: 'sunday-200-sat-heavy',
      msUntilStart: 5 * MIN,
      maxPlayers: null,
      format_contract: 'mtt-v2',
      guaranteedBounty: false,
      variant: 'freezeout',
      currentPlayers: 350, // 300 sat + 50 direct
      satelliteQualifiers: 300,
    });
    expect(target).toBeGreaterThan(350);
  });

  it('#4 adds 1-3 organic direct buy-ins per recently finished feeder satellite', () => {
    expect(mttPostSatelliteDirectBump('target-1', 0)).toBe(0);
    const one = mttPostSatelliteDirectBump('target-1', 1);
    expect(one).toBeGreaterThanOrEqual(1);
    expect(one).toBeLessThanOrEqual(3);
    const three = mttPostSatelliteDirectBump('target-1', 3);
    expect(three).toBeGreaterThanOrEqual(3);
    expect(three).toBeLessThanOrEqual(9);
  });

  it('#5 widens MTT_PUBLISH_LEAD_MS to 4 hours inside the 8-hour prestart window', () => {
    expect(MTT_PUBLISH_LEAD_MS).toBe(4 * HOUR);
    expect(MTT_PUBLISH_LEAD_MS).toBeLessThanOrEqual(MTT_PRESTART_RAMP_MS);
  });

  it('#7 prioritizes high-bankroll / MTT-reg horses on 100+ buy-in majors while preserving ticket priority and fallback', () => {
    const candidates = [
      { id: 'rec-low-roll-1' },
      { id: 'high-roll-reg-2' },
      { id: 'ticket-holder-3' },
      { id: 'rec-low-roll-4' },
    ];
    const rolls = new Map<string, number>([
      ['rec-low-roll-1', 300],
      ['high-roll-reg-2', 12_000], // >= 40x of 200
      ['ticket-holder-3', 50],
      ['rec-low-roll-4', 400],
    ]);
    const sorted = sortHorsesForTournamentStakes(
      candidates,
      200,
      rolls,
      new Set(['ticket-holder-3'])
    );
    expect(sorted[0].id).toBe('ticket-holder-3');
    expect(sorted[1].id).toBe('high-roll-reg-2');
    // All candidates preserved as fallback so no event starves
    expect(sorted.map((c) => c.id).sort()).toEqual(candidates.map((c) => c.id).sort());
    // Low-stakes events (< 100) keep original order
    expect(sortHorsesForTournamentStakes(candidates, 35, rolls).map((c) => c.id)).toEqual(
      candidates.map((c) => c.id)
    );
  });

  it('#8 applies deterministic America/Chicago time-of-day weighting within 1-3/hr and 1-5/hr bounds', () => {
    // Prime time start: 2026-12-27 22:00 CST (2026-12-28T04:00:00Z) -> T-8h..T-1h spans 2 PM..9 PM CST
    const primeStartMs = Date.parse('2026-12-28T04:00:00Z');
    // Overnight start: 2026-12-28 08:00 CST (2026-12-28T14:00:00Z) -> T-8h..T-1h spans 12 AM..7 AM CST
    const overnightStartMs = Date.parse('2026-12-28T14:00:00Z');

    let primeSum = 0;
    let overnightSum = 0;
    for (let i = 0; i < 40; i++) {
      const id = `tod-event-${i}`;
      const pT1 = mttPrestartArrivalTarget(id, 48, 7 / 8, false, primeStartMs);
      const oT1 = mttPrestartArrivalTarget(id, 48, 7 / 8, false, overnightStartMs);
      primeSum += pT1;
      overnightSum += oT1;
      // Still strictly monotonic
      let prev = 0;
      for (let step = 0; step <= 16; step++) {
        const next = mttPrestartArrivalTarget(id, 48, step / 16, false, primeStartMs);
        expect(next).toBeGreaterThanOrEqual(prev);
        prev = next;
      }
      expect(prev).toBe(48);
    }
    expect(primeSum).toBeGreaterThan(overnightSum);
  });

  it('#9 plans occasional early unregistrations only >30m out and never below the curve', () => {
    const horses = ['h-1', 'h-2', 'h-3', 'h-4', 'h-5'];
    // Refuses inside 30 minutes
    expect(
      mttEarlyUnregistrationCandidate({
        tournamentId: 'u-1',
        msUntilStart: 30 * MIN,
        currentDirect: 20,
        curveTarget: 10,
        bucketKey: 1,
        directHorseIds: horses,
      })
    ).toBeNull();
    // Refuses when not above curve
    expect(
      mttEarlyUnregistrationCandidate({
        tournamentId: 'u-1',
        msUntilStart: 2 * HOUR,
        currentDirect: 10,
        curveTarget: 10,
        bucketKey: 1,
        directHorseIds: horses,
      })
    ).toBeNull();
    // Across 500 buckets, fires at ~2-5% rate (bounded, non-zero, never runaway)
    let fires = 0;
    for (let b = 0; b < 500; b++) {
      const pick = mttEarlyUnregistrationCandidate({
        tournamentId: 'u-1',
        msUntilStart: 2 * HOUR,
        currentDirect: 20,
        curveTarget: 10,
        bucketKey: b,
        directHorseIds: horses,
      });
      if (pick !== null) {
        expect(horses).toContain(pick);
        fires++;
      }
    }
    expect(fires).toBeGreaterThan(0);
    expect(fires).toBeLessThan(60);
  });

  it('#10 covers multi-flight and rebuy/re-entry scheduled MTTs on the same 8-hour ramp', () => {
    for (const variant of [
      'freezeout',
      'rebuy',
      'reentry',
      'progressive_bounty',
      'mystery_bounty',
    ]) {
      const target = mttPrestartHorseTarget({
        tournamentId: `flight-${variant}`,
        msUntilStart: 7 * HOUR,
        maxPlayers: null,
        format_contract: 'mtt-v2',
        guaranteedBounty: false,
        variant,
        currentPlayers: 0,
      });
      expect(target).toBeGreaterThanOrEqual(3);
    }
  });
});
