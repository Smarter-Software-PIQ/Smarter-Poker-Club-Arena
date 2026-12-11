---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    aKeptPeoplePriorDecisionLeavesAReceipt.law.test.ts,
    tests/unit/horseExploitAlarmAndOptionGuard.test.ts,
  ]
---

### A Kept People-Prior Call Left No Receipt

- Symptom: on 2026-12-11 the option guard's replay of `omahaFacingBetPriorIsPeopleMeasured` (restarted bet record, main 8090658adf1) found 8 live calls of the option since its Dec 10 5:33 PM Chicago restore that carry no per-hand receipt of the option in `ca_horse_hand_receipts` (28f15108 twice, e992db70, f53c0414, 0568beda, 45c3f774, 7a9f22a8, 34dbbb95). The guard's cheap receipt layer therefore undercounted the option's calls.
- Why and how it got there: `HorseLogic.omahaFacingBetEvRule` writes a hand receipt in two places. Where the verdict changes the incoming action it names one option (the people prior last in the chain). Where the verdict KEEPS the incoming action (`evCall === legacyCall`) it writes a kept receipt for every other priced input that would have changed it (wager frequency, turn pot type, recency, both ways, posterior, river-frequency recency, deep turn, all-in final, mucked river bets, defend, shown defence) but none for the people prior (`ev.anchored.changed`). So a call that arrived as a call, which the people-measured share kept where the old population prior folds it, wrote no receipt. Proven on 7 of the 8 (instrumented replay, lane folder `plo-lead16-01BNteGa/mismatch19`, `fu/dbg20.log`: 7a9f22a8 arrives as a call on 17 of 20 seeds and the verdict keeps it on 20 of 20; the replay receipts of the other six show the same). 34dbbb95 (the Horse's bet was raised) replays as an incoming fold and is NOT explained by this path.
- Fix (telemetry only; no action changes): in the kept branch, where the people prior moved the verdict (`ev.anchored.changed`) and its verdict is the action served (`evCall === ev.verdict.call`: no wager-frequency override, no PLO6 river block), the rule writes `omaha_people_prior_kept` (river-only sibling: `omaha_river_only_people_prior_kept`) with before = after = the incoming action. Both map to the option's hand row, which reads `omahaFacingBetPriorIsPeopleMeasured:call>call` (a changed receipt always reads before != after, e.g. `fold>call`). The guard's cheap layer (`scripts/ops/horse-option-guard-lib.mjs`, `KEPT_CALL_OFF_FOLDS`) values a kept call of these two call/fold prices as OFF folds (worth 0 from the decision on); any other option's `a>a` row is left to the replay layer.
- Guard: `server/src/engine/aKeptPeoplePriorDecisionLeavesAReceipt.law.test.ts`: through `HorseLogic.decide` on the audited real hands the option calls (cfbdc523, 0b9a6041, e2c72d84; 12 seeds each), every decision in which the people prior moved the verdict carries exactly one people-prior rule receipt, kept (before = after, equal to the action) or changed (before != after), mapped to the option; the same seed decides identically with telemetry off; with the option off there is no people-prior receipt. It fails on main b52f10a57cc (4 of 4: every one of these decisions arrives as a call and leaves no receipt). `tests/unit/horseExploitAlarmAndOptionGuard.test.ts` pins the guard's valuation of a kept call.
- Gap (open): 34dbbb95 (live call after the bettor raised, decision 3.1 s) stays unexplained; only the engine host's decision journal (expires about Dec 14 3:44 AM Chicago) can settle which look executed live. Hands before this change keep no kept receipt; read them through the replay layer.
