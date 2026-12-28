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

**Database changes.** Owner order: "ONLY FOR THE ENGINE CUT OVER ... REMOVE THE RESTRICTIONS FOR NORMAL CLUB
ARENA MERGES THAT DO NOT TOUCH THE POKER ENGINE". The rule was a list of harmless names and everything else
waited. Now a change waits only when it alters something the engine uses: a table, view or function that
`server/src` names, a function a trigger runs on a table of play, what a release compares, or the release
machinery. `scripts/ci/engine-database-surface.mjs --write` reads that list from the code. The engine release
script leaves the same changes out of its comparison, and now also recognises a copy taken between two of
them. Both programs give the same answer on all 8,245 migrations.
