# Why each promo rule broke, and what holds it now (2026-12-24)

| What broke                                    | How it broke                                                                                                                               | What makes it impossible now                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Fees counted twice                            | The 4x bill was read from open promos only. Paying it closed them, so the bill shrank while the fees stayed. Its tests had one promo each. | The database refuses an unlock whose fees were already spent (`ca_promo_unlock_is_paid_for`), whoever writes it.                  |
| An unlock could be written by any function    | Three writers each updated the promo directly.                                                                                             | One writer, `fn_ca_promo_unlock_paid`. Two triggers refuse an unlock with no receipt.                                             |
| Fees counted before they were final           | An entry fee counted at registration and could be refunded.                                                                                | Fees count from `tournaments.started_at`. Unregistering after the start is already refused.                                       |
| One chip made a depositor                     | "Has any deposit row", which a take-back or an own transfer also satisfied.                                                                | An amount, `fn_ca_net_deposits`, against one number in `ca_promo_only_policy`.                                                    |
| The stakes limit could be walked around       | It read the wallet; chips on a table are not in it.                                                                                        | It reads every place promo can be in play.                                                                                        |
| Crumbs, and a promo per 0.20 prize            | Only a promo at exactly zero closed, and every ledger row opened its own.                                                                  | One chip or less of a mostly lost promo returns; small game prizes share a day's promo.                                           |
| Staff card and app disagreed with the server  | Each kept its own copy of the rule in words.                                                                                               | The card reads the server's figures; the words are pinned with the Terms fingerprint.                                             |
| Terms locked players out for four hours       | The app asked for a revision the database did not know.                                                                                    | The database holds an ordered list and takes the next revision before the app ships.                                              |
| Nobody told a player what a deposit does      | No notice existed for bought chips.                                                                                                        | Sent in the same transaction as the chips; a bad notice never fails the send, and a passing lock conflict retries the send whole. |
| A new player was told the phone pays no chips | The offer changed in the database; the first screen a new player sees was never updated.                                                   | A World Hub law renders that screen for a December signup and fails if it does not name the 25 chips.                             |
| A hand-sent 25 could be paid again            | The bonus read only its own payments.                                                                                                      | The bonus reads the owner's send first and records it on the player's award.                                                      |
| The sweep checked nobody                      | Its time limit started before it built its list, and the list outgrew it.                                                                  | The limit starts at the first player; the law makes the list slower than the limit.                                               |
| Two postal addresses in emails                | Each file typed its own.                                                                                                                   | One file holds it; a law fails on any other.                                                                                      |

The promo rows are cases in `tests/promo-unlock-rules.law.test.ts`, played through production's own
functions, plus random players checked after every run.

## Numbers to beat (2026-12-24, real players)

|                                                      | Now                                        |
| ---------------------------------------------------- | ------------------------------------------ |
| Deposited after getting promo                        | 20 of 276                                  |
| Promo-only players (10+ chips) who paid the whole 4x | 0 of 191, median 1.20 in fees of about 124 |
| Busted and never deposited                           | 47 of 56                                   |
| Got 10+ promo and never bought in                    | 59                                         |
| Holding promo, idle 7 days or more                   | 19 players, 613.44 chips                   |

Read them again on 2027-01-23.
