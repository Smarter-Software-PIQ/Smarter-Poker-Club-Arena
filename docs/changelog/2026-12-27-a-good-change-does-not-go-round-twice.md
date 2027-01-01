# A Good Change Does Not Go Round Twice

Three faults failed pull requests whose code was right, found by reading every failed job since December 24. What
happened, the numbers and the guards are in `docs/ops/why-publishing-was-slow-2026-12-25.md`, "Good changes that
still went round again".

- A pull request that failed only because a machine never got the code gets one more machine, once.
- A client test file that has finished can no longer fail the run through work it left behind.
- The river price test measures until its reading has settled.

No test is retried and no assertion is weaker. Tests and workflows only: nothing here reaches a player or the engine.
