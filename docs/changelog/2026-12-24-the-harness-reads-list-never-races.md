# The list of files the accounting harnesses read no longer makes pull requests conflict

**Before.** `scripts/ci/accounting-harness-reads.json` was one sorted list of about 2,550 paths. Two pull requests that each added a migration of the same day to an accounting harness changed neighbouring lines, so whichever merged second conflicted. On 2026-12-24 that cost two migration windows (#14259 in the morning, #14239 at 4:10 PM).

**Now.** `scripts/ci/accounting-harness-reads.d` holds the same paths, one to a line, in 256 files. A path lives in the file named by the first two digits of its own hash, so neighbours in name are not neighbours in the list. The command is the same: `node scripts/ci/accounting-harness-reads.mjs --write`. It still must equal what the harnesses read, and it admits exactly what it admitted.

**Why it is still committed.** The CI job that decides what runs checks out `scripts/` and `.github/` only. Worked out there, every `supabase/` and `tests/` input would be missing and the accounting proofs would be skipped without a word.

**If your branch still changes the old file.** Merge main, delete the old file, run the command.
