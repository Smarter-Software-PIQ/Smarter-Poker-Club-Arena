# A Held Launch Table Does Not Read Every Second

Incident key `held-launch-tables-reread`, alert row 463823 (`EventDbBetweenHandsCallsWaiting`).

A large tournament seats its tables about five minutes before the start and holds them. Each held table prepared a full hand every second: the roster, the operator floor and everything behind them.

| December 25, UTC                               | Operator floor reads | Seat reads |
| ---------------------------------------------- | -------------------- | ---------- |
| 02:20 to 02:25                                 | 1,298                | 3,123      |
| 02:25 to 02:30, 52 tables of the Free Buy held | 13,207               | 14,909     |

The jump starts at 02:25:00 and ends at 02:30:00. The same five-minute jump, 12,400 to 15,900 floor reads, came before the 02:30, 06:30, 14:30, 18:30 and 22:30 starts on December 24. The alert fired at 02:31:24 on both nights.

## Change

`restUnderLaunchHold` waits the hold out in the same one-second slices. The loop prepares again after five seconds, at once when a seat arrival is signalled or another authority stops the table, and every second in the last three. The first hand is dealt at the same instant from a fresh roster.

It applies only to a tournament table that has not dealt yet. Spin reveals and breaks later in an event are unchanged.

A seat taken without an arrival signal during the hold can appear at the table up to about six seconds later instead of one.

Not covered: two migrations at 02:30:00 and 02:31:08 also slowed the database for some seconds (rows 463821 and 463822).
