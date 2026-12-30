# Search counts listed players in one read

**What players saw.** Every search on the `/search` page took 5 to 7 seconds from about 08:00 UTC on December 30. It took about 50 ms the day before.

**Cause.** The page shows how many players search covers. Migration 20261230021509 made that count skip retired and test accounts by calling `fn_ca_listed_player` once for each of 11,283 profiles, on every search. That count alone took 8,122 ms when measured; the database cancels a player's call at 8 seconds.

**Fix.** Migration 20261230231046 adds `smarter_private.fn_ca_listed_player_ids()`, which applies the same rule to every profile in one read: 133 ms, the same 1,987 players. Who is listed and what a search returns do not change.

**So it stays fixed.** The rule is now written in two places. The migration compares them on up to 600 real profiles before it commits, `tests/search-counts-listed-players-in-one-read.law.test.ts` holds the two texts equal, and `scripts/ci/test-search-counts-listed-players-postgres.py` compares their answers on 22 kinds of account. The alert that caught this, `DatabaseCallNearItsTimeLimit`, already goes to the alert store.
