# The 50,000-hand benchmark counts its own time (2026-12-24)

Three pull requests (#14334, #14342, #14348) were refused in one evening because the 50,000-hand Hold'em benchmark took
12.2 to 12.6 seconds against its 12-second limit. Every hand was correct. The runner had 1.48 busy processes per core, and
the wall clock also counts the time a test waits for a core.

The benchmark is now judged on the smaller of the wall clock and its own CPU time. The 12-second limit is unchanged, so a
real slowdown of the Horse code still fails.

The agent growth proof (`scripts/ci/test-agent-approval-and-club-growth.py`) also failed for every pull request between
00:00 and 01:00 UTC, because an approval 25 hours old is two dates back in that hour. Its oldest rake day is now three back.
