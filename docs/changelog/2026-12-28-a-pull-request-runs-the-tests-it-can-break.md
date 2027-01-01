# A pull request runs the tests it can break (2026-12-28)

**What was wrong.** Nearly every pull request ran all 5,700 client tests, all 3,300 engine tests and, for any file under
`server/`, ten machines of PostgreSQL accounting proofs. `ci.yml` alone was two thirds of all machine time (91,988 of
137,500 job-minutes in 24 hours), while hundreds of jobs waited for one of about 180 machines.

**What changed.** `scripts/ci/affected-tests.mjs` reads which file each test imports, names or lists, and walks that
backwards from the change. The pull request runs those tests on as many machines as they fill. The accounting proofs
stand aside for ordinary engine code that none of them reads.

**What still runs everything.** Money, the database, sign-in, shared test setup, configuration, lockfiles, a deleted
source file, any kind of file nobody has placed, any file no test names, and any change that cannot be read. A machine
that cannot name its tests, or is given a name that is no file, is red.

**What always runs everything.** Every client test before the site is published and every engine test before an engine is
built, as before. The publisher used to skip its own run when the same files had passed on the pull request; it now does
so only when that run was a run of every client test.

Law: `tests/a-change-runs-the-tests-it-can-break.law.test.ts`.
