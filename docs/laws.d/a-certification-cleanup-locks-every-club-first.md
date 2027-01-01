# tests/a-certification-cleanup-locks-every-club-first.law.test.ts

Alert 466773, 2026-12-31: removing a test account deadlocked with a player joining a club in the same union, and the joiner lost. `cleanup_reserved_certification_account` takes the member-list lock of every club the account is in, in club order, before it writes anything. Two real sessions prove it.
