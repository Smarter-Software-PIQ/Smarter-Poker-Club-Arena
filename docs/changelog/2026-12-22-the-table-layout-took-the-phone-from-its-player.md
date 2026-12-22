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
chips, plates and the dealer button off each other. An ordinary turn asks for
about seven passes. `layoutPassBudget` bounded how many ran in a row (90) but
not what each one cost. Measured with the built app, nine seats, phone viewport:

| CPU slowed | Pace | | Frames a second | Median wait to run a tap | Longest wait |
|---|---|---|---|---|---|
| 12x | an action every 1.5 s | before | 5 | 249 ms | 0.8 s |
| | | after | 15 | 24 ms | 1.3 s |
| 12x | an action every 0.8 s | before | 2 | 925 ms | 2.0 s |
| | | after | 5 | 241 ms | 1.0 s |
| 6x | an action every 0.8 s | before | 11 | 132 ms | 0.7 s |
| | | after | 35 | 10 ms | 0.5 s |

With the passes switched off entirely the 12x table ran at 31 frames a second
against 4, which is what names them as the cause. One run each; the single
longest wait is noisy. The bench is a slowed desktop, not a phone.

## Fix

A pass that cost more than 32 ms is followed by a rest of four times its cost,
at most a second, whoever asks. The request is kept, so the final layout is the
same: 36 of 36 table boxes identical at rest, before and after. A quick device
never rests.

The fell-behind report also carries the worst long animation frame of the last
30 seconds, naming the script, so the next report names the code on a real phone.

A 503 from the engine status page whose body says the engine is alive (the
scheduled break) is no longer filed as a player error: 233 of 245 such rows
since December 12 fell in the first four minutes of a break.

## What stops it coming back

`tests/the-table-layout-settles-in-bounded-passes.law.test.ts` drives the budget
with passes of 60, 150 and 240 ms under constant requests and fails if they take
more than 21% of the time; it also fails if any path asks for a frame around it.
