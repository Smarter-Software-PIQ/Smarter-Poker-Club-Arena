# Heads-up, the short big blind calls a small open where the call pays (default OFF, not graded) (2026-12-28)

PLO lead-28 worker huopen3. The option ships dark: no Horse decision changes until the lane lead switches it.

## What was found

Heads-up with 15 big blinds or less in play, a Horse in the big blind facing a raise to about 2.1 big blinds folded 502 of 615 times, moved all in 112 times and called once (Nov 14 to Dec 13). The call costs 1.1 big blinds to win at least 3.1. The part of the engine that answers there knows only all-in or fold.

## What changed

- New option `holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice`, default OFF: between the last two players, under 20 big blinds in play, a fold to a small raise becomes a call where the Horse's own two cards win enough of the pot to pay for it. It never adds an all-in and never changes a hand the engine already plays.

## What is next

It has its own test on fresh hands (from Dec 29), with bars written and countersigned before the code. Four earlier options at this spot failed their tests; all four also added all-ins, and this one does not.
