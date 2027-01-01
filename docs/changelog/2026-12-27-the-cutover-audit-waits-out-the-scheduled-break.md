# The post-cutover audit waits out the scheduled break

On 2026-12-27 the 01:00 CST cycle kept serving `d9a1423`. Its audit receipt (issue #11599) said OVERALL FAIL:
`maintenance.phase=last_hand (expected idle)`. The Stage run that posted the cycle finished at 00:59 CST, the
receipt starts when that run completes, and 00:59 is inside the engine's own scheduled last hand (00:58-01:00),
which runs on every cycle, keep-serving ones included. The engine was healthy; the audit read a scheduled pause as
a fault.

Now `readHealthAfterScheduledBreak` (scripts/ops/post-cutover-audit-lib.mjs) re-reads `/health` every 15 s while
the phase is `last_hand` or `counting_down`, for at most 8 minutes, and the audit judges the last reading. A break
that has not ended by then still fails, so a stuck break is still reported. The receipt job's timeout goes from 10
to 18 minutes to hold the wait. Tests: `tests/unit/theCutoverAuditWaitsOutTheScheduledBreak.test.ts`.
Reporting only; not a release-control path.
