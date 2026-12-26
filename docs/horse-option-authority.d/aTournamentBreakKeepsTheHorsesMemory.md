# aTournamentBreakKeepsTheHorsesMemory: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; no switch row). Registered by migration `20261225134251_horse_option_register_a_tournament_break_keeps_the_horses_me`. **Evidence NOT MET**: the option changes decisions, and no audited replay has judged those changes. On an unaudited replay of 1,081 decisions, 12 changed action and 9 more changed size; whether they are better or worse is not known. A second independent review of this file on 2026-12-25 REJECTED an earlier text that claimed the evidence was met (section Reviews). What is proven is the mechanism: with the option on, a Horse deciding while the tournament clock is paused reads its own view again, and with it the pooled history, the stored profiles and the winner reads that the same context unlocks. The proof of that is bars B1 and B2 and the engine-path cases of the one grade of 2026-12-25 (B0, B1 and B2 passed; B3: ratio clause NOT MET as written (2.74 to 2.87x against 2x); passed under the lead's amendment (at most 1.25x the paused satellite path and under 50 microseconds), ruled 8:22 AM before the grade ran, after the measurement was known; the amended threshold was already in the law file at 7:59 AM). No chip gain is claimed. B4, the live readback after the switch, is unread. Bars written and hashed before any option code (lane record `plo-lead16-01BNteGa/seat37/BARS.md`, sha256 `a8920c42290a08a7d0900955aac36efbee42e2c74db6ee598c8ec30a4826c92e`; `BARS-AMEND-1.md`, sha256 `9a1512ff33f84fd93b7cfb06faea0166631a9c82f7f85e00b86fb8e4b3493492`, accepted by the lane lead: B0 to B3 are the evidence for the switch, B4 is the live readback after it).

Built 2026-12-25 by PLO lead-26 worker seat37. Owner (2026-12-22): a Horse must never decide on less than it has seen of a player. Root cause and guards: `docs/horse-root-causes.d/a-tournament-break-emptied-a-horses-memory.md`.

## Why

When a tournament goes on a break while a hand is still being played, the level clock is paused and the hand's tournament context is incomplete. The observer context read that pause only for a satellite with no award depth, so in every other event the Horse decided the rest of the hand on an empty memory: no own view, no stored profiles, no winner reads. Dec 24 4:00 AM to Dec 25 7:00 AM Central: 2,116 such decisions, all tournaments, 1,957 stamped in minute 55 to 59; 286 of the continuity read's 308 C3 failures.

## What It Does

Tournaments, every game. An input-completeness option: it restores what the Horse already holds and prices nothing.

- On: the engine's main thread marks the snapshot of a Horse decision whose tournament issues include `level_timing_paused` (`breakKeepsMemory: true`). The observer context is then derived when the event is on break, the same cache generation saw the pause, the dealt ante rule agrees with the hand's public memory domain, no issue outside the public-memory list is present and the event has an MTT format contract. The key is the one the hand reads under a complete context.
- Off: nothing is marked; every request and decision is byte for byte as before.
- It reads the public tournament state of the hand only. It never reads who a player is.
- A wait-only state (`shadow`) changes nothing: the mark is made only when the delivered switch turns the option on.

## Receipts

