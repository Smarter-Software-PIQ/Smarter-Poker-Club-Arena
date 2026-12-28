# tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts

Verified non-engine migrations merge, dispatch, and install without waiting for engine cutovers and never stale Backup Engine certificates. A name joins the list only while nothing outside the list uses it: a new caller in `server/src` or in a database function, or a trigger, fails the test.

Owner order December 27, 2026: the three hours are only for the engine cutover. A database change waits only when it alters something on `scripts/ci/engine-database-surface.json`, read from the engine's code; the test fails when the engine uses a name that is not recorded, and when JavaScript and Python disagree on any migration.
