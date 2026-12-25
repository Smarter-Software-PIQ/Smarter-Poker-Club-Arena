# A manual read gives way sooner in the evening (2026-12-25)

The guard of December 24 ended a direct read of the hand history after 20 seconds, only on a starved disk. Two reads
seen during a stall at 1:10 PM that day had run 14 and 17 seconds and passed under it. In the evening of December 23
(7:45 to 10:30 PM Chicago) production logged 39 direct statements of 10 seconds or more. At least 17 read a large hand
relation, for up to 97 seconds, and some of those relations were not guarded.

**Why it could happen.** The limit was set from reads of 25 to 218 seconds, the list of relations from one incident,
and the disk is measured every five minutes, so most of an evening's reads end before a reading can show them.

**Now** (same function, same job): a statement that names one of seven large hand relations gets 5 seconds, always
from 7:45 to 10:30 PM Chicago and at any hour on a starved disk. The guard looks every ten seconds, so such a read
ends 5 to 15 seconds after it started. The record now holds the reason and the time to try again.

A session that holds any lock stronger than a read, a statement that starts with a writing verb, the migration
installers and a schema dump are now left alone explicitly. The first rule could have cancelled a schema dump: `pg_dump`
keeps a read lock on every table while it reads the catalog.

**Not covered:** `COPY` exports (the Backup uses the same form), and a statement that names the relation only after
its first 1,024 characters, which is all the database shows of it. Both keep the previous rule: `COPY` none, the long
statement 20 seconds on a starved disk.

How to read production by hand: `docs/runbooks/reading-production-by-hand.md`.
