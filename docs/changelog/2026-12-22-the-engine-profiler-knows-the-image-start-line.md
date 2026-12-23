# The Engine Profiler Knows The Image Start Line (2026-12-22)

`Profile Engine Main Thread` could not sample production. Its process check
accepted only `node dist/index.js`, and the engine image now starts Node with
three flags, so run 51236296034 ended with `engine_process_refused` while the
main thread was saturated (loop delay p50 about 110 ms at 21:12 Chicago).

- The check now accepts exactly the `CMD` in `server/Dockerfile`, and a test
  reads that file, so a new flag turns the test red instead of the profiler.
- The summary adds `topInclusive`: time spent under each function, counted once
  per sample. Self time alone names JSON and the garbage collector, not callers.

No engine code changes. The sample stays thirty seconds, read-only, under the
release lock. `native-fault-observation.py` holds the same old start line in its
own check and is not changed here.
