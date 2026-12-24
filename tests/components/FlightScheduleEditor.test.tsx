import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import FlightScheduleEditor from '../../src/components/tournament/FlightScheduleEditor';
import { buildFlightPlan, type FlightPlanDraft } from '../../src/utils/multiFlightSchedule';

afterEach(cleanup);

let latest: FlightPlanDraft | null = null;
function Harness() {
  const [value, setValue] = useState<FlightPlanDraft>({
    timeZone: 'America/Chicago',
    flightEndAfterLevel: 12,
    flightStartsLocal: ['', ''],
    days: [{ endAfterLevel: 0, startsAtLocal: '' }],
  });
  latest = value;
  return <FlightScheduleEditor value={value} onChange={setValue} day1StartLocal="2026-12-18T00:00:00Z" />;
}

describe('the flight schedule on the create form', () => {
  it('lists flights 1A and 1B then Day 2, with 1A at the form start and Day 2 to a winner', () => {
    render(<Harness />);
    expect(screen.getByText('Flight 1A')).toBeTruthy();
    expect(screen.getByText('Flight 1B')).toBeTruthy();
    expect(screen.getByText('Day 2')).toBeTruthy();
    expect(screen.getByText('Plays To A Winner')).toBeTruthy();
    expect(screen.getByText('2026-12-17 18:00')).toBeTruthy();
  });

  it('adds and removes flights within the plan limits, and edits become a sealable plan', () => {
    render(<Harness />);
    const remove = screen.getByRole('button', { name: 'Remove Last Flight' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add Flight' }));
    expect(screen.getByText('Flight 1C')).toBeTruthy();
    expect(remove.disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Flight 1B Starts At'), { target: { value: '2026-12-18T18:00' } });
    fireEvent.change(screen.getByLabelText('Flight 1C Starts At'), { target: { value: '2026-12-19T12:00' } });
    fireEvent.change(screen.getByLabelText('Day 2 Starts At'), { target: { value: '2026-12-20T12:00' } });
    fireEvent.change(screen.getByLabelText('Every Flight Ends After Level'), { target: { value: '14' } });
    const built = buildFlightPlan(latest as FlightPlanDraft, {
      entryLevels: 6,
      day1StartUtc: '2026-12-18T00:00:00Z',
      addOnOffered: false,
      nowMs: Date.parse('2026-12-17T18:00:00Z'),
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.plan.stages.map((s) => s.flight_label ?? `Day ${s.day_no}`)).toEqual(['1A', '1B', '1C', 'Day 2']);
      expect(built.plan.stages.every((s) => s.kind === 'day' || s.end_after_level === 14)).toBe(true);
    }
  });

  it('never prints an em dash or a lower-case label', () => {
    const { container } = render(<Harness />);
    expect(container.textContent).not.toMatch(/\u2014/);
    for (const label of container.querySelectorAll('.day-schedule__label, .day-schedule__day, button')) {
      for (const word of (label.textContent ?? '').split(/\s+/).filter((w) => /^[a-z]/i.test(w))) {
        expect(word[0]).toBe(word[0].toUpperCase());
      }
    }
  });
});
