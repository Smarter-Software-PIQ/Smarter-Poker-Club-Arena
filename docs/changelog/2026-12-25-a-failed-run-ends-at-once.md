# A failed CI run ends at once

Law: `tests/a-failed-run-ends-at-once.law.test.ts`.

**Measured** over the last 300 pull request runs (December 24 and 25), 74 failed attempts:

| First job to fail                                                               | Attempts | Run went on (median) | Machine minutes after (median, max) |
| ------------------------------------------------------------------------------- | -------- | -------------------- | ----------------------------------- |
| Compilation and repository checks, client unit tests, native fixture, the build | 39       | 23 min (max 54)      | 249, 557                            |
| Engine shards, accounting shards, CSS Beat                                      | 35       | 8 min                | 8, 304                              |

## Why It Broke And How

1. **Nothing connected a failure to the rest of the run.** A run is 44 to 65 independent jobs. A job that fails turns its
   own required check red and tells no other job. GitHub refuses to re-run a failed job until the whole run has ended,
   so a missing line in the description, found after 80 seconds, cost 20 to 28 minutes before anyone could try again.
2. **`Production Build` would have ignored a cancellation.** The job that builds the client also carried the required
   name, so it ran on `always()`, and a job on `always()` runs to its end inside a cancelled run (eight minutes here).
3. **A fetch had no limit.** Run 51824541460, accounting shard 4: `git fetch` received nothing for 39 minutes. git waits
   for ever on a silent open connection, and no checkout step in `ci.yml` had a time limit, only its job (100 minutes).

## The Fix

- Seven `stop_on_*` jobs, one for each early required job (compilation, credential scan, two runtime probes, native
  fixture, client unit tests, client build). Each is skipped, with no machine, unless its job failed; then it cancels
  the run it is part of. "Re-run failed jobs" runs the failed and cancelled jobs again and keeps what passed.
- `build` runs on `!cancelled()` as "Client build, bundle and performance checks". `build_gate` carries the required name
  `Production Build`, on `always()`, and is red unless the build passed.
- `GIT_HTTP_LOW_SPEED_LIMIT=1` and `GIT_HTTP_LOW_SPEED_TIME=120`: git gives up on a transfer that has been silent for two
  minutes and `actions/checkout` asks again (it retries twice). Every checkout step is limited to 10 minutes.

Accounting and engine shard failures do not stop the run: they come last, and the other shards are often the second half
of the diagnosis.

## Hardening

1. **Red stays red.** The law runs the real scripts of the required checks: a cancelled or skipped suite is refused in
   `Production Build`, `CSS Beat E2E` and `Client Unit Tests`.
2. **Only its own run.** The law runs the cancel command against a stand-in `gh` and pins its one request; `ci.yml` may
   hold no other cancel. The write token is in jobs that check out nothing, use no action and never run for a fork
   (`aJobTokenCannotStartTrustedWork.law.test.ts` pins the same).
3. **Nothing slow may ignore a cancellation.** Any job on `always()` must be limited to five minutes.
4. **No checkout without a limit.** A new checkout step without one fails the law.
