/**
 * THE FLIGHT SCHEDULE of a multi-flight MTT, on the create form.
 *
 * Several Day 1 flights (1A, 1B, ...) that all end after the same level, run one
 * after another, then the merge day and any later days. Flight 1A starts at the
 * form's own Start Time; every later flight and day has its own start in the
 * plan's one time zone. The rows become the plan fn_operator_seal_flight_plan
 * seals in the same request that creates the tournament
 * (src/utils/multiFlightSchedule.ts buildFlightPlan); the database checks every
 * rule again. It wears the Day Schedule's own classes (DayScheduleEditor.css):
 * one schedule look on the form, no second design.
 *
 * Rendered only when the multi-flight capability is available and the operator
 * has switched Day 1 Flights on (CreateTournamentModal).
 */
import { timeZoneOptions, utcIsoToZonedWallTime } from '../../utils/multiDaySchedule';
import {
  MAX_FLIGHTS,
  MAX_STAGES,
  MIN_FLIGHTS,
  flightLabel,
  type FlightPlanDraft,
} from '../../utils/multiFlightSchedule';
import './DayScheduleEditor.css';

export default function FlightScheduleEditor({
  value,
  onChange,
  day1StartLocal,
}: {
  value: FlightPlanDraft;
  onChange: (next: FlightPlanDraft) => void;
  /** The form's Start Time (datetime-local), shown on the Flight 1A row. */
  day1StartLocal: string;
}) {
  const start = Date.parse(day1StartLocal);
  const firstStart = Number.isFinite(start)
    ? utcIsoToZonedWallTime(new Date(start).toISOString(), value.timeZone)
    : null;
  const zones = timeZoneOptions();
  if (!zones.includes(value.timeZone)) zones.unshift(value.timeZone);
  const flights = value.flightStartsLocal.length;
  const lastDay = value.days.length - 1;
  const stages = flights + value.days.length;
  const setFlightStart = (index: number, local: string) =>
    onChange({
      ...value,
      flightStartsLocal: value.flightStartsLocal.map((s, i) => (i === index ? local : s)),
    });
  const setDay = (index: number, patch: Partial<FlightPlanDraft['days'][number]>) =>
    onChange({ ...value, days: value.days.map((d, i) => (i === index ? { ...d, ...patch } : d)) });

  return (
    <div className="day-schedule" aria-label="Flight Schedule">
      <div className="day-schedule__head">
        <span className="day-schedule__title">Flight Schedule</span>
        <label className="day-schedule__zone">
          <span className="day-schedule__label">Time Zone</span>
          <select
            className="config-select"
            value={value.timeZone}
            aria-label="Time Zone"
            onChange={(e) => onChange({ ...value, timeZone: e.target.value })}
          >
            {zones.map((z) => (
              <option key={z} value={z}>
                {z.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </label>
        <label className="day-schedule__zone">
          <span className="day-schedule__label">Every Flight Ends After Level</span>
          <input
            className="config-datetime"
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={value.flightEndAfterLevel || ''}
            aria-label="Every Flight Ends After Level"
            onChange={(e) =>
              onChange({
                ...value,
                flightEndAfterLevel: Math.max(0, Math.round(Number(e.target.value) || 0)),
              })
            }
          />
        </label>
      </div>

      <ol className="day-schedule__rows">
        {value.flightStartsLocal.map((local, i) => (
          <li key={`flight-${i}`} className="day-schedule__row">
            <span className="day-schedule__day">Flight {flightLabel(i)}</span>
            <label className="day-schedule__cell">
              <span className="day-schedule__label">Starts At</span>
              {i === 0 ? (
                <span className="day-schedule__fixed">
                  {firstStart ? firstStart.replace('T', ' ') : 'The Start Time Above'}
                </span>
              ) : (
                <input
                  className="config-datetime"
                  type="datetime-local"
                  value={local}
                  aria-label={`Flight ${flightLabel(i)} Starts At`}
                  onChange={(e) => setFlightStart(i, e.target.value)}
                />
              )}
            </label>
          </li>
        ))}
        {value.days.map((day, i) => (
          <li key={`day-${i}`} className="day-schedule__row">
            <span className="day-schedule__day">Day {(i + 2).toLocaleString()}</span>
            <label className="day-schedule__cell">
              <span className="day-schedule__label">Ends After Level</span>
              {i === lastDay ? (
                <span className="day-schedule__fixed">Plays To A Winner</span>
              ) : (
                <input
                  className="config-datetime"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  value={day.endAfterLevel || ''}
                  aria-label={`Day ${i + 2} Ends After Level`}
                  onChange={(e) =>
                    setDay(i, { endAfterLevel: Math.max(0, Math.round(Number(e.target.value) || 0)) })
                  }
                />
              )}
            </label>
            <label className="day-schedule__cell">
              <span className="day-schedule__label">Starts At</span>
              <input
                className="config-datetime"
                type="datetime-local"
                value={day.startsAtLocal}
                aria-label={`Day ${i + 2} Starts At`}
                onChange={(e) => setDay(i, { startsAtLocal: e.target.value })}
              />
            </label>
          </li>
        ))}
      </ol>

      <div className="day-schedule__actions">
        <button
          type="button"
          disabled={flights >= MAX_FLIGHTS || stages >= MAX_STAGES}
          onClick={() => onChange({ ...value, flightStartsLocal: [...value.flightStartsLocal, ''] })}
        >
          Add Flight
        </button>
        <button
          type="button"
          disabled={flights <= MIN_FLIGHTS}
          onClick={() => onChange({ ...value, flightStartsLocal: value.flightStartsLocal.slice(0, -1) })}
        >
          Remove Last Flight
        </button>
        <button
          type="button"
          disabled={stages >= MAX_STAGES}
          onClick={() =>
            onChange({ ...value, days: [...value.days, { endAfterLevel: 0, startsAtLocal: '' }] })
          }
        >
          Add Day
        </button>
        <button
          type="button"
          disabled={value.days.length <= 1}
          onClick={() => onChange({ ...value, days: value.days.slice(0, -1) })}
        >
          Remove Last Day
        </button>
      </div>
    </div>
  );
}
