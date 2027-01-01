# 2027-01-01: one unanswered workflow never hides the others

**Seen.** From 05:19Z the hourly Production Integrity Audit said "could not tell" about main (alert 467002), with every other workflow readable.

**Cause.** The reader stopped at the first workflow with runs on main but no verdict. That time it was a merge-queue listener with three skipped runs. #15639 has since set aside runs that answered another branch's queue. The reader still stopped at the first workflow without an answer, whatever the reason, and named no red one.

**Fix.** A workflow without a verdict is returned by name. The audit still ends "could not tell", exit 3, and is never green, but red workflows are read and reported first. What counts as a verdict is unchanged: a workflow that only skips is still unanswered.
