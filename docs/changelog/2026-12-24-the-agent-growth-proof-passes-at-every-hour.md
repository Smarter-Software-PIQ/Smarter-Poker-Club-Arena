# The agent growth proof passes at every hour

`test-agent-approval-and-club-growth.py` failed on every run between 00:00 and
01:00 UTC (6 to 7 PM CST), which stopped engine pull requests in shard 8 of the
accounting harnesses (first seen on #14353). It approves an agent "25 hours
ago"; in the first hour of a day that is two dates back, so rake dated two days
ago, meant to be from before the approval, was counted after it.

That row is now three days back. Test data only; the product function is right.
