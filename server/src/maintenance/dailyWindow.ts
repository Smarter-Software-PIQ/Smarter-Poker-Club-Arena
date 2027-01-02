/**
 * THE DAILY WINDOW, ENGINE SIDE (owner, 2026-11-03).
 *
 * Every game closes 4:00 to 6:00 AM Chicago every day; tournaments start only
 * 6:00 AM to 11:00 PM; Spins and Sit & Gos stop at 3:00 AM so none is running
 * when the games close. The database row smarter_private.daily_window_policy
 * (migration *_daily_window_policy_and_tournament_hours) is the source of
 * truth and refuses every new entry itself; these constants let the engine
 * stop OPENING new Spin and Sit & Go boards in the same hours.
 * dailyWindow.test.ts proves they equal the migration's values.
 */

export const DAILY_WINDOW = {
  timeZone: 'America/Chicago',
  spinSngStop: '03:00',
  windowStart: '04:00',
  windowEnd: '06:00',
  firstTournamentStart: '06:00',
  lastTournamentStart: '23:00',
} as const;

/** HH:MM of `at` on the Chicago wall clock (DST-safe). */
export function chicagoClock(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: DAILY_WINDOW.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${hh}:${mm}`;
}

/**
 * True when a timed tournament may START at `at`: 6:00 AM to 11:00 PM Chicago,
 * both ends included, the same bounds the database's schedule writer and
 * one-off creator enforce. Every engine spawner asks before it creates.
 */
export function tournamentStartAllowed(at: Date): boolean {
  const t = chicagoClock(at);
  return t >= DAILY_WINDOW.firstTournamentStart && t <= DAILY_WINDOW.lastTournamentStart;
}

/**
 * THE MIDNIGHT FREE BUY CARVE-OUT (owner 2026-11-04): the Midway Union's 12:30
 * AM Chicago Midnight Free Buy starts after 11:00 PM, every day. No other
 * room's event of the same name does: the Diamond Arena keeps the close. The
 * database carve-out (smarter_private.daily_window_start_carveout) holds the
 * same exception. The Nightly 35K satellites and the 11:30 PM PLO5 rebuy below
 * are the only others.
 */
export const DAILY_WINDOW_CARVE_OUT = {
  unionId: 'fade0000-0000-0000-0000-000000000001',
  name: 'Midnight Free Buy (NLH)',
  start: '00:30',
} as const;

/**
 * THE NIGHTLY 35K SATELLITES RUN INTO THE NIGHT (owner 2026-12-17 17:12 Chicago:
 * "satellites to this running throughout the night and day"). The Midway
 * Union's Nightly 35K Satellite 5 may start after 11:00 PM up to 1:30 AM
 * Chicago. Nothing later: the games close at 4:00 AM with the last hand at
 * 3:58, and these run 75 to 93 minutes (measured 2026-12-03..10), so a 1:30
 * start ends by about 3:03 with nearly an hour to spare. 3:45 and 5:45 AM
 * starts would sit inside the close, which no order reopens. The database
 * carve-out holds the same bounds.
 */
export const NIGHTLY_35K_SATELLITE_CARVE_OUT = {
  unionId: 'fade0000-0000-0000-0000-000000000001',
  name: 'Nightly 35K Satellite 5',
  after: '23:00',
  lastStart: '01:30',
} as const;

/**
 * THE 11:30 PM PLO5 REBUY (owner 2027-01-02: "11:30pm should have a 10 chip PLO5
 * rebuy add on tournament"). The Midway Union's event of this name starts at
 * exactly 11:30 PM Chicago. Its predecessor ran 200 minutes at most, so it ends
 * by about 2:50 AM, before the 3:58 last hand. The database carve-out holds the
 * same start.
 */
export const LATE_PLO5_CARVE_OUT = {
  unionId: 'fade0000-0000-0000-0000-000000000001',
  name: '10 Chip Rebuy + Add-On (PLO5)',
  start: '23:30',
} as const;

function nightly35kSatelliteCarveOut(
  event: { clubId?: string | null; unionId?: string | null; name?: unknown },
  at: Date
): boolean {
  const c = NIGHTLY_35K_SATELLITE_CARVE_OUT;
  if (!(event.unionId === c.unionId || event.clubId === c.unionId)) return false;
  if (String(event.name ?? '').trim() !== c.name) return false;
  const t = chicagoClock(at);
  return t > c.after || t <= c.lastStart;
}

/**
 * True for the Midway Union's Midnight Free Buy starting at 00:30 Chicago, its
 * 10 chip PLO5 rebuy starting at 23:30 and its Nightly 35K Satellite 5 starting
 * after 11:00 PM up to 1:30 AM. Never
 * inside the 4:00 to 6:00 AM close.
 */
export function dailyWindowCarveOut(
  event: { clubId?: string | null; unionId?: string | null; name?: unknown },
  at: Date
): boolean {
  return (
    [DAILY_WINDOW_CARVE_OUT, LATE_PLO5_CARVE_OUT].some(
      (c) =>
        (event.unionId === c.unionId || event.clubId === c.unionId) &&
        String(event.name ?? '').trim() === c.name &&
        chicagoClock(at) === c.start
    ) || nightly35kSatelliteCarveOut(event, at)
  );
}

/** False from 3:00 AM until 6:00 AM Chicago: no new Spin or Sit & Go board opens. */
export function spinSngBoardsOpen(at: Date): boolean {
  const t = chicagoClock(at);
  return !(t >= DAILY_WINDOW.spinSngStop && t < DAILY_WINDOW.windowEnd);
}
