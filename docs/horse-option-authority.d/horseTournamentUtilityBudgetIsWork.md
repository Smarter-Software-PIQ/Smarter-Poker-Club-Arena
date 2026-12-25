# horseTournamentUtilityBudgetIsWork: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: not graded yet (daily attempts 2026-12-20 and 2026-12-21: NOT YET, 0 changed decisions; see Evidence). Its bars were written and hashed before the option was built and before any hand of its grade window was read (lane folder `plo-lead16-01BNteGa/determ21/BARS.md`, sha256 `5aba4ac84383a375...`).

Built 2026-12-17 by PLO lead-21 worker determ21 (branch `agent/plo-lead21/determinism-inputs`).

## Why

The tournament utility arbiter (the Phase 13 joint arbiter, and Phase 7's joint-sample pricing on multi-board tournament hands) handed `evaluateTournamentUtilityDetailed` a budget of 4 ms of wall clock. Production counters `phase13_unavailable_utility_operation_budget` over `phase13_reason_joint_candidate_for_phase7`: 5.09% stopped on the quiet 8-worker days Dec 10-12 (52,414 of 1,029,893), 22.5-29.5% between 6 and 11 PM on 4 workers (Dec 14-16). The same node therefore got the arbiter's answer on a quiet machine and the reference action on a busy one; the arbiter changes 9-18 actions a day.

## What It Does

One work unit is one `withinBudget` check the evaluator makes (one showdown sample of one candidate, one ICM estimate, one future-hand step), so the count of units a node needs is a function of the node alone. With the option on, the arbiter stops after 135 units (Phase 13) or 1,173 units (Phase 7 joint), each the smallest count that stops at most 5.09% of evaluations on the calibration corpus (sweep21's real-node tournament job, 2,805 hands Dec 14 16:05Z to Dec 17 05:30Z, tournament context rebuilt per hand by the engine's own `deriveContext`; 8,558 Phase 13 evaluations, units to finish p50 90, p95 152; 14,962 Phase 7 single-board evaluations as the proxy for the rare multi-board site). A stopped evaluation is unavailable and the reference action stands, exactly what a 4 ms stop gave. A wall-clock safety stop at 4 s (half the 8 s decision job deadline) remains as a last resort only; it fires `phase13_utility_safety_stopped` / `phase7_utility_safety_stopped` and gives the same reference answer, never a partial search. With the option on, evidence and replay modes run the same work budget (their safety clock is off), so a replay is the live decision.

Receipts: `phase13_utility_work_budget_evaluated`, `_stopped`, `phase13_utility_safety_stopped`, the same for `phase7_`, and the per-hand rule receipt `horse_tournament_utility_work_budget_decided` (before none: the option-off answer depended on machine load).

## Evidence

Not graded. Bars (BARS.md, option A): B0 flag-off 0 differences; B1 determinism under injected load (the law test); B2 quiet equality by construction; B3 chips not worse on Dec 17+ tournament hands against the OFF answer under the measured evening load; B4 speed; B5 live safety-stop and evening/day stop shares after it is switched on.

Note, not a verdict (records24, 2026-12-21). Its Phase 13 half cannot change a live action by construction: in tournaments the Phase 13 stage always runs as a shadow evaluation the action never reads, so the 4 ms clock this option budgets decides nothing there (`docs/horse-root-causes.d/the-phase13-tournament-clock-was-listed-as-deciding.md`; law `aTournamentPhase13ClockNeverDecides`). The lane's daily grade attempts (`determ21/job/grade.sh`, through the grade guard) both ended NOT YET, nothing consumed: window end 2026-12-20 00:00 Chicago, 19,900 Phase 13 evaluations, 0 changed with the option on against the option-off loaded stop, 0 differing from its own determinism expectation; window end 2026-12-21 00:00, 20,627 evaluations, 0 changed, 0 differing. The bars need 50 changed decisions before day 14 (2027-01-01); at 0 a day the expected outcome is NOT JUDGEABLE then.

## Replay

- Replay: NOT RUN (the one grade runs later on tournament hands dealt from 2026-12-17 00:00 Chicago, from the lane's `determ21/job/grade.sh`)

## Tests

`server/src/engine/aTournamentUtilityStopsOnWorkNotTheClock.law.test.ts`: the meter is a pure count; the safety stop is its only clock read; ON, 120 river spots get the same answer under injected load of 0, 1, 5 and 25 ms per check (48 arbiter answers, 72 stopped); OFF the 4 ms clock changes answers under the same load (the harness bites); ON equals the unbounded arbiter whenever the node fits its budget; cost at most 1.5x the clock. `server/src/engine/aHorseDecisionNeverReadsTheWallClockToDecide.law.test.ts`: every wall-clock read in a decision module is listed and classified.

## Off Status

- Off status: booked 2027-01-01. lead24/run-determ21.sh, tried daily until that date; needs 50 changed decisions.
