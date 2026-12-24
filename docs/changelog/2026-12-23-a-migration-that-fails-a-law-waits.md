# A migration that fails a law on the merge does not get its window (2026-12-23)

**What happened.** #14120 merged at 07:10 Chicago with a list function written against the day before's main. Overnight
another migration had added a name to the same function. The installer refused the file on `@replaces-md5`, so production
did not change, but the drain stops at a refusal and `20261223102051`, merged after it, was not installed either.

**Why nothing stopped it.** "Laws pass on the merge with current main" had already said failure and named the law. It is
not a required status, and auto-merge was armed, so the window opening was enough.

**The change.** The window keeper already reads every status on the head. For a pull request that adds or changes a
migration, a `failure` there now keeps the required status `Migration merge window` red. Pending, error and no verdict do
not hold, so a slow or lost laws run cannot starve a window, and a written outage override still opens.

The stale file itself is corrected in #14152.
