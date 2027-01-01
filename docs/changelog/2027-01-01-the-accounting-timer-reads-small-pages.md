# The Accounting Timer Reads Small Pages

**Seen.** #15737 failed one test by chance. Its failed jobs were run again, and "Accounting transactions shard 1/10" then refused with `TIMING_HTTP_STATUS_502`.

**Cause.** That step asks GitHub for the jobs of its own run, a hundred at a time, to learn when it started. For some restarted runs GitHub answers that question with a 502 every time. Thirty at a time always works. So running a failed run again could not repair it: this step failed in its place.

**Now.** It reads thirty jobs a page, at most four pages, each asked once. A count that changes between pages is refused, as an incomplete answer was before. The same repair went into the list of chance failures and the hourly watch the same day (#15749).
