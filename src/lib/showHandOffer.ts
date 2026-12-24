/**
 * When the Show Hand button may be offered (2026-12-24).
 *
 * The engine takes a whole-hand show only while the hand is still held at
 * showdown; once it is complete the request is refused as "No active hand".
 * The button used to stay up until the next deal, so for about five seconds a
 * hand every tap failed with "Your Hand Could Not Be Shown". It was also
 * offered to players whose cards were already face up.
 */
export function showHandIsOffered(input: {
  /** The engine ruled the hero's hand muckable: it is private until shown. */
  heroMucked: boolean;
  handNumber: number | null | undefined;
  /** The hand the engine has declared complete; null while one is played. */
  settlingHandNumber: number | null;
}): boolean {
  if (!input.heroMucked) return false;
  return input.settlingHandNumber === null || input.settlingHandNumber !== input.handNumber;
}
