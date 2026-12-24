# A check that found a problem is not a silent job

Alerts 463513, 463100 and 463088.

**What happened.** Club Commander's hourly tournament check has run every hour
since 2026-12-23 06:13 UTC and reported a real problem each time: more chips
counted than issued in one event at Club JAQK. A check that finds something is
logged as `error`. `v_openclaw_job_staleness` counted only `success` as an
answer, so `OpenClawFleetLongSilence` fired critical for a job that had run 31
minutes earlier.

**Why it mattered.** Both fleet alerts ask whether any job is silent. While this
one held them up, a second job that really stopped would have announced nothing.

**Fix (migration 20261224060803).** Silence is measured from the last success or
from a later run that finished its check and reported findings (`checked` at
least 1, `problems` not empty, not `truncated`). HTTP errors, script exits,
killed runs and checks that examined nothing are still silence.

**Still reported.** The finding itself is paged by the Open Claw dispatcher.

**Known limit.** A check that finds something on every run for 30 days has no
success left to take a cadence from. If it then stops, it is judged by the
10-day rule instead of its own cadence.