`tournament_break_memory_marked` (the engine marked a decision's snapshot) and the per-hand rule receipt `tournament_break_memory_kept_decided` (the decision that read its memory through the mark; before none).

## What Was Measured Before The Bars (not the grade)

Five boots, Dec 24 4:00 AM to Dec 25 7:00 AM Central, read-only: `unknown_context` decisions 2,116 (minute 55-59 1,957, minute 00-04 109, other 50); C3 308 (286 unknown context, 21 cutoff, 1 Lightning unknown hand). Decisions it can act on: at most the decisions above, about 1,880 a day from the records (the runtime counter `horse_observer_reads_unknown_context`).

## Bars (hashed before the option code)

B0 flag-off 0 differences of 34,254. B1 the context law. B2 the decision law through the real observer store. B3 cost: under 50 microseconds a derivation (measured 2.18) and at most 2x the complete-context derivation; the 2x line is NOT MET as written (measured 2.74x before the grade: a complete context skips every check of an incomplete snapshot; against the paused satellite path that is live today it is 0.99x), recorded in `seat37/BARS-NOTE-B3.md` and ruled on by the lead (section Grade 2026-12-25). B4 the live readback on the first complete boot after it is on (unknown-context decisions in minute 55-59 at most 2% of tournament decisions of those minutes; C3 from them 0; the same view serial as the hand's earlier decision; no rise in fallback counters). B0 to B3 are the evidence for the switch; B4 failing switches it off the same day.

## Grade 2026-12-25

One grade, run once by the lane lead: `seat37/RUN-GRADE.sh` through the lane's grade guard, 2026-12-25 from 8:23 AM to 8:26 AM Chicago, on the pinned tree `03b65a6cfd8c9e8931329d4213071aee60e63198` against base `838bc67f6b541e792fb62d14312652b52952b211`. No database is read by this grade. Result, copied unedited from `seat37/grade/RESULT.txt` (sha256 `b48389f9e1a1089a8e2bf6b90ed42222898546f9425e4a956fca3e4e16df7c29`):

```text
seat37 grade of aTournamentBreakKeepsTheHorsesMemory at 03b65a6cfd8 v base 838bc67f6b5, 2026-12-25 08:26 CST
B0 flag-off: PASS (HORSE-FLAG-OFF VERDICT=CLEAN exit=0 (0 differences))
B1 + B2 (law 7 cases, engine path 3 cases, the observer context suite): PASS (Tests  57 passed (57))
B3 cost: PASS (ruling 'amend'; [break memory] marked 2.20 us, paused satellite 2.28 us per derivation, ratio 0.97 (limit 1.25); against a complete context 2.77x)
VERDICT=PASS (B0-B3; B4 is the readback after the switch: RUN-READBACK.sh)
```

What a reader must know about this grade:

- B3: ratio clause NOT MET as written (2.74 to 2.87x against 2x); passed under the lead's amendment (at most 1.25x the paused satellite path and under 50 microseconds), ruled 8:22 AM before the grade ran, after the measurement was known; the amended threshold was already in the law file at 7:59 AM. The result block above prints it as PASS with the 2.77x beside it; read that PASS with this line. The reason recorded for the ruling: the 2x line named the wrong reference, because a complete context skips every check an incomplete snapshot must run; against the paused satellite path, live since 2026-11-07, the cost is 0.97x (2.20 against 2.28 microseconds). Records: `seat37/BARS-NOTE-B3.md`, `seat37/B3-RULING`. No check was weakened.
- B0 to B3 hold no outcome data: they prove the option is inert when off, derives the hand's own context key when on, reads the opponent in the same view through the real observer store, and costs what the live satellite path costs. What the option does to results is B4, the live readback after the switch (`seat37/RUN-READBACK.sh`), which has not been read.
- OFF baseline of B4, read by the lane lead on the complete 10 AM boot of 2026-12-25: 169 unknown-context tournament decisions in minute 55 to 59.

- Graded-Code: sha256 12ae49e6dbb4387ada96b414ac4d3c564ece325f5f925b8e88a84d85b366d051; files server/src/engine/HorseObserverReadContext.ts, server/src/engine/horseDecision/tournamentBreakMemorySwitch.ts, server/src/engine/horseDecision/tournamentBreakMemoryReceipt.ts; graded 2026-12-25 on 03b65a6cfd8c

The line is printed by `scripts/ops/horse-option-graded-code.mjs` on the graded commit and hashes the same on `origin/main` `ecf265f3c061`. The engine's mark site in `server/src/engine/ServerTableEngineTurns.ts` and the per-hand receipt in `server/src/engine/HorseLogic.ts` are not in the hash: those shared files carry no graded-region marker for this option. The three engine-path cases of `TournamentBlindSnapshot.test.ts` cover the mark site.

## Replay

Machine-read (README.md, "The Replay row").

- Replay: NOT RUN (no replay on audited decisions exists for this option: the one replay that can express it ran on decisions no audit had judged, so it does not count; an audit of the changed decisions is pending)

### Unaudited Replay, Does Not Count

The bar is a replay on audited decisions, and it has to be able to fail. This one could not: no audit had judged any decision of its set, every line was placed as `unjudged`, and so fixed and newlyWrong were 0 by construction. It is kept as a measurement of how much the option changes, not as evidence for the switch. The committed scorer's output, quoted so that no tool reads it as a run row: `fixed 0; newlyWrong 0; changed 12; unchanged 1069; unjudged 12; set SEAT37-BREAK; scorer 1892296cc9a; source placed verdict-only; arm on vs off; replayed 1081 of 2116; memory per-horse`.

The set, frozen before the run: every tournament decision of a Horse whose decision record says it read no observer context, action time 2026-12-24 4:00 AM to 2026-12-25 7:00 AM Chicago: 2,116 decisions in 592 hands (`set.jsonl` sha256 `d3d462ba2c240206b2847f5c88952129c1d006f385eb4985586d5ef2e78e3359`).

| Class                                                                                               | Decisions |
| --------------------------------------------------------------------------------------------------- | --------- |
| Replayed: the stored stage itself names the pause and the Horse's cards were kept                   | 1,081     |
| Not rebuildable: pause recorded, no hole cards kept (every one a preflop fold)                      | 392       |
| Not rebuildable: context incomplete, issue list not recorded (engine build 60dd4f51, before #14203) | 487       |
| Not rebuildable: stage stored as complete, no pause shown                                           | 145       |
| Not rebuildable: another issue (6) or a stale context (5)                                           | 11        |

1,035 of 2,116 (48.9%) are not rebuildable. That is over the one-third line the lead had set, so the work stopped there and the lead ruled on it before any on-arm result on the set existed: run on the 1,081 only. Adding 366 more by inferring the pause from the minute was refused, because it was proposed after the count was seen. The missing 392 are all folds, so the changed share below is a share of the replayed decisions, not of the set.

Bars R1 to R4: `seat37/REPLAY-BARS.md`, sha256 `426480aaf8bc4b7c2db798db1daa7bfb3531ce2d9e0b7a9893ae2580b6e76f47`, hashed before any on-arm run on the set. One run, 2026-12-25 1:59 PM Chicago, on `66d278d1f283960687a8fe3fcf76e3cbacffe241` (docs only, over `origin/main` `ecf265f3c061`), arm off = the production switch rows (114 read that day, three shadow rows dropped), arm on = off plus this option, seeds 1, 7, 42.

R1 and R2 are largely structural: the set is selected on the recorded pause, and both contexts come from the same predicate, so they show that the driver ran as meant and little more. The proof of the mechanism is B1, B2 and the engine-path cases.

- R1 held: 0 arm errors. The off arm derived no context on 1,081 of 1,081 decisions, as production did; the on arm derived one on 1,081 of 1,081.
- R2 held: the on arm's view key equals the key of the same Horse's earlier decision in the hand on 337 of 337 decisions that have one, 0 exceptions; the other 744 have none to compare. Views held a median of 76 of the Horse's own hands; 12 of the 1,081 held none.
- R3: could not fail, so it is no result.
- R4, reported only: 12 of 1,081 decisions changed action (1.1%): 6 checks became bets, 3 bets became checks, 1 all-in became a check, 2 calls became raises; 9 more changed only their size. No fold became a continue and no continue became a fold. 11 of the 12 are split across the three seeds in at least one arm; one is unanimous in both (3 calls, 3 raises).

How it was run. The committed harness cannot express this option, so this is a lane driver, as in #14206: `seat37/replay/break-replay.ts` (sha256 `2b9d4b293edf2dd4bd5d852abd022a8dc804f5ca7597ade73d124e39f9655946`), generated from the committed `server/scripts/audited-node-option-replay.ts` by named patches (`make-driver.py`). Each arm rebuilds the worker request from the stored record, with the engine's mark only on the on arm, and asks the real `horseObserverReadContextFromRequest`. No context: an empty memory with only the hand in flight. A context: the deciding Horse's own view as of the decision, restarted at every engine boot, with the pooled history rows, stored profiles (stood in for by that history) and winner reads laid over it. Nothing in the request says who is a person. Placing is lane-side too (`place.py`). All tools: `seat37/REPLAY-JOB.sha256`; output `final.jsonl` sha256 `b9b709ffa8ff2abed03ac25c6cdec76dd8ccb5bb60621bfb0eb7e923da0d6988`.

Limits: cache read times, generation and digest are not stored and were filled with fixed values the predicate checks only for shape. The history starts 2026-12-23 4:00 AM Chicago, so a view whose last 64 hands reach further back is smaller than live, and stored profiles are stood in for by that history. Neither arm had the solver store or the push/fold charts. The off arm reproduces the recorded action on 967 of 1,081.

Disclosed:

- At 1:46 PM, before the replay bars were written, the off arm alone was run on this set to see that the driver runs. It printed counts and 0 errors; its actions were not read or compared.
- The driver was then tested with both arms on 470 later decisions outside the set (2026-12-25 7:00 AM to 1:00 PM). The first test showed 21 false R2 exceptions, a driver bug: a break that began while the Horse was thinking is in the stage stored with the action but not in the request. It was fixed before the run on the set; the second test had 96 of 96 equal, and 2 of 330 decisions changed.

Earlier the same day the committed harness was run on HVH48-E, an audited set that holds tournament decisions (5,356 placed nodes, 2,224 replayed, opponent memory off), and the committed scorer refused it, exit 2: `REFUSED: arm "on" is identical to the base arm "off" on all 2224 compared rows (action, amount, legality, refusal, receipts): an inert arm.` The harness re-decides a stored node through `HorseLogic.decide` and builds neither the engine's mark nor the observer store. About 27 of those nodes are probably in scope (incomplete context, minute 55 to 59; their record does not name the cause), so `--allow-unchanged` would have been a false declaration and was not used. HVH-TRN2, the other audited set with tournament decisions (hands 2026-12-01 to 2026-12-09, 6,091 nodes in its job files), was NOT replayed for this option: 36 of its nodes, in 31 hands, have an incomplete context in minute 55 to 59, and its record does not name the cause either. Pending: a separate auditor, blind to which decisions changed and to what either arm chose, prices the 21 changed or resized decisions of the unaudited replay mixed with 63 unchanged ones, under bars hashed before the packet is built (`seat37/AUDIT-BARS.md`).

## Reviews

### The Grade: ACCEPT

Independent ACCEPT, 2026-12-25, of the grade on `03b65a6cfd8`, recorded by the lane lead in `LEAD16-STATE.md`. That review did not cover the replay. Its four conditions:

1. Switch on only when the serving release contains `bdd212ad1f7`.
2. At the readback also read the worker-failure and decision-fallback counters for the ON day against the three OFF days before, and confirm `tournament_break_memory_marked` above 0 (0 = not delivered, not a pass). Built: `seat37/RUN-READBACK2.sh`. It also prints the decision records' own `fb` flag, because `horse_error_log` has never held a row; any single failure or fallback event on an ON boot is read by hand.
3. Record B3 honestly, as above.
4. Re-take the OFF baseline on the last complete OFF boot; any of bars B4 a to d failing means off the same day.

What the readbacks cannot do: B4 and the counters show that the mark is delivered, that the view is the Horse's own and that nothing falls back or fails. They cannot detect worse play.

### This File: REJECT

Independent REJECT, 2026-12-25, of this file at sha256 `e9ebb95107a94e2792e8dd6634e6de8485f3583c7e0653e42883da344460c7f1` (commit `5a03884e34f`), recorded by the lane lead in `LEAD16-STATE.md` and accepted by the lead. No defect was found in the code or the driver: the hashes, the counts and the scorer's output all reproduced. The reasons, as the lead relayed them:

1. The Replay bar is a replay on audited decisions. None of these were audited, so the row could not fail, and it was used to satisfy a gate that exists to be able to fail.
2. "Nothing else moves" was not true of the option on: 12 of 1,081 decisions changed action and 9 more changed size.
3. More than the Horse's own view returns: the pooled history, stored profiles and winner reads do too.
4. R1 and R2 are largely structural; the proof of the mechanism is B1, B2 and the engine-path cases.
5. The unaudited decisions were described with the scorer's word "audited".
6. 11 of the 12 changes are split across seeds.
7. The readbacks cannot detect worse play.

No evidence row was recorded for that text. The option stays OFF.

## Tests

`server/src/engine/aTournamentBreakNeverEmptiesAHorsesMemory.law.test.ts` and the three break cases of `server/src/engine/TournamentBlindSnapshot.test.ts`.

## Off Status

- Off status: needs a test. An independent, blind audit of the decisions it changes is pending (seat37/AUDIT-BARS.md); no audited replay has judged them, and the second review rejected the evidence on 2026-12-25 for that reason. After it: a new independent review of this file, the recorded evidence and a fresh OFF baseline, then the switch and its readbacks.
