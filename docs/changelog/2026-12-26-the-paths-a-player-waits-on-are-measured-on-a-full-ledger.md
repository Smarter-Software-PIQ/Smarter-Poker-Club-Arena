# The paths a player waits on are measured on a full ledger (December 26, 2026)

**What was wrong.** Every migration was rehearsed on production's schema with no rows. A read of a
player's whole history costs nothing there. `20261226023818` passed every check and made a tournament
add-on that pays off a promo read thousands of ledger rows for each player: 0.3 s became 3.8 to 5.9 s.

**What changed.** A pull request that adds or changes a migration now gets one more job, "The paths a
player waits on, on a full-size ledger". It fills a throwaway copy of production's schema with invented
rows, plays the cash buy-in, registration, add-on, rebuy and hand save, installs the pull request's
migrations, and plays them again. It compares the pages and rows each function read. Milliseconds are
printed and never judged. Files: `scripts/ci/full-ledger/`.

**The three answers.** Fine. Slower: the required check "Ordinary migrations apply, probe and prove on
production's schema" refuses the merge and names the path and the function. Could not tell: the new job
turns red and the required check warns; it is never called fine.

**The limit.** One function reads over 1,000 pages more than before (100 rows count as one page) and over
1.5 times as much. Production read 1,496 such pages from disk in 4.3 s on December 26. Two measurements of
one unchanged copy differ by under 300. A migration can accept a cost in writing with
`-- @full-ledger-cost-ok: <path>: <why the player should wait>`.

**Replayed on the real night.** The schema captured at 02:58 UTC on December 26, before that migration:

| tree                         | answer | add-on that pays off a promo (4 players) |
| ---------------------------- | ------ | ---------------------------------------- |
| unchanged, measured twice    | fine   | 107,000 pages                            |
| with `20261226023818`        | slower | +13,345 pages in `fn_ca_net_deposits`    |
| with it and `20261226071135` | fine   | under 50 more in `fn_ca_net_deposits`    |

**The double save race.** The same job sends three copies of one hand save at the same instant, for 20 cash
and 20 tournament hands, through production's own functions with nothing stubbed. One copy works, the others
answer replay. Without the per-hand lock in `smarter_private.assert_retained_hand_submission` the race fails.

**What this does not see.** The first version of `20261226012415` ran out of its 8 s in production. On the
filled copy both its versions read the same, so this check would not have stopped it: that plan came from
production's own statistics. 74 large tables refuse invented rows and stay empty.

**What keeps it working.** `full-ledger-self-test.yml` runs the changed tool on the newest captured schema and
replants the faults. `tests/the-paths-a-player-waits-on-are-measured-on-a-full-ledger.law.test.ts` holds the
wiring and the three answers.
