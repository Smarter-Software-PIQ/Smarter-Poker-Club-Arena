/**
 * Compute when the post-hand reset may fire after `potAwardAnimEndAtRef`.
 *
 * Exact timing math (post Dan's 2026-11-06 law, "the next deal follows the pushed pot"):
 *   - `TablePage.tsx` POT_WIN computes `shipDelayMs = (betsStillOnFelt ? BETS_SWEEP_MS : 0) * speed
 *     + showdownDisplayBeatMs({ wentToShowdown, allInShowdown }) * speed` BEFORE starting pot-ship
 *     animations. `showdownDisplayBeatMs` ALREADY includes `WINNING_CARDS_EXTRA_MS` (1500 ms) on
 *     ordinary showdowns and `max(ALL_IN_SHOWDOWN_EXTRA_MS (2000 ms), WINNING_CARDS_EXTRA_MS)` on
 *     all-in showdowns.
 *   - `awardEndAt` (`potAwardAnimEndAtRef.current`) = `now + lastGroupDelay + 700 * speed`, so it
 *     ALREADY includes the full winning-card display beat (or the RIT reveal timeline on multi-run
 *     hands) plus the 700 ms chip-fan flight.
 *   - The riding `+N` float (`.pot-win-float`) runs `POT_PUSH_MS` (1100 ms) from `lastGroupDelay`,
 *     landing 400 ms (`POT_PUSH_MS - 700`) after `awardEndAt`.
 *   - Adding `WINNING_CARDS_EXTRA_MS` again here double-counted +1500 ms * speed AFTER the pot
 *     landed, pushing `handCompleteTimerRef` past the engine's `handCompletionHoldMs`.
 *   - Returning `awardEndAt + POT_FLOAT_TAIL_MS` keeps the full pre-ship winning-card display beat
 *     intact even across long multi-pot award animations (`max((baseHold + beat) * speed,
 *     (preBeatAwardEndAt + beat * speed) + 400) === max(baseHold * speed, preBeatAwardEndAt + 400)
 *     + beat * speed`) with zero post-ship double-count.
 */
export const POT_FLOAT_TAIL_MS = 400;

export function winningCardAwardResetAt(
  awardEndAt: number,
  _opts: { wentToShowdown: boolean; ritRuns: number; speed: number }
): number {
  void _opts;
  return awardEndAt + POT_FLOAT_TAIL_MS;
}
