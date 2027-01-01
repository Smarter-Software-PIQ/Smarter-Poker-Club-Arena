/**
 * The browser-facing multi-day RPCs:
 *
 *   fn_tournament_stage_view      the day schedule, the caller's own bag and
 *                                 seat, and the post-bag chip leaders
 *   fn_tournament_stage_qualifiers names only, for participants and operators
 *   fn_operator_seal_stage_plan   seal an event's day plan (operators)
 *   fn_operator_reschedule_stage  move a scheduled day's start (operators)
 *
 * A read that fails or answers in a shape this build does not know is
 * `unknown`, never "no plan": the surfaces that depend on it show nothing
 * multi-day either way, but a caller that needs to tell the two apart can.
 */
import { supabase } from '../lib/supabase';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { MAX_DAYS, type SealedStagePlanBody } from '../utils/multiDaySchedule';

export type StageState =
  | 'planned'
  | 'running'
  | 'day_ending'
  | 'blocked'
  | 'bagged'
  | 'scheduled'
  | 'resuming'
  | 'closed';

const STAGE_STATES: readonly StageState[] = [
  'planned',
  'running',
  'day_ending',
  'blocked',
  'bagged',
  'scheduled',
  'resuming',
  'closed',
];

export interface StageRow {
  stageNo: number;
  dayNo: number;
  endAfterLevel: number | null;
  scheduledStartUtc: string | null;
  scheduleGeneration: number;
  state: StageState;
}

export interface NextStart {
  stageNo: number;
  dayNo: number;
  scheduledStartUtc: string;
  timeZone: string;
  scheduleGeneration: number;
  state: StageState;
}

export interface MyBag {
  stageNo: number;
  dayNo: number;
  stack: number;
  bountyHead: number;
}

export interface MySeat {
  stageNo: number;
  dayNo: number;
  tableId: string;
  tableName: string | null;
  seatNumber: number;
}

export interface ChipLeader {
  rank: number;
  displayName: string;
  stack: number;
}

export interface StagePlan {
  ruleVersion: string;
  timeZone: string;
  stageCount: number;
}

export interface TournamentStageView {
  tournamentId: string;
  status: string;
  /** Null when the event has no sealed plan: nothing multi-day is shown. */
  plan: StagePlan | null;
  stages: StageRow[];
  currentStage: { stageNo: number; dayNo: number; state: StageState } | null;
  nextStart: NextStart | null;
  bag: { stageNo: number; dayNo: number; players: number } | null;
  myBag: MyBag | null;
  mySeat: MySeat | null;
  chipLeaders: ChipLeader[];
}

export type StageViewRead =
  | { status: 'ok'; view: TournamentStageView }
  | { status: 'refused'; reason: string }
  | { status: 'unknown'; reason: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const int = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) ? v : null;
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const stageState = (v: unknown): StageState | null =>
  typeof v === 'string' && (STAGE_STATES as readonly string[]).includes(v)
    ? (v as StageState)
    : null;

class Malformed extends Error {}
const need = <T>(v: T | null, what: string): T => {
  if (v === null) throw new Malformed(what);
  return v;
};

