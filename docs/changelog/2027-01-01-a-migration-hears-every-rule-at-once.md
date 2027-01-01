# A Migration Hears Every Rule At Once

**Seen.** From December 31, 8:00 AM to January 1, 10:00 AM Central, `a-migration-proves-its-functions-before-commit` failed on 10 branches (13 runs) and `a-patched-function-declares-its-post-image` on 8 branches (9 runs). Several other migration rules failed on 2 to 4 branches each. Chance had nothing to do with it: the files broke the rules.

**Cause.** These rules read nothing but the migration. They ran before a push until December 27, when tests left the push hook. After that only the client test shards ran them, about nine minutes and fifty machines into the full batch. A draft runs no shards, so its author was told nothing. The quick check that did read new migrations also stopped at its first refusal, so a file with three faults took three pushes.

**Now.** `check-new-migration-law-invariants.mjs --house-rules` runs all of them in the first check every pull request gets, draft or not, and prints every reason in one answer. A new migration file carries the command for its author. Nothing was added to the push hook, and the shards still run the same tests.

**Kept that way by** `tests/a-migration-hears-every-rule-at-once.law.test.ts`.
