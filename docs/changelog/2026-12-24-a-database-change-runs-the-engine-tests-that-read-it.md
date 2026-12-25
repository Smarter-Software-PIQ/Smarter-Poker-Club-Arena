# A database change runs the engine tests that read it

Law: `tests/a-database-change-runs-the-engine-tests-that-read-it.law.test.ts`.

**Measured on the last 120 merged pull requests.** 83 ran all eight Server Engine shards, about 170 machine minutes each time. 52 of them changed no file under `server/`: 38 were a migration without engine code, the rest a workflow, a harness or evidence. On half of all 120, Server Engine was the last required check to finish.

**Cause.** The classifier has one flag, `server`, for two suites. The PostgreSQL accounting job executes migrations and `scripts/ci` harnesses, so nearly any database change must admit it, and each harness added since October was added to that flag. The engine shards came along every time, although an engine test can only notice such a file by opening it.

**Now.** `changes` also publishes `engine`: true for anything under `server/`, the packages, the compiler and vitest settings, `ci.yml` and the classifier, and for a diff that could not be read. When it is false and `server` is true, `server_repository_readers` runs the engine tests that read files outside `server/` on two machines, with the PostgreSQL drivers of shard 2. Accounting is unchanged.

**How the set stays right.** It is derived from each test file, not listed: 517 of 3,208 files. A test is in it when it, or a helper it imports, names a path outside `server/`, starts a program, or imports something from outside. Every full run watches each file read, and a test that opens the repository without being in the set fails with the one comment to add, `@reads-repository`.

`Server Engine (typecheck + tests)` keeps its name. It passes on skipped shards only when the diff was read, says nothing under `server/` changed, and those tests passed.

## History without its trees

`What changed` holds up every heavy job, and it fetched the whole history with `filter: blob:none`. GitHub spends 52 to 59 seconds working out the trees of 15,000 commits for that; commits alone (`filter: tree:0`) take 2 seconds. The job asks for a merge base and one diff, and the diff fetches the two trees it needs (1.8 seconds). Production Build, the browser harness build and the 20 CSS Beat jobs ask only about ancestry, so they use it too. Compared on a real pull request, both filters give the same merge base, the same changed files, the same commit counts and the same base files. Jobs whose tests read old files keep `blob:none`.

`scripts/qualification/ci-accounting-inputs.json` was regenerated and its ten source pins restamped: in the part of `ci.yml` it projects, only the `What changed` checkout filter and its comment moved. The accounting job, its admission flags and every classification it records are byte for byte the same.

**First live run (2026-12-25).** A throwaway pull request (#14384) sent the new job once before anybody needed it. It had
the shards' commands without their `TMPDIR`, so four drivers refused to start. The job now carries the same settings and
runs the two native qualifications alone first, as shard 2 does; the law compares the settings step by step.
