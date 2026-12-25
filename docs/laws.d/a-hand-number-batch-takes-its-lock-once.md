# tests/a-hand-number-batch-takes-its-lock-once.law.test.ts

`fn_f06_allocate_hand_numbers_batch` asks `f06_allocate_number_above` once, which settles the floor and holds the global hand-number lock to COMMIT, and takes the rest of the batch with plain `nextval`; asking again in the same transaction upgrades that lock from shared to exclusive and deadlocks two tables that ask together (alert row 463447, 2026-12-24). `scripts/ci/test-hand-number-batch-lock-postgres.py` proves it under real concurrency, with the replaced body as the planted regression.
