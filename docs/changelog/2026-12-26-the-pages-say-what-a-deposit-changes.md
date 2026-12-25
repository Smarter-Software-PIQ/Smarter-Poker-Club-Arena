# The Pages Say What A Deposit Changes

2026-12-26. Screens for migrations `20261225162013` and `20261225175741`. No database change.

- Terms and Promotion Rules of December 26, 2026 (revision `2026-12-26-0ba5624a4e7db772`): the promo rules stay on after a deposit, the 10x limit ends at 100 deposited, and sent promo chips go back after 7 days without play.
- How Promo Chips Work answers three more questions in plain words.
- The cashout page shows how much of a request is the player's own chips and when the rest is paid.

Merge only after both migrations are installed: the database must accept the revision before a page asks a player for it.
