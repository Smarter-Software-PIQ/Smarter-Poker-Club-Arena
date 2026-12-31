/**
 * THE LIVE COLUMNS OF A ROSTER EXPORT (2026-12-31)
 *
 * The roster CSV gains what Player Management shows on a card at the moment
 * of export: a seated cash member's Stack, In For and Session Result, and
 * where the member is. The values come from the one live answer
 * (`ca_club_roster_live`), which lists a viewer only the members they may see,
 * so an export can never carry a figure its viewer could not read on screen.
 * A value that is not known is blank, never zero.
 */
import type { LiveSeat } from './clubLiveSeats';
import type { MemberLocation } from './memberLocation';
import { withStakes } from '../utils/tableEyebrow';
import { titleCase } from '../utils/titleCase';

export interface RosterLiveColumns {
  stack: number | '';
  in_for: number | '';
  session_result: number | '';
  location: string;
}

const BLANK: RosterLiveColumns = { stack: '', in_for: '', session_result: '', location: '' };

const cents = (value: number): number => Math.round(value * 100) / 100;
const isCash = (seat: LiveSeat): boolean => !seat.tournament_id && !seat.is_tournament;

/**
 * One member's live columns. Stack and In For are summed over the member's
 * cash seats and are blank unless every cash seat carries the figure; a
 * tournament stack is tournament chips and is never added to club chips.
 */
export function rosterLiveColumns(
  seats: readonly LiveSeat[] | undefined,
  location: MemberLocation | undefined
): RosterLiveColumns {
  const all = seats ?? [];
  const cash = all.filter(isCash);
  const known = (pick: (seat: LiveSeat) => number | undefined): number | '' =>
    cash.length > 0 && cash.every((seat) => pick(seat) !== undefined)
      ? cents(cash.reduce((sum, seat) => sum + (pick(seat) as number), 0))
      : '';
  const stack = known((seat) => seat.stack);
  const inFor = known((seat) => seat.buyIn);
  const where = all.length
    ? [
        ...new Set(all.map((seat) => withStakes(titleCase(seat.name), titleCase(seat.stakes)))),
      ].join(' | ')
    : location?.online
      ? location.label
      : '';
  if (!all.length && !where) return BLANK;
  return {
    stack,
    in_for: inFor,
    session_result: stack !== '' && inFor !== '' ? cents(stack - inFor) : '',
    location: where,
  };
}
