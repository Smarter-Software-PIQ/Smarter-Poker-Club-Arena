# tests/a-push-holding-the-clone-lock-never-waits-for-a-slot.law.test.ts

A push that holds the clone push lock is admitted to the heavy-job queue at once (one such admission at a time), so a lock holder can never wait for a slot held by pushes waiting for its lock (the 2026-12-17 cycle between a lock-first push and slot-first pushes from older checkouts); agent-push asks for that admission only after its own wait-acquire succeeded and never inherits it; and a push-lock waiter past the stale-hold bound names the holder, its pid and how long it has held the lock, taking nothing.
