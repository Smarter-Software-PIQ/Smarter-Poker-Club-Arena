# A Deposit Keeps The Promo Rules

Dan, 2026-12-25: keep the promo rules on after a deposit, and end the 10x limit once a player has deposited 100.

**Before.** 25 chips deposited switched off the stake and entry limits, the 10x limit, owner approval, the 15th and the idle expiry. A promo run up to 1,000 could leave in a day.

**Root cause.** Every rule asked one question about the account, "has he deposited?", instead of asking which chips were moving.

**Now, from December 27, 2026 (the day the December 26 Terms name).** Each rule follows the promo chips and what was won with them.

| Rule               | A player who has deposited                                                            |
| ------------------ | ------------------------------------------------------------------------------------- |
| Stakes and entries | His own chips play anything. Promo chips stay at 0.25/0.50 and 50 until they unlock.  |
| 10x limit          | 10 times the promo plus his deposits. Gone at 100 deposited.                          |
| Owner and the 15th | Only when a request reaches into unlocked promo money.                                |
| Idle expiry        | Locked winnings go back after 30 idle days, counted from December 27 at the earliest. |

His own deposits are always free to cash out. Unlocks before December 27 are not counted. Checked on production before shipping: of 46 depositors with a promo, none is over the new limit.

**One check for every table payment.** Buy-ins, rebuys, top-ups and Lightning all record their payment through `fn_ca_promo_apply_original_cash_funding`, so the stake rule sits there. Its refusal starts with "Insufficient": that is the one refusal the engine answers without restarting the table.

**Order.** Migration `20261225175741`, in the same pull request, accepts the December 26 Terms before the client asks for them.
