# The Rabbit Hunt Proof Survives The First Hour Of A Month

`tests/fixtures/rabbit-hunt-enhancements/assertions.sql` wrote its charge receipts at `now() - interval '1 hour'` and its allowance usage row for the current UTC month. The correction releases the allowance of the month the charge was made in, so in the first hour of every UTC month the receipt fell in last month, no usage row matched, and the service correction answered `no_monthly_usage_to_release`.

Seen 2027-01-01 00:31 UTC: `Accounting transactions (PostgreSQL 17) shard 2/10` failed on pull request 15559 (run 53061552191), which does not touch Rabbit Hunt. Every pull request whose accounting shard 2 ran in that hour would have failed the same way.

The receipts are now written an hour ago but never before the current UTC month began. The function is unchanged: binding a release to the month of the charge is correct. Reproduced and proved with `scripts/ci/test-rabbit-hunt-enhancements.sh` at 00:33 UTC on the first of the month: the original fixture fails, the corrected one passes.
