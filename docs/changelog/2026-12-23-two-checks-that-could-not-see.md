# Two Checks That Could Not See (2026-12-23)

Both were found while fixing the engine's 21:00 slowness. Neither has cost a
player anything; each was a guard that looked armed and was not.

**The option trial's refusal list.** `ownPublicHistoryIsAsOfItsRead` is read on
the main thread, which never sees a trial, so it can never be in one. It was on
neither list. The law that compares the lists with the readers looks for
`).<name>`, and in `ownPublicHistoryAsOfReadGate` a line break sits before the
dot. Both lists now carry the name (migration 20261223065841) and the law
matches across a line break. No trial has ever existed.

**The native fault tool's process check.** Like the CPU profiler's (#14076), it
admitted only `node dist/index.js` and the engine image starts Node with three
flags, so every production observation would have been refused. It now admits
exactly `server/Dockerfile`'s `CMD`, its two fixture images use the same line,
and a test reads the Dockerfile.

## The migration was stale when it merged (2026-12-23, 07:10 Chicago)

`20261223065841` merged carrying the list as it was the day before. Overnight `20261222185536` had added
`horseHoldsOneMemoryOfAnOpponent`, so the live function no longer matched the file's `@replaces-md5` and the installer
refused it. Nothing in production changed: the other option stayed on the list. The refusal also stopped the drain for
migrations merged after it. "Laws pass on the merge with current main" had named the conflict before the merge, but
auto-merge was armed and that status is not a required check. The file, never installed, is corrected in place: it
replaces the live function and carries all 32 names, the same as the engine's list.
