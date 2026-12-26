# tests/a-bulk-history-read-gives-way-when-the-disk-is-starved.law.test.ts

While the database disk is starved, and always from 7:45 to 10:30 PM Chicago, a direct session's statement that names one of seven large hand relations is cancelled after 5 seconds, with the reason and the time to try again in its record. A read of `hand_history` or `ca_horse_decision_records` that does not name it gets 20 seconds, on a starved disk only. Players, the engine, cron jobs, writers, migrations, index builds and `COPY` are never touched, and outside the evening a healthy disk cancels nothing.
