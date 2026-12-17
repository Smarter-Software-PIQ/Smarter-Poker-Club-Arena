# A Shutdown Failure Names The Owners It Kept (2026-12-17)

## Why It Broke

At 09:01:43 UTC on December 17 the Backup certification of 6c3087643f0d (#13505) failed on one fatal lifecycle row: "GameServer shutdown retained 2 process owner(s); distributed leases were not released". The forward swap had passed; the failure came when that build was stopped for the extra forward attempt. GameServer wraps each owner that does not certify its stop (equity workers, Horse decision workers, Horse execution telemetry) in its own error and prints them only to stderr. The lifecycle row kept just the outer summary, and the standby container was replaced seconds later, so which two owners failed, and why, was lost. Production logged the same row on 2026-11-23 (15 owners) and 2026-12-13 (1 owner) with the same gap.

## What Changed

`describeErrorCauses` in `server/src/services/errorReporter.ts` walks an AggregateError and `cause` chains to their leaf failures (bounded: 8 lines, 240 characters each). `scheduleFailedShutdownExit` in `server/src/index.ts` writes them into the `shutdown_failed` lifecycle row's message (`| causes: ...`) and `detail.causes`, so the certification log, the Backup refusal and the production crash watch all name the owners.

## Prevention

Test: `server/src/services/errorReporter.causes.test.ts`. The next occurrence names its cause; the defect in the owner that fails is then fixed from that evidence.
