# An all-in player is never folded for a missed discard

Lifted out of #4514 (September 9, 2026), where it was one item of a 43-file change that never merged.

## What happened

Crazy Pineapple: one player is all in and two others still hold chips. The flop is dealt and the discard round opens for all three. If the all-in player let the discard clock run out, the engine folded them. `calculatePots` pays a folded player nothing, so they lost a pot they had already put their whole stack into. Proved on December 31's main: with stacks of 20, 200 and 200 all in for 20 each, the all-in player who missed the clock ended with 0 and was missing from the showdown for a pot of 60.

## Why it broke

`foldForMissedDiscard` (August 21) is the one timeout that folds a seat without going through `performAction`. `performAction` refuses a folded, all-in or sitting-out seat; this door checked only for folded. The comment beside it said the discard round never opens for an all-in seat. That is true only on a runout, when fewer than two players can still bet.

## The fix

- An all-in player still gets the same round and the same clock, and their own choice still counts.
- When their clock runs out, the live worker chooses the card, as it already does for every seat on an all-in runout. The wait is at most 2 seconds; without an answer the last card goes. The hand stays live either way, holding two cards.
- A player with chips behind is still folded for the same miss (Dan, August 21).
- The discard panel no longer tells an all-in player that their hand will be folded.

## Other clocks

Every other timeout that ends a turn (turn clock, time bank, disconnect, leaving, pre-action) goes through `performAction`, which refuses an all-in seat on every variant. Run It Twice and insurance timeouts decline an offer and never fold. Crazy Pineapple is the only variant with a discard.

## What stops it returning

`AnAllInSeatIsNeverFoldedByAClock.law.test.ts` plays the hand to the pot and to showdown, runs the real clock with a worker that answers and one that never does, tries the fold door on an all-in seat for six variants, and fails if any live hand file gains another place that sets `is_folded`.
