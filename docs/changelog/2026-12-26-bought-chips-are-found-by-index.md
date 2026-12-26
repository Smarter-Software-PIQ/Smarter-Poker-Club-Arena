# Bought Chips Are Found By Index

Migration `20261226071126`, law `tests/bought-chips-are-found-by-index.law.test.ts`.

**What was wrong.** On the night of December 25 a tournament add-on break took 59 seconds to
serve. A promo that had just been paid off asked how many chips the player ever bought, inside the
charge, and the answer took up to 6.3 seconds for a Horse. The stake limit asks the same thing when a
player holding promo chips sits down above 0.50 big blind.

**Why it broke.** `fn_ca_net_deposits` wants a few purchases and claims. No index held only those, so
it read every ledger row the player ever had: 1,129 rows and 953 disk pages for 2 purchases. The promo
tests used small wallets, where that is instant, so 20261226023818 passed them all.

**What stops it now.** Two partial indexes hold only purchases and claims. The law counts the rows
read on a wallet with 12,000 of them. 20261226052222 (#14534) had already stopped asking for Horses in
the notice; this removes the cost for every caller. No function changed and no chips moved.

## Build time

The size guard refuses an index on a table this large unless its build time is known. It is measured, not guessed: on 2026-12-15 the same applier built two larger partial indexes on `chip_ledger` in 276 s and 287 s (run 49624253924). Each build here gets 600 s. The migration declares that on its `@large-table-index-ok` line.
