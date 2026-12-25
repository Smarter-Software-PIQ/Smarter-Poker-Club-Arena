# A First Task Is Easy To Find (2026-12-25)

Dan asked for everything that would make the Promotions page easier to use and to find things on. Measured on the live catalog the same day: the Micro Tasks list opened on its highest rewards, so a new player met a 12,000 Diamond trading account first, under five rows of controls.

| Before                                                            | Now                                                                                                                                                  |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Highest reward first                                              | Easy First, in the server's order, with a Start Here row of up to three tasks until any task has paid                                                |
| A card said its reward                                            | It also says Easy, Medium or Long Haul, what pays first, cautions such as Deposit Needed, and that a large reward waits for a check                  |
| Quick filters, device, sort, time, partner and layout always open | The category pills and one search box, with the rest behind Filters, which says how many are on and has Clear                                        |
| Tasks for another device only hidden                              | Still left out, with a button at the end that shows them                                                                                             |
| Started and finished tasks with no reason                         | Where Are My Diamonds?: the stage, the server's sentence, 2 Of 6 Steps Paid, Continue, the date of a held reward, and Need Help?                     |
| Saves lived on one device                                         | They follow the account. This device's older saves are handed over once, and a save that could not be sent goes with the next read                   |
| Nothing explained                                                 | Three steps, shown once, and again from How It Works                                                                                                 |
| No search outside the task list                                   | One box that finds promos, free events and tasks by name and goes to them                                                                            |
| The open task's Launch key sat under the partner's text           | It stays on screen, and the step list is no longer cut at 150px                                                                                      |
| A player with no club saw only Open A Club To See Its Offers      | Micro Tasks are paid to the account, so their view, count and first task work with no club. Club offers still say to open one                        |
| A task opened even when the server answered 503 or not at all     | It opens only once its start is on record, because a payment for an unrecorded start cannot be matched. Otherwise the task says so and has Try Again |

## Why Best For You Now Is Not On Club Pages

It was built to put one card on top: a waiting claim, a free spin, or a first task. The same day Dan set the order of a club page himself (`2026-12-25-promotions-page-opens-in-dans-order.md`): First Deposit Bonus, Verify Your Phone, the $1 VIP, Refer A Friend, the survey, then Ready For You, then More Ways To Earn. A card that moves above those by its own rule would break that order, so it was removed before it shipped. Claims and spins stay in Ready For You. A player with no club has none of those promos, so a first task leads there.

A goal line and the newest real payout are shown when the feed has them, and nothing when it does not. The out-of-chips popup offers a quick task to a player with fewer than 25 Diamonds, and reads the tasks only once it is on screen. It still opens only when its chip rules say so.

Every new feed field is optional. Against a server that does not send them, the list keeps its highest-reward order and shows no labels.

An app store build no longer asks for the partner feed at all. The page left out the club's own partner tasks there but still read the feed.

Pinned by `tests/a-first-task-is-easy-to-find.law.test.tsx`. Two older tests moved with the design: the filters are opened before they are read, and steps read "1 Of 2 Steps Paid".
