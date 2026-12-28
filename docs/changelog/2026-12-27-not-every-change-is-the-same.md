# Not every change is the same

Owner, December 27, 5:50 PM Chicago: "YOU CAN NOT TREAT EVERY SINGLE MERGE THE SAME!" He had asked for this on
November 19 ("EVEN SIMPLE CHANGES LIKE UI ARE GOING THROUGH A 7 LAYER VERIFICATIONS") and it had grown back.

**What a change waited for.** Four files that made the felt brighter ran 63 checks and 226 machine minutes. Before
that, the push itself ran a 1,827 line hook: two type checks, crawls for related tests, scans of every page and a queue
with a wait for the machine's load, from external drives that every agent on the Mac shares.

**Why it grew back.** Every fault that reached main was given a check, nobody weighed what a change waits for, and the
rule of November 19 was a paragraph with no test of its own.

**Now.**

- A push runs no tests and waits for nothing. The hook is about 190 lines and takes seconds.
- `scripts/ci/change-tier.mjs` calls a change simple (a picture, a style, words, a screen) or full (the engine, money,
  sign-in, the database, shared code, the checks). Simple runs one compile, one build, the tests that name the change or
  list its folder on one machine, and one browser machine when the table can look different.
- The Diamond 3D scenes run only when something they read changes.
- The hashes of every CI job in `tests/unit/requiredCiRunnerRecovery.test.ts` are gone: they refused every edit to
  `ci.yml` without saying what was wrong with it.
- One failing client test no longer stops the other seven machines. A change with five broken tests used to learn of them
  in five rounds.
- No merge has zero checks (owner, the same evening): every one is compiled, and every changed picture and data file is
  opened in full.
- Two checks that ran only in the hook moved to GitHub: commit messages that suppress a publish, and the house rules for
  a new migration.

**What was given up.** A simple change is not opened in all 19 browser machines before it merges; the daily run of main
still does that. A mistake a test would have caught is now found by GitHub minutes after the push, not before it.

**Guards.** `tests/a-push-runs-no-tests.law.test.ts`, `tests/not-every-change-is-the-same.law.test.ts`.
