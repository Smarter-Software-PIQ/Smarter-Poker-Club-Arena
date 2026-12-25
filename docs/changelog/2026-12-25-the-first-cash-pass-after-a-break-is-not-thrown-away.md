# The first cash pass after a break is not thrown away (2026-12-25)

**What was wrong.** After an engine break the first pass that manages the cash
tables was cancelled at the database's 8 second limit, and everything it had
done was lost. It happened 9 times in 7 breaks between 2026-12-24 04:10Z and
2026-12-25 01:10Z. No alert could see it: the cluster rules are muted for six
minutes after a break and need ten errors.

**Cause.** `fn_cash_hourly_feeder_admissible` asks for the newest fleet
heartbeat of the last 90 seconds. The age test used `clock_timestamp()` as a
filter, which an index cannot use as a cutoff. With a recent heartbeat the read
ends at the first row. After a break there is none, so it read all 83,593.

**Fix.** Migration `20261225011619` takes the newest heartbeat first and tests
its age after. The answers are the same.

**Kept fixed by** `scripts/ci/test-the-feeder-question-reads-only-the-newest-fleet-heartbeat.py`
(PostgreSQL), its law test, and the new alert `ClusterPassLostAfterBreak`.
Evidence: `docs/production-alerts/evidence/first-cash-pass-after-a-break/`.
