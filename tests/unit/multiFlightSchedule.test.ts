import { describe, expect, it } from 'vitest';
import {
  buildFlightPlan,
  defaultFlightPlanDraft,
  flightLabel,
  flightRefusalMessage,
  isFlightPlanBody,
  type FlightPlanDraft,
} from '../../src/utils/multiFlightSchedule';

const NOW = Date.parse('2026-12-17T18:00:00Z');
const DAY1 = '2026-12-18T00:00:00Z';
const draft = (patch: Partial<FlightPlanDraft> = {}): FlightPlanDraft => ({
  timeZone: 'America/Chicago',
  flightEndAfterLevel: 12,
  flightStartsLocal: ['', '2026-12-18T18:00'],
  days: [{ endAfterLevel: 0, startsAtLocal: '2026-12-19T12:00' }],
  ...patch,
});
const context = { entryLevels: 6, day1StartUtc: DAY1, addOnOffered: false, nowMs: NOW };

describe('the flight plan an operator submits', () => {
  it('builds the body the flight seal takes, in its exact shape', () => {
    const built = buildFlightPlan(draft(), context);
    expect(built).toEqual({
      ok: true,
      plan: {
        time_zone: 'America/Chicago',
        stages: [
          { stage_no: 1, kind: 'flight', flight_label: '1A', end_after_level: 12 },
          { stage_no: 2, kind: 'flight', flight_label: '1B', end_after_level: 12, scheduled_start_utc: '2026-12-19T00:00:00Z' },
          { stage_no: 3, kind: 'day', day_no: 2, scheduled_start_utc: '2026-12-19T18:00:00Z' },
        ],
      },
    });
    expect(built.ok && isFlightPlanBody(built.plan)).toBe(true);
    expect(isFlightPlanBody({ stages: [{ stage_no: 1, end_after_level: 12 }] })).toBe(false);
  });

  it('refuses what the seal would refuse, naming the row', () => {
    expect(buildFlightPlan(draft({ flightStartsLocal: [''] }), context)).toMatchObject({ ok: false });
    expect(buildFlightPlan(draft(), { ...context, addOnOffered: true })).toMatchObject({
      ok: false,
      message: 'Flights Cannot Offer An Add-On. Turn The Add-On Off To Continue.',
    });
    expect(buildFlightPlan(draft({ flightEndAfterLevel: 6 }), context)).toMatchObject({
      ok: false,
      message: 'Flights Must End After Level 6, When Entries Close',
    });
    expect(buildFlightPlan(draft({ flightStartsLocal: ['', '2026-12-17T17:00'] }), context)).toMatchObject({
      ok: false,
      message: 'Flight 1B Must Start After Flight 1A',
    });
    expect(
      buildFlightPlan(draft({ days: [{ endAfterLevel: 0, startsAtLocal: '2026-12-18T12:00' }] }), context)
    ).toMatchObject({ ok: false, message: 'Day 2 Must Start After Flight 1B' });
    expect(
      buildFlightPlan(
        draft({
          days: [
            { endAfterLevel: 12, startsAtLocal: '2026-12-19T12:00' },
            { endAfterLevel: 0, startsAtLocal: '2026-12-20T12:00' },
          ],
        }),
        context
      )
    ).toMatchObject({ ok: false, message: 'Day 2 Must End After A Later Level Than The Day Before' });
    expect(buildFlightPlan(draft({ days: [] }), context)).toMatchObject({ ok: false });
  });

  it('labels flights 1A, 1B, ... and starts with two flights and one day', () => {
    expect([0, 1, 2].map(flightLabel)).toEqual(['1A', '1B', '1C']);
    const fresh = defaultFlightPlanDraft();
    expect(fresh.flightStartsLocal).toHaveLength(2);
    expect(fresh.days).toHaveLength(1);
  });

  it('turns every flight refusal into Title Case words', () => {
    expect(flightRefusalMessage('tickets_not_offered_for_flights')).toBe('Tickets Cannot Enter A Flight Event. Register With Chips.');
    expect(flightRefusalMessage('ERROR: MULTI_FLIGHT_ONE_LIVE_ENTRY: player x')).toMatch(/^You Already Hold An Entry/);
    expect(flightRefusalMessage('registration_closed')).toBeNull();
  });
});
