# omahaTurnCallAgainstAnAllInIsFinal: Authority For The Live Switch

Evidence NOT MET (not graded yet; PLO lead-18 worker turn-gap 2026-12-10). **State: OFF (registered by migration 20261210224551; no switch row).** Game scope: `horse.omahaGameScope.omahaTurnCallAgainstAnAllInIsFinal`. NLH, PLO6 and tournaments: not in scope.

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot), turn decisions inside `omahaFacingBetEv`'s verdict, the Horse facing a bet or raise. When every other player still in the hand is all in (the bettor included; a zero stack counts as all in), the Horse's call ends the betting, so the spot is final: the verdict counts the equity at realization 1 and applies no river-barrel cap (paired-turn 0.42, unimproved 0.65, deep-turn and runout realizations). Today such a call is discounted as if the bettor could still bet the river. Value region, non-value share, field, margin and every other input are unchanged. Public stacks only; the same arithmetic for every bettor (no person-against-Horse key). Default OFF in source (read `=== true`); off: nothing runs (the spot is built without the scope, byte-identical).

Code: `HorseOmahaFacingBetEv.omahaFacingBetEvSpot` (scope `callEndsTheBettingIsFinal`, `omahaNobodyCanBetAfterTheCall`), `HorseLogic.omahaFacingBetEvCount` (passes the scope; the memo keys it).

## Receipts

`omaha_turn_all_in_call_final_priced` (the spot was priced final by the option), `omaha_turn_all_in_call_final_changed` (also the per-hand rule receipt: the verdict on the same spot not final differs; telemetry-only counterfactual). With the option off none fires.

## Rollback

Switch row off (or no row). The option reads nothing stored.

## Replay

- Replay: NOT RUN (no placed audited PLO4/PLO5 decision set was found on the grading machine for server/scripts/audited-decision-replay.ts --row; the lane grade below is the memory-ON real-node replay of the grade slice, valued at showdown with the actual cards)
