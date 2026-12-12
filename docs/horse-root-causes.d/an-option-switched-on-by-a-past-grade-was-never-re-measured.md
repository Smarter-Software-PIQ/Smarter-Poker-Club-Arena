---
group: Process Defects Found On The Way
options: []
kind: process
guards: [horseOptionGuardV2.test.ts, the-exploit-alarm-and-option-guard-only-read.law.test.ts]
---

### An Option Switched On By A Past Grade Was Never Measured Again

- Symptom: on December 11, 2026, 77 Horse options were on. 56 of them had written no per-hand record in 28 days, and the daily option guard could not judge 13 of the 22 options switched on in the previous 14 days. Nothing said what an option that was on actually earned on fresh hands.
- Why and how it got there: an option is switched on by one grade on the hands of that week. The only later check was the option guard, which read options switched on in the last 14 days, valued a change only when the replaced action was a fold, and needed the per-hand record to point at one decision. Most options are not in the engine's per-hand record registry, and a record did not say which decision it changed. When people changed how they play (the December 4 style change), an older option's effect could move with no one looking.
- Fix (tools only, read-only, no decision code): (1) the engine's record now names its decision (`ca_horse_hand_receipt_decisions`, `docs/changelog/2026-12-11-a-receipt-names-the-decision-it-changed.md`); (2) the option guard v2 (`docs/ops/horse-option-guard-v2.md`) values every kind of change, ON minus OFF, with the off arm estimated against the opponent's own shown hands; (3) a weekly report over every option that is on (`docs/ops/horse-live-options-report.md`), whose replay path finds where each option acted from one base replay and replays only those decisions with the option off, so an option with no per-hand record is judged too.
- Guard: `tests/unit/horseOptionGuardV2.test.ts` (the valuation, the two layers, the plain-words reason when an option cannot be judged) and `tests/the-exploit-alarm-and-option-guard-only-read.law.test.ts` (every file of the guard and the report only reads).
- Gap (open): the report is run by hand until the lane lead schedules it. An option that declares no acted receipt cannot be found by the replay and is named NOT JUDGEABLE. The off-arm estimate prices one line with no further betting.