function parseView(raw: Obj): TournamentStageView {
  const tournamentId = need(str(raw.tournament_id), 'tournament_id');
  const status = need(str(raw.status), 'status');
  if (raw.plan === null) {
    return {
      tournamentId,
      status,
      plan: null,
      stages: [],
      currentStage: null,
      nextStart: null,
      bag: null,
      myBag: null,
      mySeat: null,
      chipLeaders: [],
    };
  }
  if (!isObj(raw.plan)) throw new Malformed('plan');
  const plan: StagePlan = {
    ruleVersion: need(str(raw.plan.rule_version), 'plan.rule_version'),
    timeZone: need(str(raw.plan.time_zone), 'plan.time_zone'),
    stageCount: need(int(raw.plan.stage_count), 'plan.stage_count'),
  };
  if (!Array.isArray(raw.stages)) throw new Malformed('stages');
  const stages: StageRow[] = raw.stages.map((s) => {
    if (!isObj(s)) throw new Malformed('stage');
    return {
      stageNo: need(int(s.stage_no), 'stage_no'),
      dayNo: need(int(s.day_no), 'day_no'),
      endAfterLevel: int(s.end_after_level),
      scheduledStartUtc: str(s.scheduled_start_utc),
      scheduleGeneration: need(int(s.schedule_generation), 'schedule_generation'),
      state: need(stageState(s.state), 'stage.state'),
    };
  });
  const cur = isObj(raw.current_stage) ? raw.current_stage : null;
  const currentNo = need(int(cur?.stage_no), 'current.stage_no');
  if (!cur || currentNo < 1 || currentNo > plan.stageCount || cur.day_no !== currentNo)
    throw new Malformed('current_stage');
  const next = isObj(raw.next_start) ? raw.next_start : null;
  const bag = isObj(raw.bag) ? raw.bag : null;
  const myBag = isObj(raw.my_bag) ? raw.my_bag : null;
  const mySeat = isObj(raw.my_seat) ? raw.my_seat : null;
  const leaders = Array.isArray(raw.chip_leaders) ? raw.chip_leaders : [];
  return {
    tournamentId,
    status,
    plan,
    stages,
    currentStage: {
      stageNo: currentNo,
      dayNo: currentNo,
      state: need(stageState(cur.state), 'current.state'),
    },
    nextStart: next
      ? {
          stageNo: need(int(next.stage_no), 'next.stage_no'),
          dayNo: need(int(next.day_no), 'next.day_no'),
          scheduledStartUtc: need(str(next.scheduled_start_utc), 'next.start'),
          timeZone: need(str(next.time_zone), 'next.time_zone'),
          scheduleGeneration: need(int(next.schedule_generation), 'next.generation'),
          state: need(stageState(next.state), 'next.state'),
        }
      : null,
    bag: bag
      ? {
          stageNo: need(int(bag.stage_no), 'bag.stage_no'),
          dayNo: need(int(bag.day_no), 'bag.day_no'),
          players: need(int(bag.players), 'bag.players'),
        }
      : null,
    myBag: myBag
      ? {
          stageNo: need(int(myBag.stage_no), 'my_bag.stage_no'),
          dayNo: need(int(myBag.day_no), 'my_bag.day_no'),
          stack: need(num(myBag.stack), 'my_bag.stack'),
          bountyHead: need(num(myBag.bounty_head), 'my_bag.bounty_head'),
        }
      : null,
    mySeat: mySeat
      ? {
          stageNo: need(int(mySeat.stage_no), 'my_seat.stage_no'),
          dayNo: need(int(mySeat.day_no), 'my_seat.day_no'),
          tableId: need(str(mySeat.table_id), 'my_seat.table_id'),
          tableName: str(mySeat.table_name),
          seatNumber: need(int(mySeat.seat_number), 'my_seat.seat_number'),
        }
      : null,
    chipLeaders: leaders.map((l) => {
      if (!isObj(l)) throw new Malformed('leader');
      return {
        rank: need(int(l.rank), 'leader.rank'),
        displayName: need(str(l.display_name), 'leader.display_name'),
        stack: need(num(l.stack), 'leader.stack'),
      };
    }),
  };
}

export const QUALIFIERS_PER_PAGE = 50;
export type StageQualifiers =
  | { status: 'ok'; total: number; players: { name: string; self: boolean }[] }
  | { status: 'restricted' | 'unavailable' };

/** The public top-ten chip leaders are not a qualification list. Use the
 * caller-scoped entitlement projection, never an unfiltered player query. */
