# The API pool is renewed in prime time too

**What happened.** On December 26 at 9:31 PM Chicago the whole database stood still for 37 seconds with 1.2 GB of 33 GB
available. `2026-12-26-a-dedicated-connection-retires.md` blamed the engine's own connections. They added to it. They
were not the cause.

**Cause.** PostgREST's 40 connections grow by about 20 MB a minute each, so job `postgrest-pool-renew-10m` renews them
every ten minutes (20261004004616, after four outages on October 3). Prime Time Phase 7 (20261224043000) switched that
off from 7:45 to 10:30 PM, to spare hands the short slowdown after a renewal. PostgREST's log shows none from 8:18 to
10:11 PM on December 26. Lowest memory available in those hours: 4.3 GB or more every evening from December 13 to 24, 2.9
on December 25, 0.9 on December 26.

**Fix.** 20261227194152 takes the exception out. The slowdown it avoided is nearly gone, because hand starts, hand saves
and purchases left this pool on December 26: since then 0.30% of tournament hands start late in five-minute windows with
a renewal and 0.14% in the others (cash 0.45% and 0.47%).

**Proof.** `scripts/ci/test-the-api-pool-is-renewed-in-prime-time.py` runs the old and the new body at noon and at 21:00.
Law: `tests/the-api-pool-is-renewed-in-prime-time.law.test.ts`.
