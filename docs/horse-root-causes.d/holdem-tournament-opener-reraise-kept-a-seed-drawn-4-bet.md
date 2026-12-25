---
group: Hold'em
options:
  [
    holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer,
    holdemTournamentOpenerFacingReraiseIsPriced,
    holdemTournamentShortStackReshoveIsPriced,
  ]
guards:
  [
    aHoldemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer.law.test.ts,
    aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts,
  ]
---

### holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer (lead-21 reraise21, 2026-12-17): a final-step price that kept some answers let the seed through

- Symptom: the predecessor's one grade (Dec 14 hands) failed determinism (B8) at hand 828881f8 seat 6: the option-on answer was a 4-bet on two seeds and a call on the third, while the option-off answer counted as one action (a raise) on all three.
- Why and how: a final-step option is handed the option-off engine's answer, which the engine draws (sizes, mixes) and can differ by seed. The predecessor priced fold, call and all in but kept a handed non-all-in 4-bet (and a handed all in deeper than 40bb). At this node the engine's answer was a 4-bet on two seeds and an all in on the third; the 4-bet was kept, the all in priced into a call. The price itself never drew a number; the seed entered through what was kept.
- Why the build's tests and bars missed it: B8 existed, but its law checked seeds only at nodes the option CHANGED, on fixtures whose option-off answer was the same on every seed; no test ever handed the option two different answers at one node. The development replay (2 hours of hands) happened to hold no seed-mixed 4-bet node.
- Fix: a new default-OFF option answers every priced node with the best priced action whatever it is handed, in one canonical form (`HorseHoldemTournamentOpenerReraise.ts`, `everyAnswer`); the predecessor is unchanged.
- Guard: `aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts` hands every final-step option (discovered from HorseLogic's source) every answer the engine could give at each probe node and requires pass-through or one answer. It found the same shape in `holdemTournamentShortStackReshoveIsPriced` (its `kept_raise` path; default OFF), recorded as a known finding the law asserts until it is fixed.
- Result: `holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer` was graded once on 2026-12-18 (hands dealt 2026-12-17 Chicago, graded tree 0ed5fbb857c0): Evidence NOT MET on B2 scope and B4 realisation. Determinism, the bar this section is about, passed (B8: 0 seed-dependent nodes), and so did B3 (+1.287 +/- 0.216 bb, n 3,074). The option stays OFF; the verdict is in its authority file.
- Gap (open): the engine prices a decision the bars do not count as the node: a raise over a limper that the limper re-raises (hand 721d1ef3, the small blind; 1 of 43,248 replayed decisions, found in a 1 in 25.6 control sample, so its frequency in play is not measured). A successor's node test must require a first-in open (nobody limped before it) or its bars must name and value the limp-re-raise.
- Gap (open): the call price read 0.849 +/- 0.617 bb above what 1,228 held-out calls returned (the bar allows 1 standard error); the shortfall is in calls that leave a stack-to-pot of 1.5 or less (-1.928 +/- 0.996 in position, n 248; -1.844 +/- 0.799 out of position, n 315), a split read after the grade. A successor must check the call's realisation there on hands its grade does not use.
