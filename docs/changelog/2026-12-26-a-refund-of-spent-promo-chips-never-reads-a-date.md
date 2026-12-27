# A refund of spent promo chips never reads a date

Owner, December 26, 2026, 8:29 PM Central: "7 days never used = expired. if they played one cent = never expired".

#14655 removes the 30-day date from every open promo and lets no open promo carry one. Three refund functions still used
that date. When an entry paid with a spent promo is refunded, the player gets the chips back under a new promo; it copied
the old promo's date, so the new rule would have refused it and the refund with it (about 40,000 spent promos still carry
a date), and it read a blank date as expired, so the chips of later promos would have gone to the promo fund.

A spent promo was played. Its refund now always goes back to the player, under a promo with no date. This supersedes the
"spent with its 30 days over" exception in `20261123071237`. The change is correct with or without #14655, and installs
first. Found by reading every function that names the date before letting #14655 merge. Pinned by
`tests/a-refund-of-spent-promo-chips-never-reads-a-date.law.test.ts`.
