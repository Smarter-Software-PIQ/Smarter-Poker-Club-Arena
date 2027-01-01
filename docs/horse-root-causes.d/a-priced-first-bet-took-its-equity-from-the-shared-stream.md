---
group: Process Defects
options: [holdemTournamentFirstBetIsPricedOnPeople]
guards:
  [
    HorseHoldemTournamentFirstBetIsPricedOnPeople.law.test.ts,
    aHoldemTournamentFirstBetIsPricedOnPeopleIsFast.law.test.ts,
  ]
---

### holdemTournamentFirstBetIsPricedOnPeople (lane sweep41 worker sweepE, 2026-12-25): a price with no draw read a drawn input

- Symptom: bar T11 (one action and one size on every seed) failed: the size changed with the seed on 2 of 6 real bet nodes. The option waited from 2026-12-04 for `horseEstimatesAreSeededPerNode`, which failed its own grade.
- Why and how: the price itself draws nothing, but its equity was the decision's Monte Carlo estimate, taken from the process's shared random stream with an adaptive, load-governed sample. Near the point where two sizes score alike, another sample gave another size. Waiting for a brain-wide seeding option tied one small input to a change of every postflop estimate.
- Fix: the option takes its own estimate, a fixed 1,200 samples from the node's own stream (the token-call node key: cards, board, pot, seats, public actions), and puts the shared stream back. It is taken only when a check is really priced. No other decision changes.
- Not the fix: the live draw seed on the decision record (`rs`) lets a replay repeat the live draw. It does not make two runs of the same spot agree, so it never could have met T11.
- Guard: `HorseHoldemTournamentFirstBetIsPricedOnPeople.law.test.ts` now asserts the size as well as the action on five seeds, fast and second look; it fails on the old code. Cost law: 1.16 to 1.21 times off (limit 3).
