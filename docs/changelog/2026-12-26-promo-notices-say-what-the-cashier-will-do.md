# Promo Notices Say What The Cashier Will Do

Found while going back through the whole promo system on December 25, 2026. Migration
`20261226023818`, law `tests/promo-notices-match-the-cashier.law.test.ts`.

| What was wrong                                                                           | Why it broke                                                                 | What stops it now                                                                                       |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| "Can Be Cashed Out Now" went to players whose first cashout was days away                | The notice knew one of the cashier's five rules                              | One function answers what the cashier says next; every notice ends with it, and the law plays each rule |
| An agent could move free chips to his own agent wallet, or into a ticket, before 14 days | The wait lived on the cashout form, not where chips leave                    | The guard sits on the ledger, so every door meets it; bought chips are never held                       |
| 21 promos were closed as spent while their chips were in a tournament                    | The sweep compared a status in lower case that production writes in capitals | It reads where the chips are, not a status                                                              |
| One player was owed 321 expiry warnings for one day                                      | A warning per promo                                                          | One a day for each player and club, none under one chip                                                 |
| The owner report counted a promo by its size, not by what was freed                      | Written before promos could close partly freed                               | It reads the receipts                                                                                   |
| The 2x bar carried the 4x inside it                                                      | One figure for two bills                                                     | The 2x is also reported alone                                                                           |

No chips moved. Nobody lost chips to any of these: the agent moved his 42.28 back himself, and the
21 early closings favoured the players.

Also: the welcome back bell, raised inside the database, keeps the 9 AM to 8 PM hours World Hub now keeps
(migration `20261226025045`).
