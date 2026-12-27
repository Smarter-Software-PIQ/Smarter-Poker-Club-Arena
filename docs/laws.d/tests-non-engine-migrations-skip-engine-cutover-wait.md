# tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts

Verified non-engine migrations merge, dispatch, and install without waiting for engine cutovers and never stale Backup Engine certificates. A name joins the list only while nothing outside the list uses it: a new caller in `server/src` or in a database function, or a trigger, fails the test.
