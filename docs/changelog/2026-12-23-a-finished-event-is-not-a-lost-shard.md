# A finished event is not a lost shard

`EngineTableCountAnomaly` left 59 alert rows in the six days to December 23, 2026, at the same hours each day. Every one but the last had already cleared by itself. The rule compares the active table count with the hour before, at a threshold measured in September on a fleet of hundreds of cash tables. The floor is now tens of tables and one large tournament is most of them, so the count fell under 40 percent whenever one finished.

The rule now also asks what the same time yesterday looked like. A count at least 0.6 of the low end of yesterday's same two hours is the schedule, not a fault. With no series from yesterday it behaves as before.

Replayed on 5-minute dealing-table counts from `hand_history` (December 20 to 23): 14 firings became 1. A simulated hour with no tables at all was caught at all 21 start hours tried; with a fifth of the tables left, at 18 of 21, where the old rule caught 16. Four single cases the old rule caught are now silent, all of them partial losses at an hour that was quiet yesterday.

Proof: `tests/monitoring/table-count-follows-the-schedule.test.yml` (promtool).
