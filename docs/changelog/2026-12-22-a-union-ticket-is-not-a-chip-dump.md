# A ticket the union paid for is not a chip dump

Alerts 461981 and 462553 said one player had dumped 35.00 chips on another. It was the Kings Club offer's tournament
ticket of 2026-12-21, paid from the union promo wallet. The ledger names the platform's own account as the sender.

Migration `20261223003952` leaves such a ticket out of `fn_union_transfer_counts_as_dump`. A ticket paid from a
player's or an agent's wallet is judged as before. The hourly check closes both warnings itself on its next run.

**Still open.** `fn_union_integrity_sweep` can still name a person and a Horse as a co-seating pair (once in 45 days,
alert 376845; it blocks nobody). Owner, 2026-12-22: "there can never be collusion if its against a horse". The change
is one join. It cannot be installed yet: a change to the sweep must run the whole sweep before COMMIT, one run took
29.5 s on 2026-12-22, and an ordinary install has 12 s. The sweep has to get faster first.
