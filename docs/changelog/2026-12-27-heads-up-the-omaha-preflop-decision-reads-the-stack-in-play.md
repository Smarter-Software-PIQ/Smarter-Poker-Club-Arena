# Heads-up, the Omaha preflop decision reads the stack in play (default OFF, not graded) (2026-12-27)

PLO lead-28 worker huopen2, on the lane lead's ruling of Dec 27 after the owner's order of the same day that the heads-up corrections apply to every game. The option ships dark: no Horse decision changes until the lane lead switches it.

## What was found

Heads-up the chips at stake are the smaller stack. In Omaha tournaments the Horse asked its OWN stack four times before the flop: whether a call is big enough to be priced (40% of its stack), and the commitment zone's three shares. So a Horse with the big stack that opened and was re-raised by a short opponent treated the call as a small one and folded on a fixed bar, where the same Horse with the short stack priced the call and made it. In heads-up Omaha tournament hands of Nov 14 to Dec 13 a covering Horse folded 47 of 59 re-raised opens at 8 to 14 big blinds in play; a Horse that was the short or level stack folded 20 of 76.

## What changed

- New option `omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay`, default OFF: in an Omaha tournament hand with two players dealt in (never a satellite, never All-In-Or-Fold) and the Horse covering, those four shares are taken on the stack in play. The price and the bar themselves do not change.
- Where the commitment-zone price (`omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced`) is on, it answers its own node exactly as it does alone.

## What is next

It has its own test on fresh hands, with bars written before them. It is not proven on results.
