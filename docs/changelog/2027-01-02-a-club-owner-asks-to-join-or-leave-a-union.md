# A Club Owner Asks To Join Or Leave A Union (2027-01-02)

**What was true.** Apply To Join, and the request to leave, were buttons on the union's own page. On August 20 that page became its operators' and has sent everybody else back to Clubs since. No club owner has been able to ask for either one from anywhere in the app. When an application failed, the page said nothing at all.

**Now.** Club Settings has a Union section for the owner. It says whether the club is in a union, asks to join or to leave (twice, because either one changes every player's games), shows a waiting request with the day it was sent, and takes it back. Before a club can join, it lists what is left to do in the database's own words and order. A declined request says why, and that he may ask again.

It needs the World Hub route that answers it, and shows nothing until that is live, so it may be published first.

**Why it broke.** The page was closed to everyone who did not run the union, which was right, and nobody asked what else lived on it.

**Regression:** `tests/unit/ClubUnionPanel.test.tsx`.
