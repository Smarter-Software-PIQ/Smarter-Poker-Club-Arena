# Two voided Lightning winners are paid (2026-12-28)

Migration `20261228150729`. 90.00 chips.

| Hand     | When (Chicago)       | Winner        | Won    | Put in | Paid  |
| -------- | -------------------- | ------------- | ------ | ------ | ----- |
| 63585729 | December 27, 4:00 PM | sophia_mendez | 174.75 | 88.00  | 86.75 |
| 63525615 | December 26, 9:31 PM | acehighjack   | 4.25   | 1.00   | 3.25  |

Both hands were over when our own faults stopped them settling (the 4:00 PM cutover's freeze, and an engine that lost its
table), and both were voided. Each winner is credited what the hand would have added to their stack. The amount is read
from the kept result and checked in the migration against the hand's own rows. It comes from their home club's bank, under
one key per hand. What went back to the losers is not taken again.

**Hand 63516392 is owed nothing.** Its winner won 0.31 having put in 0.31. The migration checks that too.

It closes the three open `lightning_settlement` alerts. The causes are fixed separately: `20261228144703` (a finished hand
settles from its kept result) and the early fold of a seat nobody can charge.
