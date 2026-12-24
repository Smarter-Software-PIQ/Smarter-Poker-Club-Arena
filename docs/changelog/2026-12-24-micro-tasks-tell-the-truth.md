# Micro Tasks say only what a player, a partner or the feed said

**What players saw, and where it came from**

| Shown                                                           | Source                                                                                                                        | Now                                                                                                                     |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| "5.0 (11)" stars on every task                                  | A hash of the offer id, in this client and in the World Hub feed. `micro_task_player_ratings` held 0 rows                     | Stars only when `playerRatingsCount` is above 0, with that count                                                        |
| "5 Min" for a first DoorDash delivery                           | A minutes table by category                                                                                                   | The partner's figure, or no time at all                                                                                 |
| "Typical Credit: ~30 Min"                                       | A table by partner name. No partner task had ever paid                                                                        | The partner's figure, or nothing                                                                                        |
| Broken pictures (OnePay, BigCash, Genshin Impact)               | File names guessed in this repo (`signup-02.webp`) for art that lives in the World Hub under other names                      | Only pictures the feed sent. One that fails to load shows the club art                                                  |
| "Unlimited Daily Earnings", "50% Screen-Out Guarantee" on games | Copy                                                                                                                          | What `fn_offerwall_settle` does: half the listed Diamonds when the partner reports a survey screen-out, up to 500 a day |
| No message when a task paid                                     | The page listened to `diamond_transactions` and `offerwall_ledger`. Neither is published to Realtime, so nothing could arrive | The feed is read every minute while a task is open, and on returning to the page                                        |
| Yellow streak, claim, saved and tracking marks                  | Hard-coded amber                                                                                                              | Approved blue                                                                                                           |

**Why it lasted.** The unit tests pinned the invented values, so they passed because the page made things up.

**What stops it coming back.** `tests/micro-tasks-tell-the-truth.law.test.ts`, and the feed and menu tests rewritten to refuse a rating the server cannot tie to a player.

The World Hub half (the feed stops sending invented ratings and times) is its own pull request. This client is right with either feed for ratings; times stay guesses until that one is live.
