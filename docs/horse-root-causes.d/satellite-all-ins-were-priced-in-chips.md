---
group: Hold'em
options: [satelliteAllInIsPricedOnSeatEquity, satelliteSeatHolderAllInIsPricedOnSeatEquity]
guards: [aSatelliteAllInIsPricedOnSeatEquity.law.test.ts]
---

### satelliteAllInIsPricedOnSeatEquity and its successor (PLO lead-17 worker nlh-phase2, 2026-12-10): satellite all-ins were priced in chips

Owner order 2026-12-09 11:12 PM Chicago: full audit of No Limit Hold'em tournaments.

- Symptom: on the 15 Horse-only satellites after the seat-line change (#13005; 5,581 hands, Dec 8 10 PM to Dec 9 10 PM Chicago) seats locked by `satelliteRead`'s own definition called 27.7% of the 253 all-ins they faced; 31 calls put the seat at risk in 13 of the 15 events; 6 locked seats busted and 7 lost half their stack.
- Why and how: `payJumpBubbleFactor` returns null for a satellite ("its own seat-equity handling, V37, stands"), and its three hold'em readers then use 1. (a) The Nash call against a lone jam (HorseLogic NASH CALL VS JAM) returns its chip-EV answer before `HorsePreflop`'s V37 locked-seat rule is reached. (b) `holdemTournamentAllInCallIsPriced` prices the call in chips and replaces the V37 fold with its call. (c) The ante-aware open jam reads the chip table. The V37 rule is dated 2026-09-02 in the source; the ante-aware open jam (2026-10-31) and the Nash call (2026-11-07) are dated after it in their own comments, and the all-in call price came later still. None of the three has a satellite branch.
- Fix, first build: `satelliteAllInIsPricedOnSeatEquity` prices every stack's all-in at its bubble factor in the event's award ladder (`satelliteSeatBubbleFactor`). Graded once: Evidence NOT MET. It fixed the locked seats (changed calls +0.081 +/- 0.016 seats each, n 51) but the Malmuth-Harville factor is above 1 under the seat line and the model has no blinds: 16 of 28 calls and 50 first-in jams of stacks under the line became folds.
- Fix, successor: `satelliteSeatHolderAllInIsPricedOnSeatEquity` reads the same price only for a stack that holds a seat now. Graded once: 0 changes under the line, changed calls +0.075 +/- 0.015 seats each (n 47), and Evidence NOT MET on one bar: 24 of 34 seat-at-risk calls of locked seats folded (70.6%, bar 80%).
- Guard: `aSatelliteAllInIsPricedOnSeatEquity.law.test.ts` (the defect with the options off; a seat holder folds the covering jam and does not open-jam into a covering stack; under the line the successor equals off; out of scope undefined, unpriceable declines; outside a satellite nothing changes). Removing the seat price from the Nash call fails it (proven).
- Gap (open): a locked seat still calls at the factor's cap of 5 with a premium hand; the recorded stage is `context_incomplete` on 4,763 of 5,581 satellite hands, so no satellite read runs before the end game; no person-hand evidence exists.
