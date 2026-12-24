# A database change runs the engine tests that read it

Law: `tests/a-database-change-runs-the-engine-tests-that-read-it.law.test.ts`.

**Measured on the last 120 merged pull requests.** 83 ran all eight Server Engine shards, about 170 machine minutes each time. 52 of them changed no file under `server/`: 38 were a migration without engine code, the rest a workflow, a harness or evidence. On half of all 120, Server Engine was the last required check to finish.

**Cause.** The classifier has one flag, `server`, for two suites. The PostgreSQL accounting job executes migrations and `scripts/ci` harnesses, so nearly any database change must admit it, and each harness added since October was added to that flag. The engine shards came along every time, although an engine test can only notice such a file by opening it.

**Now.** `changes` also publishes `engine`: true for anything under `server/`, the packages, the compiler and vitest settings, `ci.yml` and the classifier, and for a diff that could not be read. When it is false and `server` is true, `server_repository_readers` runs the engine tests that read files outside `server/` on two machines, with the PostgreSQL drivers of shard 2. Accounting is unchanged.

**How the set stays right.** It is derived from each test file, not listed: 517 of 3,208 files. A test is in it when it, or a helper it imports, names a path outside `server/`, starts a program, or imports something from outside. Every full run watches each file read, and a test that opens the repository without being in the set fails with the one comment to add, `@reads-repository`.

`Server Engine (typecheck + tests)` keeps its name. It passes on skipped shards only when the diff was read, says nothing under `server/` changed, and those tests passed.
