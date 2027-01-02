# Search counts listed players in one read

The `/search` page shows how many players it covers. Since December 30 that count asked the listing rule once for every profile, on every search: 8.1 seconds at first (alert 465970), 0.4 seconds after the rule was made cheaper on December 31. It is now one read of the same rule.

On PostgreSQL 16 with production's functions and 11,472 accounts, the count went from 203 ms to 39 ms and a whole search from about 320 ms to about 50 ms. It has not been measured on production. Who is listed and what a search returns do not change.

The rule is now written in two places. The migration compares them on every live profile before it commits, and `tests/search-counts-listed-players-in-one-read.pg.law.test.ts` compares them on every kind of account.

This replaces #15237, which was written for the rule as it stood before December 31.
