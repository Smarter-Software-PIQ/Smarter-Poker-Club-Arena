# tests/low-chips-reads-one-person-at-a-time.law.test.ts

`fn_low_chips_candidates` reads the ledger, seats, tournament entries and chip transfers only by one person's id, never as whole tables, so its cost follows the list and not the platform's history.
