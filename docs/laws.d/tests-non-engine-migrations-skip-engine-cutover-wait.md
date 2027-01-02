# tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts

Verified non-engine migrations merge, dispatch, and install without waiting for engine cutovers and never stale Backup Engine certificates. A name joins the list only while nothing outside the list uses it: a new caller in `server/src` or in a database function, or a trigger, fails the test.

Owner order December 27, 2026: the three hours are only for the engine cutover. A database change waits only when it alters something on `scripts/ci/engine-database-surface.json`, read from the engine's code; the test fails when the engine uses a name that is not recorded, and when JavaScript and Python disagree on any migration.

December 28, 2026: functions that run when a member, a tournament or a ledger row is saved are no longer counted as the engine's (269 names the engine never calls). Only triggers of a hand or a seat are.

December 31, 2026: a function that runs inside a hand save because another function calls it counts as the engine's (`scripts/ci/hand-save-functions.json`, read from production's catalog), and a later migration that makes a hand save call a function that is not recorded fails the test. Promotions, rewards, VIP, referrals, messages and alerts are not followed: they never wait. The text a block puts into a function it rewrites is not a command of that block, and a quoted word is release machinery only when the database has an object of that name.
