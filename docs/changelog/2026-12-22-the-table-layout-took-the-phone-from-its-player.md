# The table layout took the phone from its player (2026-12-22)

## What happened

Players on budget Android phones filed 49 to 73 table errors per 100 hands on
December 20 and 21; everyone else filed 7 to 13. "Table Display Fell Behind"
came from 33 Android players and 4 on iPhones. The first reports with cause
fields (#14006) said the phone could run nothing for 3 to 10 seconds while one
engine event took 0 to 13 ms to handle. They were not special for being new:
they are the people adverts brought in, on Moto G, Galaxy A and similar phones.

## Why

`useProtectedCardLayout` measures and rewrites the whole table to keep cards,
chips, plates and the dealer button off each other: a few milliseconds on a
desktop, 150 ms and more on a slowed phone. It ran whenever any animation or
transition on the table ended or any class changed. Over ten ordinary turns on
the built app 123 passes ran and not one changed a style. Most were asked for by
the trail behind a dealt card, a glow or a colour. In a brisk game 47 of 58
stopped halfway because a card was still in the air, and the next small event
started the same measurement again. `layoutPassBudget` bounded how many ran in a
row, not what they cost. With only those passes switched off, a table on a CPU
slowed twelve times went from 4 to 31 frames a second.

## Fix

- A pass that starts from the very picture a whole pass already left unchanged
  does not run (`tablePicture.ts`). Outside events always run.
- A pass that stopped for a card in the air is not started over for every small
  event. It waits in proportion to what it cost, until the card lands. Where one
  pass costs over 100 ms that holds while anything on the table still moves. A
  table at rest is always placed at once.

Median of three runs each, nine seats, phone viewport, built app:

| CPU slowed | Pace                  |        | Frames a second | Median wait to run a tap |
| ---------- | --------------------- | ------ | --------------- | ------------------------ |
| 12x        | an action every 1.5 s | before | 4               | 239 ms                   |
|            |                       | after  | 13              | 26 ms                    |
| 6x         | an action every 0.8 s | before | 13              | 87 ms                    |
|            |                       | after  | 22              | 10 ms                    |
| 12x        | an action every 0.8 s | before | 2.5             | 940 ms                   |
|            |                       | after  | 2.5             | 598 ms                   |

The longest single wait did not measurably change, and the slowest setting at
the fastest pace is still overloaded: other work remains there. The bench is a
slowed desktop, not a phone. The resting layout is the same, 36 of 36 boxes.

A first version also made every costly pass wait, whoever asked. The visual
gates refused it, rightly: a change on a resting table must be placed at once.

The fell-behind report also carries the worst long animation frame of the last
30 seconds, naming the script, so the next report names the code on a real phone.

A 503 from the engine status page whose body says the engine is alive (the
scheduled break) is no longer filed as a player error: 233 of 245 such rows
since December 12 fell in the first four minutes of a break.

## What stops it coming back

`tests/the-table-layout-settles-in-bounded-passes.law.test.ts` fails if a pass
known to change nothing runs again, if an outside event could be skipped, if an
unfinished pass is started over at once, or if any path asks for a frame around
the budget.
