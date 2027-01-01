# An empty club's owner is told once, and the owner sees where new clubs stall (2027-01-01)

**What was true.** A club nobody joins closes itself after seven days. Nine real clubs went that way in December and nothing was ever said to their owners first. Nobody could see how many new clubs get a player, a game or a second week.

**The nudge** (`20270101163044`, `20270101163046`). A day after a club opens, if nobody but its owner has been in it, he gets one notice with his own invite link and one sentence on how to use it. A club still called "Poker Club" and eight characters is asked to take a name first, and the notice opens Club Settings; otherwise it opens the club with Share And Invite up. `smarter_private.empty_club_nudges` holds one row a club for good, written with the notice. `ca-empty-club-nudge` runs hourly and the function keeps 10 AM to 8 PM Chicago itself. Clubs over seven days old, test clubs, Horses' clubs, closed or suspended clubs and owners who turned club notices off are never written to.

**The day it closes.** The notice says so ("A Club Nobody Joins Closes On Thursday, January 7."). The seven days were typed in the closing rule and again in its run; `smarter_private.abandoned_club_age()` is now the one place, and `abandoned_club_closes_on` asks the rule itself. A club the rule or the closing door would spare gets no such sentence. Which clubs close does not change.

**The count** (`20270101163047`). Platform Analytics shows, by the Chicago week a club was created and with standalone and union clubs apart: created, player joined, game played, active in the second week, and the names of the clubs stuck at each step. It reads existing rows. A second week that is not over says Not Due. The database answers the platform owner only.

**Test clubs.** Eleven old certification clubs no longer carry the test account mark. `smarter_private.ca_is_test_club` reads the mark, then the names and description the certificates write.

**Proof.** `anEmptyClubIsNudgedOnce.pg.test.ts` and `theOwnerSeesWhereNewClubsStall.pg.test.ts` on a real PostgreSQL. The count's query took 11 ms on production.
