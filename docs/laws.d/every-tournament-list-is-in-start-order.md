# tests/every-tournament-list-is-in-start-order.law.test.ts

Every surface that lists tournaments sorts with `src/lib/tournamentStartOrder.ts` (owner, 2027-01-01): late registration open on top, then strictly by start time, ties by start, name, id; no buy-in, entry count or arrival order decides between two events. Today's host pins keep their own tier above it (owner 2026-10-31, 2026-12-26).
