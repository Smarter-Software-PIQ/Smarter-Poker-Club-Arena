# Diamond Spins Contract 7: A Real Spread, A Prize Pool, Honest Books (2026-12-23)

Owner rulings, 2026-12-22: no game may always pay 1.5x, which is the minimum; every game is random up to its top prize; what a game may add is measured against what it has taken in; the odds are internal. Approved 2026-12-23 with the 20x base top, the 50x full-pool top, the sealed play-out, the horse limit and free spins on the paid table.

**It installs switched off.** `diamond_wheel_release` stays on 6. Nothing a player sees changes with this pull request; contract 7 goes live in its own migration once the new pages are approved.

## What each fault was, why it happened and what stops it now

1. **Every game paid exactly 1.5x.** The guarantee was laid over tables whose own prizes were almost all below it, and Crash, Donkey Cross and Mines opened at 1.55x with nothing above worth more on average, so stopping at once was the best play and the guarantee was the prize. Each law tested one game's return and none tested its spread. Now each game has one sealed table from 1.5x to 20x (50x with a full pool); the build law reads the tables from the migration and refuses one whose every prize is the guarantee.
2. **A small stake paid less than 1.5x.** Contract 6 rounded 1.5x down to the cent, 0.10 on a 7 cent entry. Rounding up is not enough: on 75 odd entries it alone returns more than 100% (111% at 1 diamond). Contract 7 takes even entries, where 1.5x is a whole cent; the database refuses any other stake or a payment under the guarantee.
3. **Free spins ran on the old table.** The paid table was changed three times and the free branch was left on contract 4, where a game comes up 47.8% of the time. One door now deals paid, welcome and bonus spins from one table, inside the same capped welcome budget, and once it is live the older doors refuse a new free spin as they already refused a paid one.
4. **Odds went to every browser.** The verifier in the browser needed them, so they were in every answer, and the functions behind them were callable by any signed-in player. The server now checks each draw itself, says so, strips every odds key from what a player is sent, and the functions are closed to browser roles.
5. **No owner could see returns.** Collected lived in one table and paid in five, so the question needed a scan of the ledger. `diamond_spin_returns_daily` is written by the transaction that moves the money, per host, day, book and game, and `fn_diamond_spin_returns` reads it by key. The history since contract 6 is filled in.
6. **A card pick and a spin could deadlock** (found by the race, on contract 6 too): a pick locked both wallets and then the wheel's pool, a spin the pool and then the wallets. Both now take the pool first.

## How the money is held

- The top of a table grows only with the pool: at most half of what that game and that host have taken in and not paid or promised, reserved when the game is won, for paid spins only. CHECK constraints hold the half, the ceiling, the reserve and the floor on every row.
- Changing a prize table or the release switch re-proves the whole wheel in the database. The worst state with every pool full is worth 0.999488 of the entry, in exact arithmetic (`tests/diamond-spins-never-return-more-than-they-take-in.law.test.ts`).
- Crash, Donkey Cross and Mines are drawn, paid and closed in the transaction that starts them, so there is no open round to lose. Plinko keeps its drops.
- Paid, free and horse spins have separate books. A host's horses stop for the day at `wheel_configs.horse_daily_chip_cap` (150 chips); a prize already won is always paid.

## Tests

- `tests/sql/diamond-spins-contract-seven.sql`: every tier of every game paid to the cent at an empty, partial, full and overdrawn pool, on stakes from 2 to 5,000 diamonds, with replays, refusals, the 24 hour rule, free and horse books and contract 6 games still in flight.
- `tests/sql/diamond-spins-historical-rounds.sql`: rounds of every stored version answer byte for byte.
- `scripts/dev/test-diamond-spins-pool-race.sh`: 8 players, committed spins on one pool, every counter equal to its rows.
- `tests/unit/diamondSpinsContract7.test.ts`: the client's readers on the real functions' own answers.
