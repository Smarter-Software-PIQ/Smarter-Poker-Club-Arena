# Diamond Spins Contract 7 Goes Live (2026-12-23)

The owner approved the pages at 08:03 and the switch that evening ("yes switch them"). `20261224034350_diamond_spins_contract_seven_goes_live.sql` moves `diamond_wheel_release` from 6 to 7 and changes nothing else.

**What players get.** Every new spin, paid, free or a Horse's, is dealt contract 7: even entries from 2 diamonds, games that pay 1.5x up to the ceiling the prize pool can carry (20x to 50x), and one press to play. No odds are sent to a player.

**What the switch refuses.** It stops, changing nothing, unless the release is enabled on 6, the prize tables are the approved ones, the functions that deal and pay are the ones that were tested, the worst state returns no more than the entry (0.999488), and every waiting prize matches the contract that dealt it.

**A game already won.** What a game is played under is decided by its own award. A contract 6 prize still waiting finishes under contract 6. A page opened before the switch is refused its next contract 6 spin without a charge, reads the wheel again by itself, and spins on contract 7.

**The way back** is `scripts/ops/diamond-spins-contract-seven-rollback.sql`, one statement, for a wrong payment or players who are stuck. Contract 7 prizes already won still play, pay, replay and settle after a day.

Tests: `tests/sql/diamond-spins-contract-seven.sql` steps 12 (the engine's own calls for a Horse's four games) and 13 (each game won under 7, the way back run, the game finished); the accounting harness runs the switch from a closed release, from 6, twice, back and again; and `tests/diamond-spins-never-return-more-than-they-take-in.law.test.ts`.
