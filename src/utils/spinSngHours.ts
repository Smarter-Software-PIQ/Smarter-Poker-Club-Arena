/**
 * WHEN A SPIN OR SIT & GO SEAT CAN BE BOUGHT (2027-01-02).
 *
 * The database refuses every new Spin and Sit & Go entry from 3:00 to 6:00 AM
 * Chicago, in every club, private games included
 * (`fn_daily_window_entry_refusal`); a player already in the game is never
 * refused. The lobby said "Seats Available" through those hours and the refusal
 * came after the tap: 39 refused tries from 8 players in two weeks.
 *
 * The hours are the engine's own module, which `dailyWindow.test.ts` holds equal
 * to the database policy. The clock is the server's, never the phone's. This
 * only decides what is shown: the database still admits or refuses each seat.
 */
import { DAILY_WINDOW, spinSngBoardsOpen } from '../../server/src/maintenance/dailyWindow';
import { serverNow } from './serverClock';

const [hour, minute] = DAILY_WINDOW.windowEnd.split(':').map(Number);

/** "Opens At 6:00 AM" */
export const SPIN_SNG_OPENS_LABEL = `Opens At ${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;

export function spinSngClosed(at: number = serverNow()): boolean {
  return !spinSngBoardsOpen(new Date(at));
}