export async function readStageQualifiers(
  tournamentId: string,
  stageNo: number,
  offset: number,
  expectedTotal: number | undefined,
  signal: AbortSignal
): Promise<StageQualifiers> {
  const unavailable = { status: 'unavailable' } as const;
  if (
    !Number.isSafeInteger(stageNo) ||
    stageNo < 1 ||
    stageNo >= MAX_DAYS ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset % QUALIFIERS_PER_PAGE !== 0
  )
    return unavailable;
  try {
    const { data, error } = await runWithRequestDeadline(
      (s) =>
        supabase
          .rpc('fn_tournament_stage_qualifiers', {
            p_tournament_id: tournamentId,
            p_stage_no: stageNo,
            p_offset: offset,
          })
          .abortSignal(s),
      { signal }
    );
    if (error || !isObj(data)) return unavailable;
    if (
      data.ok === false &&
      (data.reason === 'not_authenticated' || data.reason === 'tournament_not_found')
    )
      return { status: 'restricted' };
    const total = int(data.total);
    if (
      data.ok !== true ||
      data.tournament_id !== tournamentId ||
      data.stage_no !== stageNo ||
      data.target_stage_no !== stageNo + 1 ||
      data.offset !== offset ||
      total === null ||
      !Number.isSafeInteger(total) ||
      total <= offset ||
      (expectedTotal !== undefined && total !== expectedTotal) ||
      !Array.isArray(data.qualifiers) ||
      data.qualifiers.length !== Math.min(QUALIFIERS_PER_PAGE, total - offset)
    )
      return unavailable;
    const players: { name: string; self: boolean }[] = [];
    for (const player of data.qualifiers) {
      if (
        !isObj(player) ||
        typeof player.display_name !== 'string' ||
        !player.display_name.trim() ||
        typeof player.is_self !== 'boolean' ||
        (player.is_self && players.some((p) => p.self))
      )
        return unavailable;
      players.push({ name: player.display_name, self: player.is_self });
    }
    return { status: 'ok', total, players };
  } catch {
    return unavailable;
  }
}

export async function readTournamentStageView(
  tournamentId: string,
  signal?: AbortSignal
): Promise<StageViewRead> {
  let response;
  try {
    response = await runWithRequestDeadline(
      (requestSignal) =>
        supabase
          .rpc('fn_tournament_stage_view', {
            p_tournament_id: tournamentId,
          })
          .abortSignal(requestSignal),
      { signal }
    );
  } catch (error) {
    return { status: 'unknown', reason: error instanceof Error ? error.message : 'read_failed' };
  }
  const { data, error } = response;
  if (error) return { status: 'unknown', reason: error.message || 'rpc_error' };
  if (!isObj(data)) return { status: 'unknown', reason: 'malformed_response' };
  if (data.ok !== true) {
    return { status: 'refused', reason: str(data.reason) ?? 'refused' };
  }
  if (data.tournament_id !== tournamentId)
    return { status: 'unknown', reason: 'tournament_mismatch' };
  try {
    return { status: 'ok', view: parseView(data) };
  } catch (e) {
    return {
      status: 'unknown',
      reason: e instanceof Malformed ? `malformed:${e.message}` : 'malformed',
    };
  }
}

export type StageDoorResult =
  | { ok: true; replay: boolean; raw: Obj }
  | { ok: false; reason: string };

async function door(fn: string, args: Record<string, unknown>): Promise<StageDoorResult> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return { ok: false, reason: error.message || 'rpc_error' };
  if (!isObj(data)) return { ok: false, reason: 'malformed_response' };
  if (data.ok === true) return { ok: true, replay: data.replay === true, raw: data };
  return { ok: false, reason: str(data.reason) ?? 'refused' };
}

/** Exact-plan replay is owned by the database's tournament lock and plan hash.
 * A timeout is unknown, never evidence that the event is a one-day tournament. */
export async function sealStagePlan(
  tournamentId: string,
  plan: SealedStagePlanBody
): Promise<StageDoorResult> {
  try {
    const { data, error } = await runWithRequestDeadline((signal) =>
      supabase
        .rpc('fn_operator_seal_stage_plan', { p_tournament_id: tournamentId, p_plan: plan })
        .abortSignal(signal)
    );
    if (error || !isObj(data)) return { ok: false, reason: 'seal_outcome_unknown' };
    if (
      data.ok === true &&
      data.tournament_id === tournamentId &&
      data.stage_count === plan.stages.length &&
      typeof data.plan_hash === 'string' &&
      /^[a-f0-9]{32}$/.test(data.plan_hash)
    ) {
      return { ok: true, replay: data.replay === true, raw: data };
    }
    return {
      ok: false,
      reason:
        data.ok === false ? (str(data.reason) ?? 'seal_outcome_unknown') : 'seal_outcome_unknown',
    };
  } catch {
    return { ok: false, reason: 'seal_outcome_unknown' };
  }
}

