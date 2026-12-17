# Decision Records Are Kept At The Evening Peak (2026-12-17)

Lane lead-21. Follows `2026-12-13-every-horse-decision-keeps-its-record.md`.

## What Went Wrong

The decision-record writer (`server/src/services/HorseDecisionRecords.ts`) sheds a hand's record past a per-minute
ceiling. On December 14 the ceiling was lowered from 300 to 100 hands a minute to bound 30-day storage, sized on the
daily average (31 hands a minute). Hands are not played evenly. On December 16 the 8 PM hour kept 5,426 records for
8,362 hands (65%) and the 9 PM hour 5,177 for 6,713 (77%): about 4,470 hands with no record, in the hours people play.

## Measured

`hand_history`, seven days to December 17 06:00 Chicago: 365,325 hands, 52,189 a day.

| Chicago hour | Hands in the hour (average, busiest day) | Busiest minute |
| ------------ | ---------------------------------------- | -------------- |
| 8 PM         | 7,458, 9,024                             | 226            |
| 9 PM         | 6,437, 7,643                             | 201            |
| 4 PM         | 3,156, 4,928                             | 158            |
| 5 PM         | 3,721, 4,922                             | 129            |
| 7 PM         | 2,991, 4,259                             | 121            |
| 12 PM, 1 PM  | 2,653 and 2,906, 4,019 and 4,465         | 117, 116       |
| 8 AM         | 2,301, 2,619                             | 109            |
| 12 AM, 1 AM  | 2,668 and 2,610, 3,604 and 3,078         | 106, 105       |

The busiest 60 seconds of the week, on a sliding window, held 229 hands. Ten hours of the day had a minute above 100,
so the ceiling clipped all of them.

A stored hand is 1,175 bytes with its index (146 MB for 124,454 rows; the row itself averages 1,158 bytes and 8.2
decisions).

## What Changed

- `HORSE_DECISION_RECORDS_PER_MINUTE_MAX` is 300: 1.3 times the busiest measured 60 seconds. No minute of the seven
  days would have shed.
- Retention is unchanged and stays ONE window for every hand, 30 days, whether or not a person was seated. Storage is
  bounded by that retention, never by shedding: 61 MB a day and 1.84 GB held at today's volume; 508 MB a day and
  15.2 GB held if every minute of 30 days ran at the ceiling. Should the table ever need to be smaller, shorten the
  retention for every hand.
- The writer's tally is on the engine's `/health` as `horseDecisionRecords`: `handsWritten`, `decisionsWritten`,
  `writesFailed`, `writesTimedOut`, `shedPerMinute`, `shedInFlight`, `shedResting`, `lastError` (a closed word and at
  most a database code, never a row).

## Live Check After Release

`/health.horseDecisionRecords.shedPerMinute` stays 0 through the 8 PM and 9 PM hours, and rows per hand for those
hours read 97 to 100% like every other hour.
