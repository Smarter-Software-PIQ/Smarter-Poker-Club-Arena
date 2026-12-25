# omahaTurnCallAgainstAnAllInIsFinal: Authority For The Live Switch

Evidence NOT MET (one build, one grade, 2026-12-10, PLO lead-18 worker turn-gap; bars written and hashed before any grade run, sha256 af9d0825ad91402e699404f10505705bdd9a49c685d56b7fc7a4bb8abccf0fee). The arithmetic is right (a call nobody can bet after is final), but the calls it adds lost on real hands: 5 of 5 valued added calls lost, -30.1 +/- 9.9 bb each; without the most frequent person 0 fixed / 4 newly wrong. Do not switch on. The 0.85 realization was hiding a range that is too loose against turn all-ins (see What Was Measured). **State: OFF (registered by migration 20261210224551; no switch row).** Game scope: `horse.omahaGameScope.omahaTurnCallAgainstAnAllInIsFinal`. NLH, PLO6 and tournaments: not in scope.

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot), turn decisions inside `omahaFacingBetEv`'s verdict, the Horse facing a bet or raise. When every other player still in the hand is all in (the bettor included; a zero stack counts as all in), the Horse's call ends the betting, so the spot is final: the verdict counts the equity at realization 1 and applies no river-barrel cap (paired-turn 0.42, unimproved 0.65, deep-turn and runout realizations). Today such a call is discounted as if the bettor could still bet the river. Value region, non-value share, field, margin and every other input are unchanged. Public stacks only; the same arithmetic for every bettor (no person-against-Horse key). Default OFF in source (read `=== true`); off: nothing runs (the spot is built without the scope, byte-identical).

Code: `HorseOmahaFacingBetEv.omahaFacingBetEvSpot` (scope `callEndsTheBettingIsFinal`, `omahaNobodyCanBetAfterTheCall`), `HorseLogic.omahaFacingBetEvCount` (passes the scope; the memo keys it).

- Graded-Code: sha256 30089a13caba05a246e84aebb35530a55959e0afc8a0e53e8b7f894a2810aafd; files server/src/engine/HorseOmahaFacingBetEv.ts, server/src/engine/HorseLogic.ts; graded 2026-12-10 on ddebfb23509b

## Receipts

`omaha_turn_all_in_call_final_priced` (the spot was priced final by the option), `omaha_turn_all_in_call_final_changed` (also the per-hand rule receipt: the verdict on the same spot not final differs; telemetry-only counterfactual). With the option off none fires.

## Rollback

Switch row off (or no row). The option reads nothing stored.

## What Was Measured (the one grade, 2026-12-10 23:00-23:30Z, head ddebfb23509b)

Slice fixed before the grade: defend-v1's grade job restricted to hands created before 2026-12-08 7:34:53 PM Chicago (none of the decisions the diagnosis used): the 174 PLO4/PLO5 cash turn nodes where every other live player was all in, plus every 10th other node (617) as a scope check. Hold-out later than the diagnosis (after Dec 10 3:55 PM): none in the inputs, n 0. Instrument: the memory-ON real-node replay (`horse-memory-replay.ts`, as-of history, as-of HUD, as-of bet-read per hand, PR #13112's patch), seeds 101/102/103, two switch states: LIVE (omahaFacingBetPriorIsPeopleMeasured off) and PM (on). Value of a changed decision: exact chips of the call from the decision on, the Horse's cards against the bettor's actual cards over every river card (the bettor is all in), heads-up, rake ignored.

| Bar                                                                           | Result                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 flag-off (`horse-flag-off-check.sh` f92efe312ee vs ddebfb23509b, full set) | PASS: 0 differences in 34,254 decisions (17,127 states x 2 seeds; action, amount, decision JSON and receipts)                                                                                                                                 |
| B2 speed (cost law, 3 runs)                                                   | PASS: total on/off telemetry on 0.99 / 1.01 / 0.98 (median 0.99), median per decision 1.09, p99 8.39 vs 7.80 ms, worst case 0                                                                                                                 |
| B3 simulated value-only bettor (2000 pairs, seed 20261210)                    | NOT JUDGEABLE: 0 hands parted of 2,000 in PLO4 and in PLO5 (the adversary never moves all in on the turn)                                                                                                                                     |
| B4 simulated bluffer                                                          | NOT JUDGEABLE: 0 hands parted                                                                                                                                                                                                                 |
| B5 most frequent person, Dec 4 to the rollback                                | NOT JUDGEABLE: 0 changed decisions (LIVE and PM)                                                                                                                                                                                              |
| B6 without the most frequent person: fixed >= newly wrong                     | FAIL (corrected scorer, see below): LIVE fixed 0 / newly wrong 4 (-20.6 +/- 3.1 bb each); PM fixed 0 / newly wrong 2                                                                                                                          |
| B7 river calls after a check-raise                                            | PASS: 0 river decisions changed (198 river nodes, both states)                                                                                                                                                                                |
| B8 scope                                                                      | hashed scorer FAIL (instrument defect); corrected PASS: every one of the 8 (LIVE) / 5 (PM) changes is a turn node with every other live player all in and carries `omaha_turn_all_in_call_final_priced`; 0 changes elsewhere; 0 replay errors |
| B9 minimum 10 changed decisions (LIVE)                                        | NOT MET: 8 (all fold to call); the gain bars are therefore thin                                                                                                                                                                               |
| B10 audited replay                                                            | NOT RUN (see Replay)                                                                                                                                                                                                                          |

Scorer defect, disclosed: the hashed scorer (`grade/score.py`, sha256 d33439c4...) read the public node's seat status from the wrong fields (it is the bit field of the seventh entry: 1 folded, 2 all in, 4 sitting out), so it classed every all-in node as "not all in" and valued nothing. A corrected copy (`grade/score-fixed.py`, report only; no bar changed) gives the B6 and B8 rows above. Valued changes, LIVE: 5 of 8 (3 without the bettor's cards), all 5 lose: -12.1, -68.3 (the most frequent person, Nov 20 to Dec 3), -25.5, -25.0 (a Horse bettor), -19.8 bb; mean -30.1 +/- 9.9 bb. PM: 2 of 5 valued, -18.5 +/- 6.4.

Reading: the option does exactly what it says (scope and speed hold), but where it turns a fold into a call against a turn all-in the bettor's actual hand was strong: the population range (raise / big-bet value shares with a 15-22% non-value share) is too loose against turn all-ins, and the 0.85 realization had been cancelling part of that error. Proven: the 5 added calls lost (n 5, 3 SE). Not proven: the sign at a larger sample, and anything about the most frequent person (1 valued change). Correct order of work: measure the all-in turn range first; this option is only safe on top of a price that is right against shovers.

## Replay

- Replay: NOT RUN (no placed audited PLO4/PLO5 decision set was found on the grading machine for server/scripts/audited-decision-replay.ts --row; the lane grade below is the memory-ON real-node replay of the grade slice, valued at showdown with the actual cards)

## Off Status

- Off status: dead. Its one grade failed: all 5 valued added calls lost, 30.1 +/- 9.9 bb each.
