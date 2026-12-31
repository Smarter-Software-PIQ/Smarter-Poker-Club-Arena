# The owner hears once when a paged problem ends (2026-12-31)

**Why.** A page said a tournament was frozen and nothing said when it was over, so he had to open it or ask.

**What he gets.** One bell and one Messenger message, ten quiet minutes after the end. For example: "Event 1 (Midway Union) is no longer frozen. It lasted 15 minutes and ended at 9:41 PM Chicago time. The tournament finished at 9:52 PM and 3 prizes were paid."

**An earlier order.** On November 20 he ordered no messages when issues clear. That was about a watch that messaged on every open and every clear. On December 31 he ordered the full list built, with this item on it. The earlier rule still holds everywhere else: no watch messages him, and a resolved alert never enters the page route.

**Why ten minutes.** `PokerSettlementBlocked` cleared and fired again five times in 37 minutes on December 30. An all-clear at the first of those would have been wrong.

**What keeps it honest.** Nothing is sent while any alert about the same issue is firing, or about an issue he was not paged about. If the alert was wrong, it says so. If a limit would hold the next page, it says until when. If the send fails, the bell is undone with it and both are tried the next minute; after three failures the dispatcher raises its own alert.
