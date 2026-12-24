# A Finished Spins Game Is Never Paid Short Unseen (2026-12-24)

Server only. Nothing a player sees changes, and nothing is paid by it.

- **Broke:** on 2026-12-23 the 24 hour rule finished a Donkey Cross round open since 2026-10-26 and paid 0.80 on a 1.00 chip game. 0.70 was topped up by hand.
- **Why:** the round was dealt under contract 4 before a game carried a 1.5x promise. The door the rule uses pays what a round was sealed for, and the owner rule owes 1.5x to any game it ends. Contracts 5 and 6 state their guarantee and contract 7 holds it by constraint, so only such an old round could fall between the two.
- **Now seen:** `fn_diamond_spins_short_payments()` lists every finished game paid under the larger of the two, top-ups counted, and the hourly Diamonds health report reads it. A short game files a critical incident within the hour, and the incident closes when the money is right.
- **Read on production before it was written:** 2,268 finished games judged, that one round found, none left once its 0.70 is counted.

Tests: `tests/sql/diamond-spins-short-payments.sql` in the accounting harness (that round and its top-up, four games of contracts 5 to 7 to the cent, open, voided and expired games, the report turning critical and back), and `tests/a-finished-spins-game-is-never-paid-short-unseen.law.test.ts`.
