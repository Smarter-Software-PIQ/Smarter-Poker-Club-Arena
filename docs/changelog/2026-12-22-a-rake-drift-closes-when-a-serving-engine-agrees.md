# A rake drift closes when a serving engine agrees

`RakeSpec.drift` (critical, alerts 462612, 462613, 462614) was filed at 16:12 UTC on 2026-12-22: #13939's migration
installs on merge, and the engine that matches it only arrives at the next cutover. At 22:00 UTC engine `2e73411e1`
sealed with the same checksum as the database, `f840f289eb710c0bf06bebf6eaabc237`, and the alert stayed open.

`rakeSpecGuard` reported an agreement only when the same process had seen the drift, and never resolved the alert. The
engine that ends a drift is always a new process, so no critical rake drift could close by itself.

The first matching comparison in any process now resolves every open `RakeSpec.drift` row. A mismatch or an unreadable
comparison never does, and a failed close is asked again on the next matching tick. Dealing is not affected.

Three tests in `server/src/services/rakeSpecGuard.test.ts` fail on the old guard and pass on this one.
