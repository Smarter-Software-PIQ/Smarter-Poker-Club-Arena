# aTournamentBreakKeepsTheHorsesMemory: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; no switch row). Registered by migration `20261225134251_horse_option_register_a_tournament_break_keeps_the_horses_me`. **Evidence NOT MET**: its one grade of bars B0 to B3 ran once on 2026-12-25 and PASSED (section Grade 2026-12-25), but the Replay bar is not met: the committed scorer refuses the only replay the committed harness can make of this option (section Replay), and no row was written by hand. Bars written and hashed before any option code (lane record `plo-lead16-01BNteGa/seat37/BARS.md`, sha256 `a8920c42290a08a7d0900955aac36efbee42e2c74db6ee598c8ec30a4826c92e`; `BARS-AMEND-1.md`, sha256 `9a1512ff33f84fd93b7cfb06faea0166631a9c82f7f85e00b86fb8e4b3493492`, accepted by the lane lead: B0 to B3 are the evidence for the switch, B4 is the live readback after it).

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

Five boots, Dec 24 4:00 AM to Dec 25 7:00 AM Central, read-only: `unknown_context` decisions 2,116 (minute 55-59 1,957, minute 00-04 109, other 50); C3 308 (286 unknown context, 21 cutoff, 1 Lightning unknown hand). Decisions it changes on a replay: not measurable from the stored records, which do not hold the snapshot; at most the decisions above, about 2,100 to 2,500 a day (the runtime counter `horse_observer_reads_unknown_context`).

## Bars (hashed before the option code)

B0 flag-off 0 differences of 34,254. B1 the context law. B2 the decision law through the real observer store. B3 cost: under 50 microseconds a derivation (measured 2.18) and at most 2x the complete-context derivation; the 2x line is NOT MET as written (measured 2.74x: a complete context skips every check of an incomplete snapshot; against the paused satellite path that is live today it is 0.99x), recorded in `seat37/BARS-NOTE-B3.md` for the lead's ruling. B4 the live readback on the first complete boot after it is on (unknown-context decisions in minute 55-59 at most 2% of tournament decisions of those minutes; C3 from them 0; the same view serial as the hand's earlier decision; no rise in fallback counters). B0 to B3 are the evidence for the switch; B4 failing switches it off the same day.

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

- B3 passed under a ruling made after the cost was measured. The bar as hashed asked for at most 2x the complete-context derivation; the build measured 2.74x before the grade and 2.77x in it. The builder recorded that as NOT MET as written (`seat37/BARS-NOTE-B3.md`) and the lane lead ruled `amend` before the grade ran (`seat37/B3-RULING`, reason in the lane state file): the 2x line named the wrong reference, because a complete context skips every check an incomplete snapshot must run; against the paused satellite path that has been live since 2026-11-07 the cost is 0.97x, and 2.20 microseconds against the bar's 50 microsecond line. No check was weakened.
- B0 to B3 hold no outcome data: they prove the option is inert when off, derives the hand's own context key when on, reads the opponent in the same view through the real observer store, and costs what the live satellite path costs. What the option does to results is B4, the live readback after the switch (`seat37/RUN-READBACK.sh`), which has not been read.
- OFF baseline of B4, read by the lane lead on the complete 10 AM boot of 2026-12-25: 169 unknown-context tournament decisions in minute 55 to 59.

- Graded-Code: sha256 12ae49e6dbb4387ada96b414ac4d3c564ece325f5f925b8e88a84d85b366d051; files server/src/engine/HorseObserverReadContext.ts, server/src/engine/horseDecision/tournamentBreakMemorySwitch.ts, server/src/engine/horseDecision/tournamentBreakMemoryReceipt.ts; graded 2026-12-25 on 03b65a6cfd8c

The line is printed by `scripts/ops/horse-option-graded-code.mjs` on the graded commit and hashes the same on `origin/main` `ecf265f3c061`. The engine's mark site in `server/src/engine/ServerTableEngineTurns.ts` and the per-hand receipt in `server/src/engine/HorseLogic.ts` are not in the hash: those shared files carry no graded-region marker for this option. The three engine-path cases of `TournamentBlindSnapshot.test.ts` cover the mark site.

