# The club is certified at night too (2027-01-02)

The start-to-finish check of a standalone club stood down completely from 10 PM to 6 AM because tournaments are
closed then. Three engine updates a night (10 PM, 1 AM, 4 AM) were followed by no check at all, though cash games,
chips, roles, the chat, Horses, prizes and every screen work at any hour.

**Why.** One question ("may this run start?") stood for eleven parts, and its answer was the strictest part's answer.

**Now** each part that needs a game with hours asks when it is reached (`OPEN_HOURS` in
`scripts/ci/standalone-club-case.mjs`), by the platform's own daily rule:

| Part                                                 | Runs                                           |
| ---------------------------------------------------- | ---------------------------------------------- |
| The tournament, the recurring tournament             | 6:00 AM to 10:45 PM                            |
| Midway's tournaments (made to start within the hour) | 6:00 AM to 10:00 PM                            |
| The Heads Up, the Spin, closing a club               | 6:00 AM to 2:30 AM: nobody may enter from 3:00 |
| Everything else                                      | At any hour                                    |

So after the 10 PM update all but one part runs, after 1 AM only the timed tournaments are left out, and after 4 AM
everything without a tournament runs.

**What such a run counts for.** It ends PARTIAL: "every part that can run at this hour passed; tournaments are
closed", with what was left out. The run is green, keeps no record that this engine passed, sends no verdict, and is
passed over when a failing streak is read. So it can close no alert, and the 7 AM cycle is still owed the whole
certificate. A part that fails at night fails the run and alerts at once, as by day.

**Found with it.** After 9 PM the certificate left out Midway's tournaments without a word and still called itself
whole. That is now said, and ends PARTIAL.

**Time.** A whole run took 22 minutes on January 1 (run 53227602141). `club-certificate-due.mjs` starts none later than
97 minutes before the next update, so the one after 1 AM is over long before the 4:00 update's last hand. The nightly
freeze from 11:45 PM to 4:15 AM refuses schema changes only, and the certificate makes none.

Pinned by `tests/unit/standaloneClubCertification.test.ts` ("the certificate at night").
