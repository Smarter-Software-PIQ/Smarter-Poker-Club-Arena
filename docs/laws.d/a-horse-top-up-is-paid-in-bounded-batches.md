# tests/a-horse-top-up-is-paid-in-bounded-batches.law.test.ts

2026-12-24: `fn_seed_horses_to_floor` records what each Horse is owed and moves no chip itself; `smarter_private.fn_horse_top_up_batch` (`20261224172057`) pays at most 50 Horses and 75,000 chips in one transaction and at most 900,000 chips an hour across every club, below the money tripwire's alert line, and rolls back unless the bank and the Horses balance.
