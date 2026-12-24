/**
 * SIGNUP CHIPS A BREAK REFUSED ARE FINISHED BY THE BREAK'S OWN RELEASE (2026-12-24).
 *
 * The signup chip doors refuse while the platform is frozen, and write the
 * player on smarter_private.signup_chips_held_by_break in that same refusal.
 * Before this nothing finished those payments: a player who verified a phone
 * inside the 04:00 break on Dec 24 was never paid. The release of the break is
 * the event that ends the wait, so onReleased asks for them once. The database
 * door decides and pays each player once under a fixed key; anything it cannot
 * settle stays on the record for the next release.
 *
 * It never throws and never delays the release: tables resume whatever happens.
 */
export interface FinishBreakHeldSignupChipsResult {
  ok?: boolean;
  settled?: number;
  left?: number;
  more?: boolean;
  status?: string;
}

/** Ten players a call; this many calls covers any real break and still ends. */
const MAX_CALLS = 20;

export async function finishBreakHeldSignupChips(
  call: () => Promise<FinishBreakHeldSignupChipsResult | null>,
  report: (error: unknown) => void
): Promise<number> {
  let settled = 0;
  try {
    for (let i = 0; i < MAX_CALLS; i += 1) {
      const result = await call();
      settled += Number(result?.settled ?? 0);
      if (result?.more !== true) break;
    }
  } catch (error) {
    report(error);
  }
  return settled;
}
