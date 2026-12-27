# Database tests run at every hour, and reports stop waiting for an engine cutover

**Clock tests.** Tests that read the clock run again at five other moments. The 23 that start a
PostgreSQL server were left out, because its set-up never returned there. Two causes, both in
libfaketime and not in our code: a lock shared by every process of a program, and a clock that jumps
back to the real time while a program waits, so PostgreSQL's own time limits set themselves again for
hours later. The second was found by `vipEntitlement.pg.test.ts`, the first time it could run there.

`scripts/ci/moved-clock.c` replaces the library: it adds a constant distance to the time of day and
holds no lock and no state. It is built in a second by the compiler every runner has, and the step
refuses to pass when the clock did not move. History is still fetched at the real time, so a
certificate cannot look out of date.

**Database changes.** `isNonEngineMigration` and its Python twin know eleven more families: reports,
offer cards and watch jobs. Each was checked in the live catalog. The law now fails when anything
outside the list starts to use one of them.
