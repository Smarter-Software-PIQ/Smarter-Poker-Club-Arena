# A hand number batch takes its lock once (2026-12-24, alert row 463447)

At 02:01 and 03:01 UTC on December 24, just after the hourly tournament break,
18 requests for hand numbers ended in "deadlock detected". Each refused table
got no hand from that request. They were the only deadlocks in the database in
24 hours, and 18 of the 319 batch requests since 02:00.

`fn_f06_allocate_hand_numbers_batch` (20261223151500, first used by the engine
at about 22:05 UTC on December 23) asked the single allocator for each of its 32
numbers and raised the floor by one each time. The first ask took the global
hand-number lock shared. The second always found the sequence one below the new
floor, so it asked for the same lock exclusive while still holding it shared.
Two tables doing that together wait on each other until Postgres refuses one.

Migration `20261224030917` settles the floor once and takes the other 31 numbers
with plain `nextval` under the lock already held. The single allocator is
unchanged, and the engine needs no release.

Proof: `scripts/ci/test-hand-number-batch-lock-postgres.py` runs 16 batches at a
time beside single asks that move the sequence. The replaced body deadlocks;
the new one completes every call with no repeated number.

Pinned by `tests/a-hand-number-batch-takes-its-lock-once.law.test.ts`.