## Replay

Machine-read (README.md, "The Replay row").

- Replay: NOT RUN (the committed scorer REFUSED the replay as an inert arm, exit 2, 2026-12-25: the committed harness cannot express this option, and the arm was not declared out of scope because that would be false; see below)

What was run, 2026-12-25 1:30 PM Chicago, on `origin/main` `ecf265f3c061eaa10fc1b7ceb7ae166df4fca4e8`:

- Set: HVH48-E, Hold'em tournaments against people, 48 hours (2026-11-18 to 2026-11-19): 10,937 audited decisions, 5,356 placed at a node (`E.job.json` sha256 `2207002838786f9cbe16a04b9cd4e4cd949d2bd17773a033c888f097737eb2e2`, `E.nodes.jsonl` sha256 `2c3c1b16567c66b5df7e62fa8568d76c9d1fb2cd1e9969d4f9bbd1e748067aae`). It is the one audited set of the scorer that holds tournament decisions.
- Does it hold decisions this option answers? Probably 27 of the 5,356. 4,995 nodes carry a captured tournament stage, none of them on a break. 361 carry no stage: 324 `context_stale`, 1 `hand_level_mismatch`, 36 `context_incomplete`; 27 of those 36 are stamped in minute 55 to 59 of the hour, in 12 hands (audit verdicts: 20 ok, 6 unjudged, 1 bad). The stored node of that date does not say why the context was incomplete, so "a paused clock" is an inference from the minute, not a recorded fact.
- Harness: the committed `server/scripts/audited-node-option-replay.ts`, arm off = the production switch rows read that minute (114 rows; three shadow rows dropped by the harness), arm on = off plus this option, seeds 1, 7, 42, opponent memory off: 5,356 nodes, 0 arm errors, 3,132 refused (bounty figures missing), 2,224 replayed, all 27 of the nodes above among them.
- Scorer: the committed `server/scripts/audited-decision-replay.ts --placed E.nodes.jsonl --replay ... --line on --row on`. Its own words: `arm on: 2224 rows; ... differs from base on 0 of 2224 rows` and `REFUSED: arm "on" is identical to the base arm "off" on all 2224 compared rows (action, amount, legality, refusal, receipts): an inert arm. If the option is truly out of scope on this set, declare it with --allow-unchanged on.` Nothing was scored and no row was written.
- Why the arm is inert: the harness re-decides a stored node through `HorseLogic.decide`. This option acts before that: the table engine marks the snapshot, and the decision worker's observer store then derives the view the decision reads. The harness builds neither, and with memory off there is no view to keep. So both arms are the same computation on every node, including the 27.
- Why `--allow-unchanged` was not used: it declares the option out of scope on the set. It is in scope on up to 27 replayed nodes; the harness is what cannot express it. Declaring it would write a row that reads as "replayed, nothing made worse" for a replay that could not have shown anything.

What an honest run row needs (not built here): a replay in which the off arm reads no opponent memory at a paused-clock decision and the on arm reads the deciding Horse's own view as of the decision, through the real predicate (`horseObserverReadContextFromRequest` on a rebuilt request, with the engine's mark), on decisions whose stored stage records the pause; or, by a reviewed change of the README, its law and the switch tool, a declared evidence class for an option that changes an input the replay cannot hold.

## Tests

`server/src/engine/aTournamentBreakNeverEmptiesAHorsesMemory.law.test.ts` and the three break cases of `server/src/engine/TournamentBlindSnapshot.test.ts`.

## Off Status

- Off status: needs a test. Its grade of B0 to B3 passed on 2026-12-25; the Replay bar has no run row: the committed scorer refuses the committed harness's replay of this option as inert (section Replay). It needs a replay that can express a paused clock, or a reviewed evidence class for an input the replay cannot hold. B4 is the live readback after the switch (seat37/RUN-READBACK.sh).
