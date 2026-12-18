---
group: Hold'em
options:
  [
    holdemTournamentShortStackReshoveIsPricedOnEveryAnswer,
    holdemTournamentShortStackReshoveIsPriced,
  ]
guards:
  [
    aHoldemTournamentShortStackReshoveIsPricedOnEveryAnswer.law.test.ts,
    aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts,
  ]
---

### holdemTournamentShortStackReshoveIsPricedOnEveryAnswer (lead-21 reshove21, 2026-12-17): the short-stack re-shove price kept some handed answers

- Symptom: the generic final-step law gave `holdemTournamentShortStackReshoveIsPriced` a mixed answer on 116 of 116 probe nodes: handed a fold or a call it priced the node, handed a non-all-in re-raise it kept it, so the answer depended on which answer the option-off engine drew (seed-dependent in production).
- Why and how: three kept paths in the predecessor, each written as a scope protection rather than examined as a determinism hazard: (1) `kept_raise`, a handed non-all-in re-raise; (2) `kept_bounty`, a handed all in covering a live player in a bounty event, while a handed fold or call at the same node was priced on chips; (3) `reshoveChoice` kept a handed answer whose own price was not offered (an all in where no all in is priced, a call where the call is not legal). Keeping the input is only deterministic if the input is.
- Why the build's tests and bars missed it: the predecessor's determinism law re-ran seeds only where the option had produced a verdict and compared the verdict's shape, on fixtures whose option-off answer did not vary; no test handed one node two different answers.
- Fix: a new default-OFF option answers every priced node with the best priced action whatever it is handed, in one canonical form (`HorseHoldemTournamentShortStackReshove.ts`, `reshoveBest`); in a bounty event it stands down (every answer passes through) where the Horse covers a live player or a bounty price option is on, a state-only test made before the handed answer is read. The predecessor is unchanged (its grade is separate).
- Guard: the successor's law hands every own node every answer (also at bounty events and with a bounty option on) and checks action and amount through `HorseLogic.decide` on three seeds and with Math.random replaced; the generic final-step law lists the successor in its passing set (two host states) and keeps the predecessor as a known finding it asserts still fails.
