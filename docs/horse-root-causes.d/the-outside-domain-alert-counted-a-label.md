---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/engine/horseDecision/aDepthRefusalAtAFullTableIsTheBrainsOwnDecision.law.test.ts,
    server/src/observability/primeTimePhase7ZeroSpikeHardening.law.test.ts,
  ]
---

### The Outside-Domain Alert Counted A Label, And Its First Fix Matched A Mode Cash Never Runs

- Symptom: `HorseBrainOutsideDomainSurge` fired 41 times in the seven days to 2026-12-27 (91 episodes since 2026-10-22). PLO4 36.0% and PLO6 34.1% of decisions on Dec 21-27 were counted outside the pack's domain; 99.7% of them for one reason, `depth_or_ante_outside_pack` (the Horse and the deepest opponent in the hand both over 250 big blinds). No Horse played differently.
- Why and how it got there: the alert was set on 2026-10-16 from eight days of shallow stacks (2-5% a day). Since round 3 (2026-10-08) an Omaha pack can only change a decision at a table dealt exactly two seats (`plo4ReferenceDeviation`), so at a fuller table "inside" and "outside" the domain are the same decision; the counter kept the two apart. Cash stacks deepened on 2026-10-24/25 and the share has been 12-45% a day since. #14226 (2026-12-24) excluded the case with a clause on the receipt mode (`shadow`, cash, ante over 0); a cash table whose pack authority is usable runs `candidate` (`horsePhase10AdmittedMode`), so it matched nothing, and its test passed because it typed a `shadow` receipt by hand.
- Fix: `classifyHorsePolicyDecision` counts a depth refusal at a table dealt more than two seats as `reference`, reading the dealt seat count (the packs' own census) and never the mode. Two seats, or an unknown seat count, stay `outside_domain`. The alert text and runbook no longer call it a fallback. A counter and an alert only: the observer runs after the decision is validated and nothing reads its result.
- Guard: the law builds each case through `HorseLogic.decide` in the mode `horsePhase10AdmittedMode` / `horsePhase11AdmittedMode` return for a production cash table, checks the refused decision equals the decision with the pack off, and checks the kernel has no deviation at 3 to 10 dealt seats. On the old code it fails for every game at 3 and 6 seats.
