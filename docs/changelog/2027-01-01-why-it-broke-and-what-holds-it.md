# January 1, 2027: Why Each Thing Broke, And What Holds It

The deployment lane's record of the day. Each row names the cause and the check that now fails if it comes back. Times are Central. Written at 10:45 PM: #15832 and #15835 install in the early hours of January 2, and the Reels job first runs with its repair at 1:00 AM.

## Engine Cutovers

| What was seen                                      | Why                                                                                                           | What holds it                                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 10:00 AM cutover refused                           | The certificate named the copy's migrations with the build's older file list, and left out ones the copy held | #15733: the selector asks the cutover's own question before it picks a build. Law: `a-certificate-names-every-migration-its-copy-holds` |
| 4:00 PM cutover refused                            | The cutover had to guess which engine-neutral migrations arrived after the copy, and could search only ten    | #15808: the certificate names its engine set, so nothing is guessed. 7:00 PM and 10:00 PM sealed                                        |
| A merged database change called missing every hour | The audit did not know that the sender holds files until after a cutover                                      | #15795: it asks whether the sender or installer is still running. Law: `a-held-install-is-not-a-missing-one`                            |

## Checks And Test Machines

| What was seen                                           | Why                                                                                       | What holds it                                                                                                    |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A migration refused one rule at a time, a push for each | The rules lived in many tests, asked at different stages                                  | #15737: every rule answers in the first check. Law: `a-migration-hears-every-rule-at-once`                       |
| GitHub answered 502 to our tools                        | 100 jobs of a large restarted run take it over ten seconds                                | #15799: one shared reader, 30 at a time, checked against GitHub's own count. Law: `a-runs-jobs-are-read-one-way` |
| The purchased Diamonds test failed at random            | The test's model forgot Diamonds of a disputed pack once a spin won. The server was right | #15806: compared pack by pack after every step, and one seed replays one play                                    |
| A lobby check failed every day from 5 to 6 PM           | The event an hour ahead fell on the next UTC day                                          | #15820 fixed the row, #15827 fixed the clocks                                                                    |
| Backup warning quiet before a big weekly upload         | It judged by the quiet nights                                                             | #15741, then #15796 after a second read found a gap in the first                                                 |

## Players

| What was seen                                      | Why                                                                           | What holds it                                                                                          |
| -------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| "Weekly Rakeback Received" opened Venue Not Found  | The database stored a card-room address for a club, and both bells trusted it | #15807, World Hub #5484, #15819. Law: `no-function-stores-a-card-room-address-for-a-club`              |
| Two Lightning winners not paid (2.50)              | The idle sweep gave up a table with Lightning hands on it                     | #15242 stops it, #15826 paid them once. The cause rests on matching times; the engine log was not read |
| 499 members refused the daily reward               | An old word, `approved`, that newer functions did not know                    | #15832: one word, and the table refuses the old one                                                    |
| A failed rakeback payout alert on Mondays          | The job ran while the weekly close was still paying                           | World Hub #5268                                                                                        |
| 17 good Reels hidden                               | The nightly job never looked again at a Reel it had hidden                    | World Hub #5329. It also skips videos taken down for rights                                            |
| The first Mystery Bounty seat drawing gave no seat | It read a million tournaments to find a few hundred                           | #15835: an index, and a law that reads the plan                                                        |

## What The Day Taught

1. **A slow query is judged by its plan, not by one timing.** The seat drawing measured 0.7 seconds before release and passed 15 seconds live.
2. **Read a repair for what it newly allows.** The Reels repair would have republished takedowns, and the rakeback repair could have hidden an older unpaid week. Both were found by reading, with every check green.
3. **A page for signed-out visitors is also opened by signed-in ones.** #15836.
4. **Look at the screen.** The Micro Tasks panel passed every check with an empty leaderboard and a report form that could not be sent.
