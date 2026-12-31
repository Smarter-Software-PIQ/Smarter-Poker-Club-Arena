# 2026-12-31: a table that only the thaw can free is not the new release's fault

The check that runs after an engine release asked for a rollback on December 29
(run 52586432081) and December 31 (run 52894426609). Both times it had seen
`stalledTableCount=1` twice in a row. Neither release was at fault.

**Cause.** When a parked tournament table's move cannot be proven, the engine
withdraws the park and tries again. The database refuses every withdrawal while
the platform is frozen, so the table is refused for the whole break, whatever
release is running. `/health` counted those minutes as failing admission. At 120
seconds, still inside the break, the table became "stalled".

The database log for both days shows the loop:

| day    | admission refused with                 | "PLATFORM_FROZEN: withdrawal refused" | freeze lifted           |
| ------ | -------------------------------------- | ------------------------------------- | ----------------------- |
| Dec 29 | `F06_MOVEMENT_ELIMINATION_UNPROVEN`    | 15 times, 19:01:25Z to 19:04:34Z      | about 19:05Z (inferred) |
| Dec 31 | `F06_MOVEMENT_UNRESOLVED_HAND_CUSTODY` | 04:01:19Z to 04:04:59Z                | 04:05:00Z               |

On December 31 the first refusal plus 120 seconds is 04:03:19Z. The first bad
sample was taken at about 04:03:27Z. The refusals stopped within a minute of the
thaw. The canary does not record which table it saw, so the match is by time.

**Change.** Frozen time no longer counts towards the 120 seconds. The reported
wait (`secsIdle`) is still the whole wait. A table already stalled before the
break stays counted through it, and one still refused 120 seconds after the thaw
is counted as before. The 10-minute page `Tournament.table_admission_failing`
is unchanged.

**What the canary no longer sees.** A table refused admission only during a break
does not fail the canary. A release that truly could not admit tables would show
up 120 seconds after the thaw, in `/health`, its gauge and its alerts, not in a
canary that ends inside the break.