/** Read the persisted schedule, including after a lost seal acknowledgement.
 * An absent plan is only an observation: an earlier request may still commit. */
export async function verifySealedStagePlan(
  tournamentId: string,
  plan: SealedStagePlanBody
): Promise<boolean> {
  try {
    const { data, error } = await runWithRequestDeadline((signal) =>
      supabase
        .rpc('fn_tournament_stage_view', { p_tournament_id: tournamentId })
        .abortSignal(signal)
    );
    if (
      error ||
      !isObj(data) ||
      data.ok !== true ||
      data.tournament_id !== tournamentId ||
      !isObj(data.plan) ||
      data.plan.time_zone !== plan.time_zone ||
      data.plan.stage_count !== plan.stages.length ||
      !Array.isArray(data.stages) ||
      data.stages.length !== plan.stages.length
    )
      return false;
    return plan.stages.every((expected) => {
      const matches = (data.stages as unknown[]).filter(
        (row) => isObj(row) && row.stage_no === expected.stage_no
      );
      if (matches.length !== 1 || !isObj(matches[0])) return false;
      const actual = matches[0];
      const expectedStart = expected.scheduled_start_utc ?? null;
      const actualStart = actual.scheduled_start_utc ?? null;
      if (actual.end_after_level !== (expected.end_after_level ?? null)) return false;
      if (expectedStart === null) return actualStart === null && actual.original_start_utc == null;
      if (typeof actualStart !== 'string' || !Number.isFinite(Date.parse(actualStart)))
        return false;

      // Only the operator's immutable seal can explain a moved start. A later
      // generation with no proof must remain pending, even if the live start
      // now happens to match this request. Older views can prove generation 1
      // only by matching the requested time exactly.
      const generation =
        actual.schedule_generation === undefined ? 1 : int(actual.schedule_generation);
      if (generation === null || generation < 1) return false;
      const original = actual.original_start_utc;
      const expectedTime = Date.parse(expectedStart);
      if (generation > 1 || original !== undefined) {
        if (typeof original !== 'string' || Date.parse(original) !== expectedTime) return false;
      }
      return generation > 1 || Date.parse(actualStart) === expectedTime;
    });
  } catch {
    return false;
  }
}

export function rescheduleStage(args: {
  tournamentId: string;
  stageNo: number;
  newStartUtc: string;
  expectedGeneration: number;
  reason: string;
}) {
  return door('fn_operator_reschedule_stage', {
    p_tournament_id: args.tournamentId,
    p_stage_no: args.stageNo,
    p_new_start_utc: args.newStartUtc,
    p_expected_generation: args.expectedGeneration,
    p_reason: args.reason,
  });
}

/**
 * NEEDS ATTENTION (20261217215729). A day whose bag was refused by a proof
 * only a fix can clear is `blocked`; fn_operator_stage_attention tells the
 * event's operators which day and why. Players and railbirds are refused by
 * the database. A read that fails is `unknown`, never "all clear".
 */
export interface StageAttention {
  needsAttention: boolean;
  stageNo: number | null;
  dayNo: number | null;
  reason: string | null;
  blockedAt: string | null;
}

export type StageAttentionRead =
  | { status: 'ok'; attention: StageAttention }
  | { status: 'refused'; reason: string }
  | { status: 'unknown'; reason: string };

