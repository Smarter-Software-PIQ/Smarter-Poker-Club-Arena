# sentinel-row-holders (alerts 463186 to 463190)

**What happened.** On 2026-12-23 a direct database session (management API, pid 203314) opened a one-off
payment at 14:03:21Z and then ran a slow `chip_ledger` count in the same transaction. Its own 120 s limit
cancelled it at 14:05:21Z. Until then it held club and union wallet rows, so satellite `b7b80771` could not
pay its qualifiers and dealt no hand from 14:03:39Z. It completed at 14:05:18Z. Source: `postgres_logs`,
14:03:20Z to 14:05:40Z.

**Why nothing stopped it.** `fn_ca_writer_lock_sentinel` ran every five seconds but reads only table locks.
A row lock is held through the holder's transaction id, so it never saw this session.

**Checked again on 2026-12-24, about 12:10Z**

- Production's sentinel is still the body this migration replaces
  (`md5(pg_get_functiondef)` = `fca81b72b4cb719438d397171c0cb420`).
- `scripts/ci/test-live-guards-reach-smarter-private-postgres.py` passes on PostgreSQL 16, including the case
  that shows today's sentinel misses a session holding rows. CI runs 16 and 17.

**Related, not closed by this.** Alert 463471 (2026-12-24 04:13Z) was another payment script holding club rows
`FOR UPDATE`. #14228 refuses that lock in new migrations; a direct session does not pass through that check.
