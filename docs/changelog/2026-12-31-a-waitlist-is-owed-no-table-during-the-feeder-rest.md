# A Waitlist Is Owed No Table During The Feeder Rest (December 31, 2026)

## What Was Wrong

`CashWaitlistStuckOverThreshold` still fired after its December 24 fix (#14212): on December 25, 26 and 31, each time
for one full game with three or four waiting.

When nobody sits at a second table for six minutes, the cluster tick closes it and opens no other for two minutes. The
alarm did not know about those two minutes. It counted from the moment the third player joined, so a list that formed
during the rest was called stuck while the tick was obeying its own rule.

| Alert  | Raised (UTC)         | Seconds after a second table was abandoned |
| ------ | -------------------- | ------------------------------------------ |
| 460199 | December 20 07:05:46 | 31                                         |
| 462171 | December 21 21:18:07 | 69                                         |
| 463897 | December 25 07:22:03 | 122                                        |
| 464017 | December 26 02:16:56 | 84                                         |
| 466377 | December 31 05:04:21 | 45                                         |

The December 21 row is the one the December 23 note left unexplained.

## The Fix

Before it raises, the alarm also asks whether this game abandoned a feeder in the last two minutes thirty seconds: the
rest, then the same thirty seconds of grace, counted from when the tick may open again. A list still held after that
raises. A failed read still raises. Three waiting, thirty seconds and the tick itself are unchanged.

## What Stops It Returning

`server/src/services/waitlistDeliveryAlert.test.ts` covers the rest, the grace that follows it and the failed read, and
compares the engine's two minutes with the newest migration that states them, so changing one without the other fails.

## Left For A Decision

The two-minute rest also applies when a real person is waiting. From December 24 to 31, 11 of 85 abandoned second tables
had a person join that game's list between 30 seconds before the close and the end of the rest. On December 31 the
person was offered a chair about 30 seconds after joining. Whether a person should end the rest early is a game rule,
so it is not changed here.
