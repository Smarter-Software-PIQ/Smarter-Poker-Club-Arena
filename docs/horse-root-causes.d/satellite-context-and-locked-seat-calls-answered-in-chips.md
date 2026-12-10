---
group: Hold'em
options: [satelliteSeatEquityDecidesBeforeChips]
guards: [aSatelliteSeatEquityDecidesBeforeChips.law.test.ts]
---

### satelliteSeatEquityDecidesBeforeChips (PLO lead-17 worker nlh-sat, 2026-12-10): the satellite context was incomplete until entry closed, and chip-priced paths answered a locked seat's call first

- Symptom: on the 15 Horse-only satellites after the seat-line change (5,581 hands) the recorded stage was `context_incomplete` on 4,763 hands; locked seats called 27.7% of 253 all-ins and 31 calls put the seat at risk. The successor option `satelliteSeatHolderAllInIsPricedOnSeatEquity` still kept 10 of 34 seat-at-risk calls.
- Why and how (context): `TournamentBrainContext.deriveContext` makes a satellite context complete only from the frozen award plan (`tournament_satellite_entitlements`), which the materializer writes when entry closes: 60 to 80 minutes into a rebuy satellite. Before it the context carries `satellite_award_depth_unavailable`, `trustedTournamentContext` hides the whole context, and `satelliteRead` and every pay-jump read return nothing. Measured: 4,713 of the 4,763 incomplete hands were dealt before their event's plan existed; the other 50 within seconds after (cache refresh). The seat count the plan will award is already determined by the pool so far and the ticket value frozen at the start (`tournament_satellite_economic_snapshots`).
- Why and how (calls): of the successor's 10 kept seat-at-risk calls, 5 were answered by the Nash call against a lone jam (the factor was read, the chart still called), 4 by the tournament all-in call price, 1 by a later path over the price's fold; 9 of the 10 were multiway; most were at risk through the blind runway, which Malmuth-Harville does not model.
- Fix: the context carries the plan the pool funds now (`satelliteProvisional`, data only) and, with the option on, a context whose only gap is the plan is completed from it. A seat holder near the seats with entry closed, facing a preflop all-in, is decided in the outermost frame of `HorseLogic.decide` on seat equity (`HorseSatelliteSeatEquity`: Plackett-Luce on stacks above the blind runway) before any other path runs; its first-in jam is kept only where the seat is safe or seat equity beats the fold. Stacks under the line keep every path.
- Guard: `aSatelliteSeatEquityDecidesBeforeChips.law.test.ts` (folds with the Nash ICM table, the all-in call price, the short-stack price and the blind-defence price all on; under the line identical; context complete from the provisional plan only when it is the only gap).
- Gap (open): graded once, Evidence NOT MET on speed (decide-time median 1.63, p99 10.8 on seat holders' decisions); no person has played a satellite since the seat-line change.
