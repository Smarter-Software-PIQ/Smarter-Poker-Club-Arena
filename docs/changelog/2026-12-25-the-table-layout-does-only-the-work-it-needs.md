# The table layout does only the work it needs (2026-12-25)

## What happened

"Table Display Fell Behind The Engine" kept coming from Android phones after
#14018: 31 players on December 23, 19 on December 24. Their browsers named the
code: one animation frame running `useProtectedCardLayout`'s pass, median 1.2 to
2.6 seconds, up to 27. About 80 percent of the stuck time the reports could
attribute was this one callback.

## Why

#14018 made the pass run less often. It did not make a pass cheaper, and its own
note said so: "the longest single wait did not measurably change". The slowest
pass took 1.2 to 1.6 seconds on a fast server CPU with nothing slowed down.

- **Portrait sizes (two thirds of it).** `chooseMobileAvatarPaint` first worked
  out how much of every obstacle the portrait already covered: each of its
  alpha runs against each alpha run of every neighbour, for every seat and every
  size tried. Then it asked whether the grown portrait came near them. Nearly
  none did.
- **Wager slots (most of the rest).** Every slot on the felt, thousands per bet,
  was measured against the whole table before asking whether it stood in front
  of that player. A last-resort list was sorted on every pass and used almost
  never, and one list was built and never read.

## Fix

The cheap question comes first in both. The arithmetic and the order of the
answers are unchanged.

| Slowest pass, built scene, 600 px phone | before   | after  |
| --------------------------------------- | -------- | ------ |
| Nine seats                              | 1,218 ms | 280 ms |
| Six seats                               | 1,387 ms | 242 ms |

Old and new code were rendered in Chromium over 80 table scenes (six and nine seats, four screen sizes, phone and tablet): every one of 6,768 measured elements has the same position and size in both.

The bench is a server CPU, not a phone. The live reports are the proof on
phones: `EngineStateClient.inbox_skipped_to_present` by day.

## What stops it coming back

`tests/the-table-layout-does-only-the-work-it-needs.law.test.ts`: the chosen
sizes and places must equal the old code's on 400 seeded layouts, and a portrait
among eight distant neighbours may be looked at fewer than 30 times per run (the
old code: 4,006).
