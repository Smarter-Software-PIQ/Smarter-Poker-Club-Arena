# A Crumb Never Holds Up An Expiry Warning

Migration `20261226044347`, law `tests/promo-notices-match-the-cashier.law.test.ts`.

| What was wrong                                                                                                                              | Why it broke                                                                           | What stops it now                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Players with under one chip, or warned today, kept a place in every run of expiry warnings; 100 of them would have stopped everybody else's | The list was cut to 100 first and filtered after, and a skipped player is never marked | The list is filtered, then cut. The law puts four such players in front of one who is due and gives the run one place |
| "You Got 1 Free Chips"                                                                                                                      | One wording for every amount                                                           | The words follow the amount, and the law reads them for 1 and 1.5                                                     |
| A warning rang phones at 5:50 and 7:50 AM                                                                                                   | It went out the moment a promo crossed 7 days, 48 hours or 24 hours                    | It waits for 9 AM to 8 PM Central, unless the promo ends within 14 hours; the law plays both at night                 |

Nobody missed a warning: 23 of 244 players hold under one chip. No chips moved.
