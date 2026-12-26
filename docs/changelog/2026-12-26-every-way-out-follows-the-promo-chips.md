# Every Way Out Follows The Promo Chips

Migration `20261226044400`, law `tests/a-deposit-keeps-the-promo-rules.law.test.ts`.

**What was wrong.** From December 28 a deposit no longer switches the promo rules off, but only the cashout form knew that. The side door guard and the notices (`20261226023818`) landed the same night and still asked whether the account had deposited. A depositor could move unlocked promo money to his own agent wallet with no owner, no 15th and no 10x limit, and his notice said "You Can Ask For Your Cashout Now".

**Why it broke.** Two changes were written side by side, each against the rules live at the time. Neither replaced the other's functions, so no merge conflict or fingerprint check could see it.

**What stops it now.** Both ask the same functions the form asks. The law installs the two changes in production's order and plays each way out. Chips that leave by a side door use up the 10x limit.

A player's own chips, and what he wins with them, still leave by any door. Before December 28 nothing changes.
