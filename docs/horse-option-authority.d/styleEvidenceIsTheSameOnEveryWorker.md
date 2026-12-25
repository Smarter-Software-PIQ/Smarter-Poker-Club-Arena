# styleEvidenceIsTheSameOnEveryWorker: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: not graded yet (first attempt 2026-12-21: WINDOW TOO SMALL, nothing graded, nothing consumed; see Evidence). Bars written and hashed before the code (lane folder `plo-lead16-01BNteGa/onerecord23/BARS-A.md`, sha256 `3d5ab5eaaa5136bff0c4ead2ebcee0218f085cfa67fb502951d1224da97cae0d`).

Built 2026-12-18 by PLO lead-23 worker styleA23 from worker onerecord23's audit (branch `agent/plo-lead23/one-record-any-worker`). Half A of the lane's "one record on any worker" work; Half B (each Horse's own observer entry reads) is not in this option.

## Why

The style learner (`HorseMind.observeHandComplete`: postflop aggression, river size buckets, the Horse reference, and their Lightning copies) records only outside a sandbox. The completed-hand mirror learns every hand another worker owns inside a sandbox and merges stats, scoped stats, pairs and exploit rows, so a hand's style evidence reached only the worker that owns its table. The boot rebuild reads only hands with a person, so every release reset every Horse opponent's style record. Simulated from the real hands of Dec 17 with the lane's table hash (2,583,170 decision-opponent pairs): the deciding worker held 52.1% of an NLH tournament opponent's postflop evidence on 4 workers, 43.7% on 8 (NLH cash 88.5%, PLO4 91.8%, PLO5 97.2%, PLO6 100%). Root causes: `docs/horse-root-causes.d/the-mirror-never-carried-style-evidence.md`, `docs/horse-root-causes.d/the-boot-rebuild-forgets-horses.md`.

## What It Does

ONLY WHILE SWITCHED ON (lead-23 ruling 2026-12-18 on open point 3, no ungated load: with the option off a worker does exactly what main does, no added boot read, no floor learning, no floor memory or counters; `StyleEvidenceFloorArming` in `styleEvidenceFloorArming.ts` arms the floor while the live switch says `on`, the boot peeks the switch through its own holder, an arming after READY seeds then and counts `style_evidence_floor_armed_after_ready`, and until that seed finishes the decision reads the worker's own maps and counts `style_evidence_floor_read_unavailable`; switched away from `on` the floor is cleared): each worker keeps a style evidence floor (`server/src/engine/horseDecision/styleEvidenceFloor.ts`). Every completed hand of the floor is filed once, keyed by its hand key, by the owner's own learner: a hand of a table the worker owns by a second run of the learner, every other hand inside the mirror's sandbox, and at boot the rows the rebuild read (hands with a person) plus one added read of the newest 12,000 hands of the floor whoever was dealt (before READY, stopped and counted at 30 s). Counters: `style_evidence_floor_seeded`, `style_evidence_floor_seed_stopped_*`, `style_evidence_floor_learn_unavailable`, `style_evidence_floor_rows_shed`, `style_evidence_floor_mirror_lag_5_to_15s_seen`, `style_evidence_floor_mirror_lag_over_15s_seen` (counted only on decisions made with the option on), `style_evidence_floor_armed_after_ready`. The worker's own style maps are not touched.

ON: a decision's style read takes the aggression, river size bucket and Horse reference rows of the players seated at its table from the floor AS OF the decision's own time (the evidence of hands whose last action is later is taken back out of the copy the decision is handed), never from the worker's own-table maps. Same learner, classifier, 12-action and 8-opportunity floors and thresholds; nothing else in the decision changes; nothing keys on person vs Horse; no database read, await or timer on the decision path. Per-hand receipts in the decision record: `style_evidence_floor_read` (every decision made with the option on), `style_evidence_floor_differs` (a seated player's floor rows differ from the worker's own), and the mirror lag bucket `style_evidence_floor_lag_under_1s` / `_1_to_5s` / `_5_to_15s` / `_over_15s` (the largest learn-minus-last-action lag over the last 64 hands the worker learned).

Limits stated before the grade: the floor holds at most 8,192 rows a map (a shed is counted; past it workers may differ); the take-back reaches the last 2,048 hands (a decision older than that is counted `style_evidence_floor_as_of_past_journal`); the boot seed restores the newest 12,000 floor hands only.

## Evidence

Not graded. Replay-only grade (an input option cannot be evaluated by the live shadow stage). Bars (BARS-A.md): B0 flag-off 0 differences; B1 invariance law; B2 counted once; B3 as of the decision; B4 boot and memory; B5 cost; B6 chips against faithful 4-worker and 8-worker own-tables-only off arms; B7 audited sets; B8 receipts; B9 rules; D1 direction; D2 the caller is not paid more. Window: from the later of the first hand dealt after the outage that began Dec 18 4:50:41 AM Central and this pull request's head commit time; at least 2 full Central days.

Note, not a verdict (first grade attempt, lane `styleA23/job/grade.sh`, window end 2026-12-21 00:00 Chicago, run by the lane lead through the grade guard 2026-12-21 ~3:12 AM, guard CLEAN, job exit 3; `styleA23/job/runs/end-2026-12-21/verdict.txt`): WINDOW TOO SMALL. 98,583 decisions replayed over two days (0 errors, 121 refused); changed with the option on against the 4-worker option-off arm: NLH cash 8 of 23,351, NLH tournaments 0 of 25,040, PLO4 cash 0 of 20,876, PLO5 cash 0 of 4,154, PLO6 cash 0 of 20,681, PLO tournaments 0 of 4,481 (against an 8-worker arm 9 and 1); the grade needs 200 changed decisions in a game. Nothing was graded and the one grade is not consumed. What it says: making the three style records the same on every worker changes almost no decision at today's thresholds, so at about 4 changes a day the window will not reach 200 for weeks; the lane retries weekly (next 2026-12-28).

## Replay

- Replay: NOT RUN (not graded yet: the window opens after the engine deals again; replay-only grade job in the lane folder `plo-lead16-01BNteGa/styleA23/job`)

## Tests

`server/src/engine/horseDecision/styleEvidenceIsTheSameOnEveryWorker.law.test.ts`.

OFF IS MAIN (guard): `server/src/engine/horseDecision/styleEvidenceOffBoot.law.test.ts` records every database call of the `exploit_reads` boot step with the option off and requires it to equal main's step call for call (portable: the same file on origin/main writes main's own log for a byte comparison), and the floor to hold nothing; switched on, the one added read is the only addition. The runtime law requires a worker switched off to file nothing into the floor.

## Off Status

- Off status: booked 2026-12-28. styleA23/job/LAUNCH.txt, tried weekly; needs 200 changes in one game, at about 4 a day.
