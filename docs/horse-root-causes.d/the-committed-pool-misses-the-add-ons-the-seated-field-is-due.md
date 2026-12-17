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
- Result: not graded yet (bars hashed 2026-12-13, grade window from 2026-12-14).
- Gap (open): entries and rebuys not yet taken are still not forecast; the shared context rebuy quote keeps its fee (it feeds live decisions).
