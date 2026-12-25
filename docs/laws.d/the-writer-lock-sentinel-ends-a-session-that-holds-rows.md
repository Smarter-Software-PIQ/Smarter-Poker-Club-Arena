# tests/the-writer-lock-sentinel-ends-a-session-that-holds-rows.law.test.ts

A direct postgres session that has held rows for over 15 s while a live request waits on it is ended by the writer lock sentinel, like a table holder; cron jobs and sessions no live request waits on are left alone.
