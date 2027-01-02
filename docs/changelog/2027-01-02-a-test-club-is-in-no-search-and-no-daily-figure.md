# A test club is in no search and no daily figure (2027-01-02)

The release checks open about 330 clubs a day and delete or close them again. Two places a person reads
counted them as if they were players' clubs.

**Search.** `/search` said it covers 219 clubs; 8 players' clubs are open. Closed clubs were listed too, because
closing sets `lifecycle_status` and search read only `status`. Typing "cert" listed the checks' clubs.

**The owner's daily email.** For January 1, 2027:

| Figure                 | Said          | Of real clubs |
| ---------------------- | ------------- | ------------- |
| Cashouts requested     | 18            | 0             |
| Chips minted           | 33,000,000    | 100,000       |
| Chips burned           | 33,300,010.91 | 500,003.90    |
| Tournaments cancelled  | 656           | 99            |
| Club to agent invoices | 33            | 1             |

"Cert RH 65929844" was also named among his clubs by rake and by promo chips.

**Now** both ask whose club it is (`fn_ca_is_fixture_account(owner)`), never what it is called. A club that no longer
exists is not counted either: only the checks' own clean-up deletes a club, and it refuses any other. A test
account still finds test clubs, because the checks search for what they made.

**Already right, read on production:** where new clubs stall (`fn_ca_new_club_progress`), the empty-club notice
(`smarter_private.empty_clubs_due`), the result cards, every leaderboard and the public directory. One gap in the
last: the club-creation check made its clubs discoverable, so each stood in every player's list of clubs while the
run lasted. It now makes them private.

**Left as it is.** The comparison of the two rake records reads everything, because it looks for a missing row. Hands
are not filtered: a hand does not say its club, and the checks deal a few dozen of about 84,000. Days already
recorded stay as they were sent, so the first email after this compares with a day that still counted test clubs.

Pinned by `tests/a-test-club-is-in-no-search-and-no-daily-figure.pg.law.test.ts`.
