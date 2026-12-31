# Two indexes nothing reads are dropped

Rebuilt from #13600.

**What happened.** Two indexes are written on every seat count change and every
cash record, and no query has read either since at least October 4: not once in
the counters kept to December 13, and not once since. Read again on December 31,
both still show zero, and `ca_club_data_pacific_cash_records_day_idx` has grown
from 34 MB to 43 MB. The other is `idx_tables_live_by_club`.

**Why it broke.** Each was added for a reader that later used a different index
(`idx_tables_club_id`, `ca_club_data_pacific_cash_records_source_idx` and
`_window_idx`). Nothing went back to remove them.

**The fix.** Migration `20261231103953` drops both in the 4:00 AM Chicago window.
It checks again at that moment and refuses if either has been read, has changed or
backs a constraint, or if the index its readers use is missing.

**What stops it returning.**
`tests/a-seat-path-index-is-dropped-only-while-still-unread.law.test.ts` pins those
refusals, the exact two names, and the list of indexes that must never be dropped
here.
