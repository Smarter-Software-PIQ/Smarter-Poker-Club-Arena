---
group: Process Defects Found On The Way
options: [horseTournamentUtilityBudgetIsWork]
kind: process
guards:
  [
    server/src/engine/aTournamentPhase13ClockNeverDecides.law.test.ts,
    server/src/engine/aHorseDecisionNeverReadsTheWallClockToDecide.law.test.ts,
  ]
---

### The Phase 13 tournament 4 ms clock was listed as "deciding"; live it never was (PLO lead-24 worker slow24, 2026-12-20)

- Symptom: `server/src/engine/horseDecisionWallClockUses.json` (determ21, Dec 17) listed `: () => performance.now() - utilityStarted < 4;` and its start line as `deciding` ("the arbiter's answer depends on machine load"), and the #13692 record field `cs` was read on Dec 20 as "a budget stop changed the evaluation" on 16.7% of Horse-only decisions.
- What it is: the clock sits inside `if (isTournamentMode(gs))`. The worker admits every decision whose gameMode is not `cash` as `shadow` (`horsePhase13AdmittedMode`, whatever the caller or the authority says), and in shadow the acted decision is never assigned from this evaluation. So live a stop changes the receipt only (`utilityOwner` phase7_unavailable, reason operation_budget, `cs`). Replay on a7bd5e3a with production rows, clocks always vs never stopped, 3 runs each: 0 of 14,762 tournament decisions changed (budget24). Even when it finishes, the shadow proposal differs from the acted action on 0.29% of evaluations.
- Where it WAS deciding: an offline caller passing `phase13Joint: 'candidate'` in a tournament without evidence mode (benchmarks): the candidate then acted on an evaluation the clock could cut, so the same node could act differently under load offline.
- Why the label was wrong: the inventory was written from the code at the clock line; the admission that forces tournament receipts to shadow lives in another file (`HorsePhase13Authority.ts`, applied in `workerRuntime.ts`), and nothing tied the two. The `deciding` label then carried into a grade plan (horseTournamentUtilityBudgetIsWork's Phase 13 half cannot change a live action by construction: its grade reads 0 changed, as it has every day since Dec 18) and into the reading of `cs`.
- Fix (source, no live decision changes): a Phase 13 tournament receipt that is not shadow (an offline candidate) runs the evaluation with no clock, as evidence mode does; the 4 ms clock is now reachable by a shadow receipt only. Both inventory entries are `measure` with the reason in each mode; the deciding list's ceiling drops from 7 to 5.
- Guard: `aTournamentPhase13ClockNeverDecides.law.test.ts`: (1) every joint variant, every non-cash game mode, caller mode and board count is admitted shadow under a usable authority (cash control admits candidate); (2) a real tournament decision with a clock that jumps 10 ms per read stops in shadow and its action does not move; (3) a candidate receipt with the same clock is evaluated to completion; (4) the inventory lists both lines as measure and the source keeps the mode guard. On the old source (2) passes and (3)-(4) fail.
- Kept on purpose: the shadow evaluation itself (up to 4 ms on about a third of big-field preflop decisions). Skipping it in tournaments would save that time but the production daily audit `fn_audit_layer_drift` counts `phase13_utility_phase7_*` against `decide_tournament` (phase13_utility_phase7_evaluated fired 187,379 times on Dec 20) and would raise `layer_went_silent` / `layer_fire_collapse` for a week; changing that needs a migration and the audit owner's call.
