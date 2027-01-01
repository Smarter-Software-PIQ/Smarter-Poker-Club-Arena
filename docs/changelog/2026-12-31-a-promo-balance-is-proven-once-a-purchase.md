# A promo balance is proven once a purchase

Migration `20261231210010_a_promo_balance_is_proven_once_a_purchase.sql`.

Spending from a wallet that holds promo chips reads the account's play-through totals from a saved copy and proves the copy
with a signature over its grants, custody and fees. One purchase proved it four times: once before its line, and three times
in a row under the account's own lock with nothing written in between.

The settle's proof now serves the two reads that follow it. It names the transaction, the club and the player, is taken
again after an unlock is paid, and is cleared before any custody moves. The check before the line is unchanged. No amount
changes. Table buy-ins and every other spend from a promo wallet share the path.

On a copy of production's functions a 270-player add-on field went from about 3.8 to 1.9 signatures a purchase, with the same
wallets, stacks, ledger, escrow, promo custody and pool.

`scripts/ci/test-a-promo-balance-is-proven-once-a-purchase-postgres.py` runs the real functions and fails if a proof outlives
the read after it, survives an unlock or a custody move, or answers for another player, transaction or an expired copy.
