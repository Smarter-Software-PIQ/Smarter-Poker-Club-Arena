# A test fails for what changed

Between December 23 and 26, 87 test runs were started again by hand, and 80 jobs passed the
second time on the same commit. An automatic retry was the plan. It is not what was built,
because a retry also hides the failure that is real. Each cause was looked up instead.

Most were already gone: empty pull request descriptions, hung downloads, and four timing
tests repaired on December 24 to 26. These were still there and are fixed here:

- The native test image downloaded a 26-line patch from `raw.githubusercontent.com`, which
  five times answered with something else. The patch is now in the repository.
- A money suite failed when the test database's own clean-up held a table that a migration
  locks without waiting. Clean-up is off in that database. It cost #14619 a run today.
- A Club Data test failed when its two minutes crossed midnight Pacific.
- A Micro Tasks test did not wait for a value, and a bet-placing test timed a busy machine.

`node scripts/ops/random-test-failures.mjs` makes the list again when asked;
`docs/ops/random-test-failures.md` holds what has been found.

Law: `tests/a-test-fails-for-what-changed.law.test.ts`.
