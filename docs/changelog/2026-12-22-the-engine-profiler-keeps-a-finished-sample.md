# The Engine Profiler Keeps A Finished Sample (2026-12-22)

Run 51243982480 sampled production for thirty seconds, closed the inspector at
04:11:45 UTC, then asked `/health` once with a five second limit to confirm the
engine was the same one. No answer came in time, so the finished sample was
thrown away and the reason printed was `unclassified_failure`.

`/health` is now asked at most three times, six seconds each, and a silence is
named `health_no_answer`. An answer from the wrong engine still refuses at once.
