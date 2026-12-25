# tests/a-bulk-history-read-gives-way-when-the-disk-is-starved.law.test.ts

While the database disk is starved, a direct session's read of `hand_history` or `ca_horse_decision_records` is cancelled after 20 seconds; players, the engine, cron jobs, sessions that have written, index builds and `COPY` are never touched, and a healthy disk cancels nothing.
