# A push runs the tests its change needs, and a cold drive does not fail them

**Seen.** An engine or database push held the Mac's one push lock for up to twelve minutes while the required hosted checks ran the same tests on the same commit. The first push from a new worktree also failed 30 second limits on tests that pass everywhere else.

**Measured (the last 34 engine or database merges).** The old selection picked 3,650 test files; four merges that also touched one workflow picked 629, 650, 671 and 674. The new one picks about 1,400, and 60 to 112 for those four. One engine file that 190 tests reach cost 202 seconds. On a cold drive one test spent 57 seconds opening 2,309 migration files, up to 25 ms each.

**Why.** The full selection searched the test tree for each changed file's name and, for any workflow, for the words `.github/workflows`. And over thirty test files open thousands of migrations one by one inside their own time limit.

**Fix.**

- A file name that more than 60 tests say, and the workflow directory, are left to the required hosted Client Unit Tests job, only when its own classifier says it will run. The six workflow censuses still run here. Node contracts (`*.test.mjs`), which that job does not run, keep every name.
- An engine file that more than 100 server tests reach (it was 300) is left to the hosted Server Engine shards, on the same condition.
- A local test run whose tests read migrations reads them all once, sixteen at a time, before the first test's clock starts. No limit was raised.

**What did not change.** Every static guard, the type checks, the changed tests, the source contracts and the migration censuses still run here. A push the hosted jobs would skip (`scripts/ci` alone, for one) keeps the full selection. No hosted job was added, so no minutes were.
