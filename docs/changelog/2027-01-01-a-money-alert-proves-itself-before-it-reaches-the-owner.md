# A money alert proves itself before it reaches the owner (2027-01-01)

**What was wrong.** A money finding messaged him on one reading. Every money finding sent since December 15:

| Inbox  | When (Chicago)   | What it said                           | What was true                                                            | Open for   | With this change                               |
| ------ | ---------------- | -------------------------------------- | ------------------------------------------------------------------------ | ---------- | ---------------------------------------------- |
| 465233 | Dec 28, 6:40 PM  | 0.06 chips of drift                    | False: a certification club's jackpot drop, legal when dealt             | 2 h 51 min | Agents only: test club                         |
| 465893 | Dec 30, 12:35 AM | 7.44 chips of drift                    | False: the promo recount left out nine fees                              | 53 min     | Still sent, at once, and says it was read once |
| 466243 | Dec 30, 9:19 PM  | 1 finding, amount 0                    | Real: 18, then 35 players stuck in the Nightly, 65,152.50 in prizes held | 2 h 4 min  | Sent about 30 to 50 seconds later              |
| 466973 | Dec 31, 9:35 PM  | 119 Horse rewards owed, amount 0       | False: late because of the daily limit, none missing                     | 1 h        | Agents only: nothing missing                   |
| 467233 | Jan 1, 6:35 AM   | 1 account does not reconcile, amount 0 | False: a test account's 2 Diamond stake in the total                     | 2 h        | Agents only: nothing missing                   |

None was real but already settling: all five stood for 53 minutes or more, so a second reading alone would have stopped none of the four false ones. Three are stopped because nothing was missing or only a test club was involved. The fourth was a wrong rule in the check itself, and only the fix of that check (20261230064342) stops it.

The same table showed the opposite fault. The three payout checks added to the hourly sweep on December 31 file without an amount, and the rule that keeps a zero from him kept them from him too. And ten findings in two minutes silenced an eleventh of any size.

**Why it broke.** "Zero" meant two things: nothing is missing, and nobody measured. Diamond findings and the sweep both file a zero for the second. Nothing looked again before the message left.

**The fix.** `fn_ca_incident_notify`, the one door of every money finding, asks `ca_money_page_gate`. The finding's own check is read again 30 or 45 seconds later by the ten second job, after it has sent its pages, and the amount comes from that reading. 1,000 chips or Diamonds and more is sent at once: ruling 13 already uses that number for Diamonds, and the critical findings since October 15 end at 601.94 and start again at 16,400. A large one can still be wrong, and is sent at once all the same. The longest normal way to him is about 80 seconds. When the second reading hangs, the database ends it after two minutes and the finding is sent unread, about three minutes after it was found.

**Time passing is not a repair.** The second reading looks at the window the finding was found in, never at one that has moved on. The Diamond books are measured from the first snapshot of the 75 minutes before the finding, so the next hourly snapshot cannot hide a break. The three payout checks that look back hours or days are read one unit further when they answer nothing, and a row that only left the window still counts. An area of the Diamond report is fine when it says ok, not when it says attention.

**A test account is known by who it is.** Every id in a finding is looked up, whatever its column is called and also inside a sentence. One real person, or anybody who cannot be found, makes the finding real.

**What keeps it fixed.** `tests/unit/aMoneyAlertProvesItself.pg.test.ts` replays all five on PostgreSQL before and after. A law keeps the gate in the door, and the weekly drill sends one finding of each kind.
