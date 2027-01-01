# The cron roster keeps rows, not a total, and a closed club tells its owner (2026-12-31)

**Why PR 15409 could not merge.** It was green at 3:12 AM. Two other changes then added a scheduled job each, and all three edited the same total, typed in the roster header, in the roster law (a constant and a test title) and in the TODO-12 law. Any two changes that add a job conflicted this way, whatever the jobs were.

**The fix.** The total is gone. The rows are the pin: in name order, one line per job. Cron Health already compares every row with production in both directions, including a swap that leaves the total unchanged. The law refuses a total coming back.

**Also.** A club that closes itself (20261231085204) now tells its owner, once, after the close. A notice that cannot be written never undoes the close.
