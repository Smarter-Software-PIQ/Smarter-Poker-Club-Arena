# tests/a-seat-door-never-keeps-its-own-copy-of-a-rule.law.test.ts

The rebuy seat reads `fn_ca_tournament_chip_supply` and keeps no count of its own, and the seat-move guard asks `fn_ca_promo_locked_at`, so a rule taught to one function is never missing from a copy.
