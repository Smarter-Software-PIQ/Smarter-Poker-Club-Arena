/**
 * AN EVENT THAT WAITED FOR ITS FIELD STARTS WHEN IT STARTS (2026-12-30).
 *
 * A scheduled event short of its minimum waits past its advertised start and
 * launches when the last player it needs arrives. Its launch still booked the
 * advertised start as started_at, and the entry clock runs from started_at:
 * fn_tournament_late_registration_open and fn_ca_tournament_rebuy_window close
 * at started_at + late_reg_mins. So an event with 18 minutes of late
 * registration that began 20 minutes late dealt its first hand with late
 * registration and rebuys already shut. A club with no horses, whose events
 * wait for people, meets this most.
 *
 * Past this grace the launch asks the database to stamp its own instant, as it
 * already does for a seat-first game whose window has closed and for an event
 * released from a demand hold. Inside it the advertised start stands, so an
 * ordinary launch a few seconds or a couple of minutes behind changes nothing.
 * Lateness is measured from start_time and the first hand, never started_at.
 */
export const LATE_LAUNCH_STARTS_FRESH_AFTER_MS = 5 * 60_000;

export function launchesPastItsAdvertisedClock(scheduledStartMs: number, nowMs: number): boolean {
  return (
    Number.isFinite(scheduledStartMs) &&
    nowMs - scheduledStartMs > LATE_LAUNCH_STARTS_FRESH_AFTER_MS
  );
}
