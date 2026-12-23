# tests/a-union-ticket-is-not-a-chip-dump.law.test.ts

`fn_union_transfer_counts_as_dump` never reads a tournament ticket paid from the union promo wallet as a player sending chips to a player (20261223003952, alerts 461981 and 462553). A ticket paid from a player's or an agent's wallet, and every other transfer, is judged as before.
