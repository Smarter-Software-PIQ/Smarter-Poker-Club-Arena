---
group: Hold'em
options: [holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool]
guards: [aHoldemTournamentBountyHeadIsPricedOnTheDueAddOnPool.law.test.ts]
---

### holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool (lane lead-20 bounty3, 2026-12-13): the committed pool misses the add-ons the seated field is due

- Symptom: the committed-pool head (#13367) still priced a knockout a median 1.203 times too high (1.226 in a free-buy PKO while entry is open, n 1,122) and 21 of 117 changed lone-jam calls sat below the measured price, mostly calls of re-jams.
- Why and how: a free-buy PKO's prize pool is funded only by add-ons, taken when entry ends, so the purchases already taken owe it nothing while entry is open. The context's rebuy quote also took a 10% fee on a free-buy rebuy the database charges no fee on. And a re-jam was read from generic widths, not from what re-jammers show.
- Fix: `HorseTournamentDueAddOns.ts`: the add-ons the seated entries are due at the measured rate of the event class (each player once, no person/Horse label) join the pricing pool through the committed-pool rule, their chips join the chips in play; the pricing quote takes no fee where the database takes none; where a head is priced, a re-jam is read from the measured re-jam range. A derived pricing figure only; no payout reads it.
- Guard: `aHoldemTournamentBountyHeadIsPricedOnTheDueAddOnPool.law.test.ts`.
- Result: graded once on 2026-12-18 (hands dealt 2026-12-14 to 2026-12-17 Chicago, 23 bounty events, graded tree 94aee5bf82f1): Evidence NOT MET on B4 (14 of 144 added lone-jam calls below the price by more than 2 standard errors) and B7b (decision-time ratio median 1.875 against 1.5). The head itself now reads right (B8: engine / true head median 1.089, 90th percentile 1.132, n 2,198) and the changed decisions gain chips (B3a +1.746 +/- 0.281 bb, n 239; B3b +0.719 +/- 0.028, n 647). The option stays OFF; the verdict is in its authority file.
- Gap (open): entries and rebuys not yet taken are still not forecast; the shared context rebuy quote keeps its fee (it feeds live decisions).
- Gap (open): 14 of 144 added calls of a lone all in sat below the bounty-adjusted price by more than 2 standard errors (9 the Horse's own open facing a re-jam, 5 the big blind facing a first-in jam; jams of 10.8 to 22.4 big blinds; shortfalls of 0.55 to 4.05 points of equity). A successor must show 0 on hands its grade does not use.
- Gap (open): where the option-off answer is a chart fold, pricing the call takes a median 8.75 times the option-off decision time (0.11 to 1.02 ms; 1,318 nodes), which puts the median over all head-priced nodes at 1.875 against the bar's 1.5.
