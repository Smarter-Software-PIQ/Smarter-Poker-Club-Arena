# server/src/testing/aStartedProgramGetsTheWaitBudget.law.test.ts

A server test that starts a program (`spawnSync`, `execFileSync`, `execSync`) gives it at least 15 seconds, normally `WAIT_BUDGET_MS`. On 2026-12-24 "Server Engine shard 4/8" failed on PR #14344, which changes no server code, because starting `node --import tsx` took 5,070 ms against a 5,000 ms limit on a busy runner. The limit exists to stop a hang, not to time the runner. The law reads every test file under `server/src`; a limit passed through a variable or an asynchronous `spawn` is outside it.
