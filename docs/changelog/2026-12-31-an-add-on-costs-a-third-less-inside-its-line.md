# An add-on costs a third less inside its line (2026-12-31)

An event's add-ons are made one at a time while every table waits. Since December 25 every Horse that orders one gets it,
but the Nightly 35K ran 1 second past its 60-second break on December 29 and 23 seconds past on December 30, at about
87 ms a purchase.

Two parts of a purchase bought nothing:

- **The promo lock.** It read one account's grants through a JSON list, which Postgres plans as a hundred accounts. It
  now asks by account. The same grants are locked, and a busy one is still refused at once. Table buy-ins and cash-outs
  use the same lock.
- **The prize pool.** Every purchase rewrote the event's row, and every rewrite ran all of its guards. A batch now adds
  the pool up and writes it once, in the same transaction. A refused purchase takes its own part back out.

On a local copy of production's functions, 270 purchases went from 40 ms to 26 ms each, and every wallet, stack, ledger
row, escrow balance, promo balance and prize pool came out the same.

Not claimed: the time saved in production. The next Nightly 35K measures it.

Proof: `scripts/ci/test-an-add-on-pass-books-its-pool-once-postgres.py`.
