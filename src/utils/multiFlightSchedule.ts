/**
 * MULTI-FLIGHT TOURNAMENTS ON THE CLIENT: THE PLAN AN OPERATOR SUBMITS.
 *
 * Several Day 1 flights (1A, 1B, ...) feed one merge day (design:
 * docs/handoffs/club-arena-product-completion/MULTI-DAY-DESIGN.md section 12).
 * Every flight ends after the SAME level, flights run one after another, and
 * the days that follow are numbered 2, 3, .... The body built here is what
 * fn_operator_seal_flight_plan seals (through fn_create_staged_tournament_request,
 * which routes a plan whose first stage is a flight to it). The database checks
 * every rule again; this only saves the operator a round trip and names the row
 * that is wrong.
 */
import type { PlatformCapabilityId } from '../config/platformCapabilities';
import {
  isValidTimeZone,
  localStartProblem,
  viewerTimeZone,
  zonedWallTimeToUtcIso,
} from './multiDaySchedule';

/** The creation capability for flights (it requires single-flight multi-day). */
export const MULTI_FLIGHT_CAPABILITY: PlatformCapabilityId = 'tournament.multi_day.multi_flight';

export const MIN_FLIGHTS = 2;
export const MAX_FLIGHTS = 8;
export const MAX_STAGES = 14;

export interface FlightPlanDraft {
  timeZone: string;
  /** Every flight ends after this published level. */
  flightEndAfterLevel: number;
  /** Flight 1A starts at the form's Start Time; 1B onward have their own. */
  flightStartsLocal: string[];
  /** Day 2 onward. Every day but the last ends after a later level. */
  days: Array<{ endAfterLevel: number; startsAtLocal: string }>;
}

export interface SealedFlightPlanStage {
  stage_no: number;
  kind: 'flight' | 'day';
  flight_label?: string;
  day_no?: number;
  end_after_level?: number;
  scheduled_start_utc?: string;
}

export interface SealedFlightPlanBody {
  time_zone: string;
  stages: SealedFlightPlanStage[];
}

export function flightLabel(index: number): string {
  return '1' + String.fromCharCode(65 + index);
}

export function isFlightPlanBody(plan: unknown): plan is SealedFlightPlanBody {
  const stages = (plan as { stages?: unknown } | null)?.stages;
  return Array.isArray(stages) && (stages[0] as { kind?: unknown } | undefined)?.kind === 'flight';
}

export function defaultFlightPlanDraft(): FlightPlanDraft {
  return {
    timeZone: viewerTimeZone(),
    flightEndAfterLevel: 12,
    flightStartsLocal: ['', ''],
    days: [{ endAfterLevel: 0, startsAtLocal: '' }],
  };
}

/**
 * The body fn_operator_seal_flight_plan takes, or the first reason it would be
 * refused, in words.
 */
