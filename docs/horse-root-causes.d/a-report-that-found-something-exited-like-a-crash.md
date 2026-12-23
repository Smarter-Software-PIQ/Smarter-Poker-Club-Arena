---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/unit/aReportExitSaysWhatTheReportFound.test.ts,
    tests/unit/horseExploitAlarmAndOptionGuard.test.ts,
    tests/unit/horseOptionGuardV2.test.ts,
    tests/unit/horseExploitAlarmPricesFolds.test.ts,
  ]
---

### A report that found something exited like a crash (PLO lead-24 worker harden24, 2026-12-20)

- Symptom: the lane's daily read-only chain of Dec 20 1:25 PM logged "exit 1" for `horse-option-guard.mjs` and `horse-exploit-report.mjs --by person` while both had written complete reports; the lead recorded "tools exit 1 but wrote full reports" and had to read each report to know whether anything had failed.
- Why: both tools exit 1 when the report finds something (the guard: an option is WATCH or ROLLBACK; the alarm: a person's window is flagged). Exit 1 is also what Node gives a script that dies of an uncaught error, so the code could not tell "found something" from "crashed". Reproduced 2026-12-20 8:30 PM on main: the alarm exits 1 with flagged windows (UNCONFIRMED) in a complete report; the guard exited 1 at 1:25 PM because `lightningVpipFloorLimpOnly` was WATCH (n 2). The same 1:25 PM chain also logged exit 1 for `person-vs-horse-results.mjs`, whose code returns 0 without `--gate`; three reruns on the same code (Node 24.15 and 26.3) exit 0: not reproduced.
- Fix: `scripts/ops/ops-report-exit-codes.mjs`, one meaning per code for the non-gate reports: 0 written, nothing flagged; 10 written, flags to watch (guard WATCH; an UNCONFIRMED window); 11 written, says act (guard ROLLBACK-FLAG / ROLLBACK-CANDIDATE; a CONFIRMED window); 12 written but incomplete (a window's folds could not be priced); 14 written, too few rows to judge; 64 / 70 / 76 no report. None is a code Node or the shell gives by itself. `--gate` runs keep their 0 / 1 / 2, which the nightly audit reads.
- Guard: `aReportExitSaysWhatTheReportFound` (codes distinct, none a Node or shell code, precedence act > incomplete > flags > clean) and the CLI tests that now pin 10 and 11 on real fixtures (they asserted 1 before, so they fail on the old code).
- Gap (open): `horse-option-shadow-watch.mjs` still exits 1 for a non-CLEAN verdict and 3 for UNKNOWN; not changed here.
