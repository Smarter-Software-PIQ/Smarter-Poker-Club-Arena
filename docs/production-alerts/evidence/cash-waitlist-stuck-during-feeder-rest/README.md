# Evidence: cash-waitlist-stuck-during-feeder-rest

Read December 31, 2026, 13:05 to 13:15 UTC. Production was only read.

## Seconds from the last abandoned second table to each alarm

Source: `operational_alert_events` (starts_at) against `cash_cluster_events` (kind `feeder_abandoned`).

| Row    | Raised (UTC)        | Game     | Waiting | Seconds |
| ------ | ------------------- | -------- | ------- | ------- |
| 460199 | 2026-12-20 07:05:46 | 37ac7634 | 3       | 31      |
| 462171 | 2026-12-21 21:18:07 | 37ac7634 | 4       | 69      |
| 463897 | 2026-12-25 07:22:03 | 37ac7634 | 4       | 122     |
| 464017 | 2026-12-26 02:16:56 | 830603f7 | 3       | 84      |
| 466377 | 2026-12-31 05:04:21 | 830603f7 | 4       | 45      |

The other five December rows (456365, 456604, 457957, 458847, 462554) were 6,175 seconds or more after one. They are the causes #14212 fixed on December 24.

## New tests on the code before this change

```
   × a game is stuck only if a table is still owed to it (2026-12-23) > is silent while the tick rests after a feeder nobody came to (alert 466377) 7ms
   × a game is stuck only if a table is still owed to it (2026-12-23) > gives the tick its thirty seconds from the end of the rest, for this game only 4ms
   × a game is stuck only if a table is still owed to it (2026-12-23) > rests exactly as long as the newest cluster tick does 321ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯
      Tests  3 failed | 15 passed (18)
old rc=1
```

## The same tests on this change

```
 ✓ src/services/waitlistDeliveryAlert.test.ts (18 tests) 356ms
   ✓ a game is stuck only if a table is still owed to it (2026-12-23) > rests exactly as long as the newest cluster tick does 346ms
      Tests  18 passed (18)
new rc=0
```

The 100 other server test files that name this module or the fleet manager also pass (1,671 tests), and the server type check exits 0.
