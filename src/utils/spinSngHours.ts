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
import {
  DAILY_WINDOW,
  chicagoClock,
  spinSngBoardsOpen,
} from '../../server/src/maintenance/dailyWindow';
import { serverNow } from './serverClock';

const minutesOf = (clock: string) => {
  const [hour, minute] = clock.split(':').map(Number);
  return hour * 60 + minute;
};

/** The opening as the player's own clock reads it, like every start time on the lobby. */
function opensAt(at: number, timeZone?: string): string {
  // The clocks change at 2:00 AM, so the minutes left before 6:00 are never off by an hour.
  const left = minutesOf(DAILY_WINDOW.windowEnd) - minutesOf(chicagoClock(new Date(at)));
  return new Date(at + left * 60_000).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  });
}

/** "Opens At 7:00 AM" for a player in New York. */
export const spinSngOpensLabel = (at: number = serverNow(), timeZone?: string): string =>
  `Opens At ${opensAt(at, timeZone)}`;

/** The same, when a seat was asked for anyway. */
export const spinSngClosedMessage = (at: number = serverNow(), timeZone?: string): string =>
  `Spins And Sit & Gos Are Closed For The Night. They Open Again At ${opensAt(at, timeZone)}.`;

export function spinSngClosed(at: number = serverNow()): boolean {
  return !spinSngBoardsOpen(new Date(at));
}
