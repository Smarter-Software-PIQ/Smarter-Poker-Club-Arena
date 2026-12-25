---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/unit/horseExploitAlarmAndOptionGuard.test.ts,
    tests/the-exploit-alarm-and-option-guard-only-read.law.test.ts,
  ]
---

### Nothing Compared A Bettor's Uncontested Share With His Price, So The Dec 8-10 Over-Fold Went Unseen For Two Days

- Symptom: omahaFacingBetPriorIsPeopleMeasured was switched OFF at Dec 8 7:34:53 PM Chicago. From then until Dec 10 the top PLO5 player bet the turn and river into the Horses and took the pot uncontested far more often than his bets' price needed (24 h to Dec 10 4:14 PM: turn 184 bets, 61% vs a 46% break-even, z +4.2; river 71 bets, 66% vs 42%, z +4.3), and the Horse calls of his turn and river bets earned +92.6 +/- 19.9 bb each (n 102). It was found by hand on Dec 10, about two days later.
- Why and how it got there: every daily instrument pooled bettors. `horse-exploit-report.mjs` judged the Horses' fold rates per game x street x line x size against break-even with all bettors in one cell (`--by opponent` split person vs Horse, never one person); the daily audit had no per-person or per-option section; the scorecard is per variant and format. One person's bets were a small share of a pooled cell, so his excess never crossed a threshold. Nothing read `ca_horse_hand_receipts` against `ca_horse_style_switch_audit` either, so an option's changed decisions were not judged after a switch change.
- Fix: the per-person exploit alarm in the database (`fn_horse_person_exploit_events` / `fn_horse_person_exploit_cells`, migration 20261211040609): per person and game, his last 100 bets into Horses only and his last 24 h, uncontested share against each bet's own break-even, excess +/- SE, flagged at z > 2 with n >= 30, with the Horse calls of his bets in the cell (chips from the call on) that separate bluffing that works from value betting. The nightly audit writes it as `person_exploit_alarm`, the watchdog raises one alert per flagged day through the existing alert path, the watch status shows the section and its flag count, and `horse-exploit-report.mjs --by person` reads the same function. The option guard (`horse-option-guard.mjs`, replay layer `horse-option-guard-replay.sh`) judges every option switched ON in 14 days from its own receipts and, where needed, a replay, by the lane rule (2 SE below zero over >= 30, with and without the top person). Both only report.
- Guard: `tests/unit/horseExploitAlarmAndOptionGuard.test.ts` (the flag rule, the call reading, the guard's valuation and verdict on synthetic hands, one arithmetic for the CLI and the audit), `tests/the-exploit-alarm-and-option-guard-only-read.law.test.ts` (read-only, invoker, hashed persons, no switch write), `scripts/ci/test-person-exploit-alarm.py` (the migration on PostgreSQL 17: a known exploit flagged exactly, the audit, alert and status, a failure contained).
- Gap (open): the cheap layer cannot value a change whose OFF action is not a fold (check>bet bluffs, call>raise, raise>call) and the replay layer values only fold/call changes; an OFF-line estimate for those is not built. Receipts do not name the decision, so a hand with more matching Horse decisions than the receipt counts is left to the replay layer.
- Gap (open): the runner is not scheduled (CLAUDE.md 10.85); the lane lead schedules it.
