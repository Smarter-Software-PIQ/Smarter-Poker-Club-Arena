# horseHoldsOneMemoryOfAnOpponent: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: not graded yet. Bars: lane folder `plo-lead16-01BNteGa/membug25/BARS-ONE.md`, sha256 `a67ddeb3dfd1720b79f8880ed226fcd7bbf64db6c9d85edf96a4ba9c5828aa77`. The bars say so themselves: the code was drafted before they were hashed (the ruling changed during the build); no test, replay or league of the option had run and no hand of the grade window had been played.

Built 2026-12-22 by PLO lead-24 worker membug25. Owner order of the day: a Horse deciding as if it had never seen a player it had over a hundred hands on "can never happen".

## Why

On 45% of 1,291,809 recorded decisions (Dec 20-22, every game) a Horse read some opponent on fewer hands than it had held on him earlier in the same engine boot; of 31,181 decisions that read a person, 25.5% read the person on a fallen count. Root cause: `docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md`.

## What It Does

ONLY WHILE SWITCHED ON: each decision worker files every completed hand of the floor once (its own tables, the hands other workers mirror to it, and a boot seed of the newest floor hands of the last 24 h, at most 60,000, within 60 s) as per-player counter deltas from the engine's own observer learning. A decision reads, for each seated player, the sum over the hands THE HORSE was dealt into with him in the card family. The hand in flight is observed into a detached copy and learned once, when it completes. A completion learned after the decision's snapshot no longer empties the Horse's view; only his own later plans are hidden. Switched away from `on` the store is cleared; switched on after a worker is ready, decisions read today's view until the seed is done (`one_opponent_memory_seeding`).

Unchanged: every estimator, threshold and hand-count gate; the pooled profile rows, lifetime HUD and floor windows laid over the view; the recency, probe, limp and multiway tallies, re-raise pair reads and flop-stab reads (still the exact view's). Nothing keys on a person or a Horse. Only hands the Horse itself was dealt into count: no private card and no other Horse's memory is read.

## Receipts

Per hand: `one_opponent_memory_read`, `one_opponent_memory_seeding`. Counters: `one_opponent_memory_seeded`, `_seed_stopped`, `_armed_after_ready`, `_learn_unavailable`, `_read_unavailable`. The decision record's `om.d` reads `one` and `or` holds every hand held in the family. The runtime invariant (`opponentMemoryContinuity.ts`) and the daily read with `--zero-falls` hold it to zero falls.

## Evidence

Measured before the build, not a grade: the plain sum predicts people's next actions better than today's view (held-out floor hands Dec 12-20; table in the root-cause record). It was chosen on those hands, so they are not evidence for it. A replay of one view per Horse and game on 16,263 decisions against people changed 13 actions: today's rules read little from these counts, so few actions change and the chip value will be small.

## Replay

- Replay: NOT RUN (not graded yet; the window opens at the first midnight Central after the final pin)

## Tests

`server/src/engine/horseDecision/oneOpponentMemory.law.test.ts` (never less over table sizes, formats, idle time and a late completion; same on every worker and in any order; the hand in flight; off is exactly before; cost).

## Grade

Replay for prediction and chips (`horse-memory-replay.ts --entry-floor <floor hands>`: an arm with the option on reads it through the live worker's own function), one live boot for the invariant and cost. Bars O1 to O6 of BARS-ONE.md.

## Off Status

- Off status: booked 2026-12-26. membug25/job/RUN-GRADE.sh.
