# The Pages Say What A Deposit Changes

2026-12-27. Screens for migrations `20261225162013` and `20261226012415`. No database change.

- Terms and Promotion Rules of December 27, 2026 (revision `2026-12-27-933ec00bf051248d`): the promo rules stay on after a deposit, the 10x limit ends at 100 deposited, and sent promo chips go back after 7 days without play.
- How Promo Chips Work answers three more questions in plain words.
- The cashout page shows how much of a request is the player's own chips and when the rest is paid.

Merge only after both migrations are installed: the database must accept the revision before a page asks a player for it.
