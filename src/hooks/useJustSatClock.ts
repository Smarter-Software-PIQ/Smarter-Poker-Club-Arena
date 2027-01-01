import { useEffect, useState } from 'react';
import type { LiveSeat } from '../lib/clubLiveSeats';
import { JUST_SAT_MS } from '../lib/rosterAttention';

/**
 * The time the Just Sat tag is judged against (src/lib/rosterAttention.ts).
 * It is re-read when the live seats change and at the moment the earliest
 * fresh seat stops being fresh, so a tag ends on time even when nothing else
 * about the seat changes. One timer for the page, and none while no seat is
 * inside its first two minutes.
 */
export function useJustSatClock(seats: readonly LiveSeat[]): number {
  const [clock, setClock] = useState(() => ({ seats, now: Date.now() }));
  // A new seat answer is judged against the time it arrived (React's
  // "adjust state when a prop changes" pattern: no effect, no extra commit).
  if (clock.seats !== seats) setClock({ seats, now: Date.now() });
  const { now } = clock;
  useEffect(() => {
    let next = Number.POSITIVE_INFINITY;
    for (const seat of seats) {
      if (seat.seatedAt === undefined) continue;
      const ends = seat.seatedAt + JUST_SAT_MS;
      if (ends > now) next = Math.min(next, ends);
    }
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(
      () => setClock((current) => ({ ...current, now: Date.now() })),
      Math.max(0, next - Date.now()) + 50
    );
    return () => clearTimeout(timer);
  }, [seats, now]);
  return now;
}
