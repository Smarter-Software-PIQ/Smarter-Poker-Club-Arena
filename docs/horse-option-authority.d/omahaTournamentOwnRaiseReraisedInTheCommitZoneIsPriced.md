# omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-27 by PLO lane worker plocommit28 for lead-28 (branch `agent/plo-lead28/plocommit`) on the owner's complaint of 2026-12-27 1:13 PM ("the Horse raised 180 chips and folded to a 520 chip shove") and order of 1:44 PM (every Omaha variant). No bars were hashed before the option code: the lead ordered the build from the complaint and rules on a grade.

## Why

In an Omaha tournament the preflop commitment zone (`HorsePreflop.ts`, V25) answers a re-raise with a fixed strength bar and has no call. The same spot is priced by the V38 arithmetic only when the call is 40% of the Horse's own stack. A Horse that covered a nearly committed re-raiser folded its own raise at 2 to 1 (hands 63564878 and 63564886 of 2026-12-27); with the short stack on its own side it called (63564884). Root cause: `docs/horse-root-causes.d/omaha-commit-zone-folded-its-own-raise-on-a-fixed-bar.md`.

Stored decisions of 2026-12-23 to 2026-12-27 (the decision record names its branch only from 2026-12-23; five days, not fourteen), tournaments, branch `p.plo_commit_fold` after the Horse's own raise: PLO4 201 (54 in hands with a person dealt), PLO5 106 (3), PLO6 80 (3). The Horse's own recorded value named a better action at every one that carried a value.

## What It Does

PLO4, PLO5 and PLO6 tournaments, preflop, inside the commitment zone, the Horse has raised in this hand, somebody re-raised, nobody else is in the pot or still to act: the zone's bar is replaced by the priced answer of `HorseOmahaCommitZoneReraisePrice.ts`.

- Price: the call against the pot it wins.
- The re-raiser's commitment: his stack behind sets the stack-to-pot ratio after the call and with it the share of the equity realized (all of it when he is all in).
- Equity: the Horse's exact cards against the top of hands his re-raise rate implies (his own public rate through the opponent memory; the population mean without one), the card-id equity of `HorseOmahaPreflopReraiseDefence.ts` (400 samples, the same on every seed).
- Position: the measured in-position or out-of-position realization, out of position never above in position, and out of position the answer must also clear one tenth of the pot (owner ruling: out of position needs a much stronger range). That tenth is a chosen margin, not a fitted one.
- The tournament survival premium of the zone's bar, scaled by the root of the share of the stack at risk. No rake.
- Fold, call, or the zone's pot re-raise when it is worth at least the call.

It stands aside (the bar decides as before) in Omaha Hi-Lo, bomb pots, All-In-Or-Fold tables, multiway pots, satellites (a satellite pays seats; the price is in chips), where more than one pot can still go in after the call, that is the smaller of the two stacks left after it is greater than the pot after it (on real cards the priced answers lost there), and where the Horse has not raised. Three settings, each default OFF, close one side of it live (out of position, PLO5, PLO6): `omahaTournamentCommitZoneReraisePriceStandsAsideOutOfPosition`, `omahaTournamentCommitZoneReraisePriceStandsAsideInPlo5`, `omahaTournamentCommitZoneReraisePriceStandsAsideInPlo6`. Cash games never enter the zone. The opening raise is not changed.

Receipts: `omaha_commit_zone_reraise_priced_seen` (occurrence counter), `omaha_commit_zone_reraise_priced_changed` (per hand, the change). `omaha_commit_zone_reraise_price_error`: an engine error inside the price (also reported under the rule's name); any count above 0 is the rollback rule P3 (d). It also stands aside where the event's kind is not known (no tournament context, a context that is not complete, a recorded stage that was not captured, no stated satellite flag).

## Prior anchor

- Baseline: the fold (0 chips).
- Population weight: the re-raise rate of the table size's envelope where the Horse holds no record of the re-raiser; people's measured answer to a re-raise (fold 0 of 196) for every re-raiser. No label of who he is is read.
- Own record: the re-raiser's own re-raise rate from the deciding Horse's opponent memory when it holds one.
- No unshown cards: the price reads the deciding Horse's own cards only.

## Evidence

Not graded. Development replay (this pull request's description carries the table): the stored in-zone decisions of 2026-12-23 to 2026-12-27 re-decided with production's switch rows of 2026-12-27 and with the option added, opponent memory off. Known limits: the realization was measured on PLO4/PLO5 cash calls and is carried to tournaments and to PLO6; the value of a changed decision is the Horse's own recorded value of its best action, which is the action the option takes only at part of the changed nodes; against people the node is about ten decisions a day.

## Replay

- Replay: NOT RUN (no graded replay. A development replay of the 2,493 stored in-zone decisions of 2026-12-23 to 2026-12-27 is in this pull request's description: development data, not evidence of value)

## Tests

`server/src/engine/anOmahaCommitZoneReraisePriceStandsAside.law.test.ts` (in a satellite the decision is the one with the option off) and `server/src/engine/anOmahaOwnRaiseReraisedInTheCommitZoneIsPriced.law.test.ts` (the two recorded folds off and on, every playing style, the price against a deeper re-raiser and a dearer premium, position, PLO5 and PLO6, the stand-asides, no identity label, cost).

## Off Status

- Off status: booked 2027-01-01. Its test is declared and countersigned (BARS-PLOCOMMIT with AMEND-0, AMEND-1 and AMEND-2, lead-28, 2026-12-27): the window opens with hands dealt from 2026-12-28 00:00 Central, the first read is at the END of 2027-01-01 00:00 Central if the minimums are met, then daily, the last at 2027-01-09 00:00 Central. The grading job is not hashed yet; until a pass the option stays OFF.
