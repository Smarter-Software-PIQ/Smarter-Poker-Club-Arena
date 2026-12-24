# A slow stop names its step (2026-12-23)

Rehearsal run 51256224468 missed the engine's 40 s stop deadline. The step times went only to the container's stdout,
which is replaced with the container, so nobody could say which step it stood in. The `shutdown_deadline` row in
`engine_lifecycle_logs` now carries `lastFinishedStep` (step and milliseconds) in its detail. The message is unchanged:
`read-scoped-runtime-errors.py` matches it whole. The stop itself is unchanged.

Pinned by `tests/engine-lifecycle-logs-persist-without-ssh.law.test.ts`.
