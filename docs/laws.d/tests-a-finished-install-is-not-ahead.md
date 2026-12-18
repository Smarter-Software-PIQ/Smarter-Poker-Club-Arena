# tests/a-finished-install-is-not-ahead.law.test.ts

An Apply Merged Migration run holds the install queue only while its own install job is going. Its Backup wakeup and refusal report need a runner of their own but send no SQL, so they never make the next file wait or be refused; an answer that cannot be read is never taken as finished. Found 2026-12-17, when 33 files stood behind jobs that install nothing.
