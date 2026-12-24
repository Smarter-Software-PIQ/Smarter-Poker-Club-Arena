# A Horse's thin view of an opponent reads the platform's record of him (default OFF) (2026-12-24)

PLO/NLH lead-25 worker memread28. One new Horse option, `holdemThinViewBandReadsThePlatformRecord`, default OFF: no Horse decision changes until it is graded and switched on.

## What was asked

Owner, Dec 23: Horses must remember the players they meet.

## What was measured first

Decision records from Dec 20 8 PM to Dec 24 9 AM Central, reads of a player by a deciding Horse:

| Game                | Reads  | Horse held under 10, platform 50+ in that game and format | Same with one memory per Horse and opponent |
| ------------------- | ------ | --------------------------------------------------------- | ------------------------------------------- |
| Hold'em cash        | 33,496 | 28%                                                       | 14%                                         |
| Hold'em tournaments | 30,945 | 69%                                                       | 45%                                         |
| PLO4 cash           | 6,408  | 22%                                                       | 14%                                         |
| PLO5 cash           | 5,075  | 24%                                                       | 13%                                         |

Then the test: does the platform's row of that game and format predict the player's next actions better than the population rate the Horse falls back to? Yes for VPIP, raise rate, fold facing aggression and bet when checked to in Hold'em cash (31 players), Hold'em tournaments (50 players) and PLO4 cash (7 players); no for the fold to a street's first bet in Hold'em cash. On the option's own population (108 players): VPIP error lower by 0.0314 +/- 0.0071, raise rate by 0.0053 +/- 0.0014.

## What changed

- `server/src/engine/opponentKnowledge/thinViewBandRead.ts` (new): the first consumer of the shared opponent read. In No Limit Hold'em, where the band read's own row holds under 8 hands and the platform row of this game and format holds 8 or more, the raise rate and VPIP come from that row, shrunk to the population at the declared strength.
- `decisionOpponentKnowledge` accepts the row of this game and format (`platform`) in place of the family packet.
- `HorseMind.bandFor`: one new branch behind the option, reached only under the own-row gate.
- Declaration, consumer file, register migration, authority file, law (16 tests), receipts `thin_view_band_read` and `thin_view_band_read_moved`.

## The daily read

`scripts/ops/horse-opponent-memory-by-game.mjs`: a game with no lifetime profile (PLO6) stores no platform count, so its "thin against the platform" cell printed `0.00% REPORTED`, which read as "nothing thin". It now prints `not measurable KNOWN GAP` and never changes the verdict (test `tests/unit/theOpponentMemoryByGameRead.test.ts`).

## Not changed

Omaha, PLO6, fold to aggression, any gate of an own row that holds 8+ hands. Chip value: not measured; the grade's chip bar is a no-harm bar.
