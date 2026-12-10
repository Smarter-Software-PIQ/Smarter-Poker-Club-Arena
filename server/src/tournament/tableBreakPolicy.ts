import type { TableBreakPolicy } from '../engine/TableBalancer.js';

/**
 * Which table break rule a tournament plays under (see TableBreakPolicy).
 *
 * Every multi-table tournament fills its tables the way a tournament room
 * does ('fill'), whoever is seated, humans or horses alike. The owner has
 * ruled that four kinds of event are not to change, so they keep the rule
 * they ran under before 2026-12-10 ('reserve_spare_seat'):
 *
 *  - every Free Buy (free roll);
 *  - the Nightly 20K schedule;
 *  - the Sunday 200 Deep Stack schedule;
 *  - every satellite into the Sunday 200 Deep Stack.
 *
 * A satellite's target is read from the database by the caller. When the
 * event has a satellite target whose schedule is not known yet, the answer is
 * null (unknown), never 'fill': an unread target could be the Sunday 200.
 */
export const NIGHTLY_20K_SCHEDULE_ID = '099ac5a4-c866-4acb-917c-31337bf468b1';
export const SUNDAY_200_DEEP_STACK_SCHEDULE_ID = '4a367d72-c992-44d1-a258-f093646e2c6f';

export interface TableBreakPolicyRow {
  free_buy?: unknown;
  schedule_id?: unknown;
  satellite_target_id?: unknown;
  satellite_target?: unknown;
}

export function satelliteTargetIdOf(row: TableBreakPolicyRow): string | null {
  const id = row.satellite_target_id || row.satellite_target;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/**
 * @param targetScheduleId the satellite target's schedule_id: a string, null
 *   when the target has no schedule, or undefined when it has not been read.
 */
export function tableBreakPolicyFor(
  row: TableBreakPolicyRow | null | undefined,
  targetScheduleId?: string | null
): TableBreakPolicy | null {
  if (!row) return null;
  if (row.free_buy === true) return 'reserve_spare_seat';
  if (
    row.schedule_id === NIGHTLY_20K_SCHEDULE_ID ||
    row.schedule_id === SUNDAY_200_DEEP_STACK_SCHEDULE_ID
  )
    return 'reserve_spare_seat';
  if (satelliteTargetIdOf(row) !== null) {
    if (targetScheduleId === undefined) return null;
    if (targetScheduleId === SUNDAY_200_DEEP_STACK_SCHEDULE_ID) return 'reserve_spare_seat';
  }
  return 'fill';
}
