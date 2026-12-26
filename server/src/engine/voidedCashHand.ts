/**
 * A HAND THAT CAN NEVER BE COMMITTED (2026-12-25).
 *
 * The database refuses a hand whole when a dealt chair no longer holds the
 * stay it was dealt to. An occupancy that has ended never comes back, so for a
 * cash table no later engine can commit that hand: the resume door disposes it
 * and every player keeps the stack they started it with.
 *
 * Every other refusal stays unproven here. A lapsed lease and a deadlock carry
 * the same "atomic hand commit refused" prefix, and those hands are usually
 * committed by the next engine (63287724 and 63287727 on 2026-12-24 were), so
 * calling them void would be a false statement about somebody's pot. So would
 * a tournament hand, whose dead hands belong to the F06 abort doors.
 */
const SEAT_GENERATION_GONE =
  /atomic hand commit refused \(rolled_back\): exact seat generation missing or replaced\b/;

export function isVoidedCashHand(refusal: string, isTournament: boolean): boolean {
  return !isTournament && SEAT_GENERATION_GONE.test(refusal);
}
