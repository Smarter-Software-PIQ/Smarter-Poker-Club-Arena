# omahaTournamentCommitZoneReraisePriceStandsAsideOutOfPosition: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-27 by PLO lane worker plohead28 for lead-28 (branch `agent/plo-lead28/plocommit-sides`). It is a setting of `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced`, not a rule of its own.

## Why

The declared grade of `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced` judges out of position, PLO5 and PLO6 each on its own (bars B5 and B3 with BARS-PLOCOMMIT-AMEND-0): a side that fails its bar or is short of decisions stays closed, and the option may go on only standing aside there. This setting is how that side is closed without a new build: B5 decides whether it is switched on together with the price.

## What It Does

With it on, the commit-zone re-raise price of `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced` stands aside out of position (the Horse acts first on the later streets): `HorseOmahaCommitZoneReraisePrice.ts` returns null there, before any equity is taken, and the fixed bar of the commitment zone decides as it did before that option. It only takes changes away. Every decision of the price on its other sides is the one without this setting, and with `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced` off this setting is never read.

Receipt: `omaha_commit_zone_reraise_price_aside_out_of_position_seen` (occurrence counter: a node the price would have answered was handed back to the bar).

## Prior anchor

- Baseline: the decision of the code before `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced` (the zone's fixed bar) on this side.
- Population weight: none. It reads no rate about any player.
- Own record: none. It reads no record of any opponent.
- No unshown cards: it reads the game and the acting order of the hand, nothing else.

## Evidence

Not graded. It adds no decision of its own: with it on, a decision on its side is the one the engine made before `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced`. Development replay of the stored in-zone decisions of 2026-12-23 to 2026-12-27: the pull request's description carries the counts (decisions kept identical, decisions taken away exactly on this side).

## Replay

- Replay: NOT RUN (no graded replay. The development replay in this pull request's description compares it with the price option alone on the 2,493 stored in-zone decisions of 2026-12-23 to 2026-12-27: development data, not evidence of value)

## Tests

`server/src/engine/anOmahaCommitZoneReraisePriceStandsAside.law.test.ts` (a closed side decides as with the price option off; every other node decides as with the price alone; the setting alone does nothing; cost).

## Off Status

- Off status: acts with its parent. It goes on only together with `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced` and only if the declared grade of that option closes this side; lead-28 rules.