export async function readStageAttention(tournamentId: string): Promise<StageAttentionRead> {
  try {
    const { data, error } = await runWithRequestDeadline((signal) =>
      supabase
        .rpc('fn_operator_stage_attention', { p_tournament_id: tournamentId })
        .abortSignal(signal)
    );
    if (error) return { status: 'unknown', reason: error.message || 'read_failed' };
    if (!isObj(data)) return { status: 'unknown', reason: 'malformed' };
    if (data.ok === false) return { status: 'refused', reason: str(data.reason) ?? 'refused' };
    if (data.ok !== true || data.tournament_id !== tournamentId) {
      return { status: 'unknown', reason: 'malformed' };
    }
    if (data.needs_attention === false) {
      return {
        status: 'ok',
        attention: {
          needsAttention: false,
          stageNo: null,
          dayNo: null,
          reason: null,
          blockedAt: null,
        },
      };
    }
    const stageNo = int(data.stage_no);
    if (data.needs_attention !== true || stageNo === null || stageNo < 1) {
      return { status: 'unknown', reason: 'malformed' };
    }
    return {
      status: 'ok',
      attention: {
        needsAttention: true,
        stageNo,
        dayNo: int(data.day_no) ?? stageNo,
        reason: str(data.reason),
        blockedAt: str(data.blocked_at),
      },
    };
  } catch (error) {
    return { status: 'unknown', reason: error instanceof Error ? error.message : 'read_failed' };
  }
}

/** Why a day is held, in the words an operator reads. */
export function stageBlockMessage(reason: string | null): string {
  const known: Record<string, string> = {
    felt_differs_from_accepted_hand: 'A Stack On The Felt Does Not Match The Last Accepted Hand',
    stack_invalid: 'A Stack On The Felt Is Not A Valid Chip Count',
    roster_seat_mismatch: 'The Roster And The Seats Do Not Agree',
    unseated_registrant: 'A Registered Player Has No Seat',
    hand_in_flight: 'A Hand Is Still Being Recorded',
    watermark_mismatch: 'A Table Recorded A Hand After The Day Ended',
    watermark_tables_mismatch: 'The Open Tables Changed While The Day Ended',
    failed: 'The Day Could Not Be Bagged',
    blocked: 'The Day Could Not Be Bagged',
  };
  if (reason && known[reason]) return known[reason];
  return 'The Day Could Not Be Bagged';
}

/** A refusal reason from either door, in the words an operator reads. */
export function stageRefusalMessage(reason: string): string {
  const known: Record<string, string> = {
    capability_unavailable: 'Multi-Day Tournaments Are Not Available Yet',
    acceptance_version_missing: 'This Tournament Has No Accepted Multi-Day Rule Version',
    not_authorised: 'You Cannot Manage Games In This Club',
    tournament_not_found: 'Tournament Not Found',
    tournament_not_plannable: 'The Day Schedule Can Only Be Set Before The Event Starts',
    players_registered: 'The Day Schedule Can Only Be Set Before Anyone Registers',
    format_not_multi_day: 'Only A Multi-Table Tournament Can Run Over Several Days',
    plan_already_sealed: 'This Tournament Already Has A Different Day Schedule',
    time_zone_unknown: 'That Time Zone Is Not Recognised',
    stage_count_out_of_range: 'A Multi-Day Event Has 2 To 14 Days',
    stage_end_level_invalid: 'Each Day Must End After A Later Level Than The Day Before',
    stage_start_invalid: 'Each Day Must Start In The Future And After The Day Before',
    entry_window_crosses_day_end:
      'Day 1 Must End After Late Registration, Rebuys And Add-Ons Close',
    plan_shape_invalid: 'The Day Schedule Is Incomplete',
    tournament_not_bagged: 'The Next Day Can Only Be Moved While The Event Is Between Days',
    stage_not_scheduled: 'That Day Is Not Waiting To Start',
    resume_already_claimed: 'That Day Is Already Starting',
    schedule_generation_stale: 'The Schedule Changed. Refresh And Try Again',
    start_not_in_future: 'Pick A Start Time In The Future',
    start_not_before_next_stage: 'That Day Must Start Before The Day After It',
    invalid_request: 'The Request Was Incomplete',
  };
  if (known[reason]) return known[reason];
  if (/SESSION_REVOKED/.test(reason)) return 'Your Session Is Signed Out. Sign In Again.';
  if (/Authentication required/i.test(reason)) return 'Sign In To Continue';
  return 'The Day Schedule Could Not Be Saved';
}
