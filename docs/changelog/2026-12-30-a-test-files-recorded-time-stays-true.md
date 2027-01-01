# A test file that outgrew its recorded time is named

Lane: ci-and-agent-tooling. Incident: stale-test-durations.

## What Was Slow Or Wrong

Test files are placed on machines by a recorded time. One recorded at 349 s took 848 s and made its machine 26 minutes
long (#15220). Compared with three green runs of main on December 30, 22 engine files took over twice their recorded
time, ten of them never recorded at all. Dealt with true times, the longest of the 14 machines carries 11.4 minutes
instead of 13.8 (a model over the same files, not a hosted run).

## Why It Broke

The table is refreshed by hand and nothing compared it with reality. The refresh was also unsafe: it replaced the table
with what the runs printed, so it gave a file split since then its old time, dropped the readers a Horse switch
requires a time for, and replaced the summed time of the law that starts them. Each refresh needed repair, so it was
put off.

## What Changed

- `A red main is paged` already runs when a scheduled run of `ci.yml` ends. A third job there compares that run's times
  with the engine and client tables, and keeps one issue ("Recorded test times are out of date") that names each file
  and the command to run. No timer, no page, no gate. It closes itself.
- The refresh takes no arguments: it finds the newest three green runs itself, keeps what they cannot know and computes
  the readers' sum.

The table itself is not refreshed here. Its true time for `aTurnCallAgainstAnAllInIsFinalIsFast` is 188 s, over the
180 s a file that runs alone may take, so that Horse law has to be split first.

## What Stops It Coming Back

`tests/a-test-files-recorded-time-stays-true.law.test.ts`.
