# A merge leaves room for its own install (2027-01-01)

#15748 merged at 1:24:44 PM Chicago, inside the merge window, and added engine
migration 20270101174559. The job that installs it got a machine at 1:32:04 PM.
Installs had been held since 1:30 PM for the 4:00 PM cutover, so the file waited
until 4:10 PM. Every commit after it also held the file, and a build that holds
an uninstalled engine migration cannot be certified. The stuck-knockout fix
(#15768) merged at 1:39 PM and lost the 4:00 PM cycle for that reason alone.

**Cause.** The window closed 3 minutes before installs are held. That covers a
merge in flight, not the wait for a machine.

**Fix.** `MERGE_IN_FLIGHT_MARGIN_MINUTES` is 8. Measured machine waits for that
job, 199 runs from 6:51 PM December 31 to 1:39 PM January 1: median 18 s, p90
171, p95 274, p99 390, longest 437. Three minutes covers 181 of 199, five 191,
seven 198, eight all of them, with about 30 s of checkout on top.

**Cost.** The same window holds release-control changes, so both kinds now merge
10 to 22 minutes after a cycle (was 27) and 4:15 to 4:22 AM (was 4:27).
Changes that do not touch the engine are not held and are unaffected.

**Said aloud.** When an install is held, the merged pull request and the engine
cutover log (#11599) now say that no engine build holding the file can be
certified until it installs. The dispatcher gained `issues: write` for that one
comment.
