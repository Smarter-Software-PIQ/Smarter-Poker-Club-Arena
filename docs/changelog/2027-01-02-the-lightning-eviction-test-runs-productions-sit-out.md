# The Lightning Eviction Test Runs Production's Sit-Out (2027-01-02)

Case (d) of `server/src/lightning/LightningEvictionEndToEndPg17.test.ts`, a sat-out seat that still owes hands and is
blinded off, failed on two unrelated pull requests within two hours and passed when run again.

**Why.** Both logs say `blind-off true failed: deadlock detected`. Saving a sit-out and the blind-off after it ran at once.
`fn_cash_session_set_blind_off` takes the table, then the seat. The test's `fn_cash_seat_sitout` took the seat, then the
table. Production has taken the table first since November 23 (20261123024034), but the script that builds this test's
database never installed that file, so it kept the body from before the fix. No wait and no clock was at fault, and
production's engine and functions are not changed here.

**A player is not left without blind-off.** The engine keeps a refused write and asks again on its next pass
(`syncLightningBlindOffToDb`, `restoreBlindOffFromSessions`).

**Now.** The script installs 20261123024034, and the test checks that body by its md5 like the others. The wait also fails
by name when the write was refused. A new case, (d2), holds the table while both arrive, in each order: it deadlocks every
time on the old database and never on the new one.

**Under load** (four busy loops on two cores): case (d) 301 times and (d2) 101 times with no deadlock.