export function buildFlightPlan(
  draft: FlightPlanDraft,
  context: {
    entryLevels: number;
    day1StartUtc: string | null;
    addOnOffered: boolean;
    nowMs?: number;
  }
): { ok: true; plan: SealedFlightPlanBody } | { ok: false; message: string } {
  const nowMs = context.nowMs ?? Date.now();
  if (!isValidTimeZone(draft.timeZone)) return { ok: false, message: 'Pick A Time Zone' };
  if (context.addOnOffered) {
    return { ok: false, message: 'Flights Cannot Offer An Add-On. Turn The Add-On Off To Continue.' };
  }
  const flights = draft.flightStartsLocal.length;
  if (flights < MIN_FLIGHTS || flights > MAX_FLIGHTS) {
    return { ok: false, message: `A Flight Event Has ${MIN_FLIGHTS} To ${MAX_FLIGHTS} Day 1 Flights` };
  }
  if (draft.days.length < 1 || flights + draft.days.length > MAX_STAGES) {
    return { ok: false, message: `Plan At Least One Day After The Flights, ${MAX_STAGES} Stages At Most` };
  }
  const end = Math.round(Number(draft.flightEndAfterLevel));
  if (!Number.isInteger(end) || end < 1 || end > 1000) {
    return { ok: false, message: 'Set The Level Every Flight Ends After' };
  }
  if (end <= context.entryLevels) {
    return {
      ok: false,
      message: `Flights Must End After Level ${context.entryLevels.toLocaleString()}, When Entries Close`,
    };
  }
  const stages: SealedFlightPlanStage[] = [];
  let prevStart = Date.parse(String(context.day1StartUtc ?? ''));
  const startAt = (
    local: string,
    label: string,
    before: string
  ): { ok: true; iso: string } | { ok: false; message: string } => {
    const iso = zonedWallTimeToUtcIso(local, draft.timeZone);
    const ms = Date.parse(String(iso ?? ''));
    if (!iso || !Number.isFinite(ms)) return { ok: false, message: `Set When ${label} Starts` };
    const problem = localStartProblem(local, draft.timeZone);
    if (problem) return { ok: false, message: `${label}. ${problem}` };
    if (ms <= nowMs || (Number.isFinite(prevStart) && ms <= prevStart)) {
      return { ok: false, message: `${label} Must Start After ${before}` };
    }
    prevStart = ms;
    return { ok: true, iso };
  };
  for (let i = 0; i < flights; i += 1) {
    const stage: SealedFlightPlanStage = {
      stage_no: i + 1,
      kind: 'flight',
      flight_label: flightLabel(i),
      end_after_level: end,
    };
    if (i > 0) {
      const at = startAt(draft.flightStartsLocal[i], `Flight ${flightLabel(i)}`, `Flight ${flightLabel(i - 1)}`);
      if (!at.ok) return at;
      stage.scheduled_start_utc = at.iso;
    }
    stages.push(stage);
  }
  let prevEnd = end;
  for (let d = 0; d < draft.days.length; d += 1) {
    const dayNo = d + 2;
    const stage: SealedFlightPlanStage = { stage_no: flights + d + 1, kind: 'day', day_no: dayNo };
    if (d < draft.days.length - 1) {
      const dayEnd = Math.round(Number(draft.days[d].endAfterLevel));
      if (!Number.isInteger(dayEnd) || dayEnd <= prevEnd || dayEnd > 1000) {
        return { ok: false, message: `Day ${dayNo} Must End After A Later Level Than The Day Before` };
      }
      stage.end_after_level = dayEnd;
      prevEnd = dayEnd;
    }
    const before = d === 0 ? `Flight ${flightLabel(flights - 1)}` : `Day ${dayNo - 1}`;
    const at = startAt(draft.days[d].startsAtLocal, `Day ${dayNo}`, before);
    if (!at.ok) return at;
    stage.scheduled_start_utc = at.iso;
    stages.push(stage);
  }
  return { ok: true, plan: { time_zone: draft.timeZone, stages } };
}

/** A registration or purchase refusal that only a flight event can give, in words. */
export const FLIGHT_REFUSAL_MESSAGES: Readonly<Record<string, string>> = {
  tickets_not_offered_for_flights: 'Tickets Cannot Enter A Flight Event. Register With Chips.',
  addon_not_offered_for_flights: 'Flights Cannot Offer An Add-On.',
  MULTI_FLIGHT_ONE_LIVE_ENTRY: 'You Already Hold An Entry In This Event. Re-Enter Only After You Bust.',
  MULTI_FLIGHT_NO_FLIGHT_TAKES_ENTRIES: 'No Flight Is Taking Entries Right Now.',
};

/** The friendly message for a flight refusal reason or error text, if it is one. */
export function flightRefusalMessage(reasonOrError: unknown): string | null {
  const text = String(reasonOrError ?? '');
  for (const [code, message] of Object.entries(FLIGHT_REFUSAL_MESSAGES)) {
    if (text === code || text.includes(code)) return message;
  }
  return null;
}
