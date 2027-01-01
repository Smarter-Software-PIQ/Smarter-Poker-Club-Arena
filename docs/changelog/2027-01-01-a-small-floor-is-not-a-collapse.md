# A small floor is not a collapse (2027-01-01)

**What was wrong.** `EngineTableCountAnomaly` fired at 4:43 AM Chicago on January 1 for a floor that went from 5 tables to 2, and on December 28 at 3:47 AM for 3 tables. Both are the ordinary night floor.

**Why.** Both of its comparisons are ratios: under 0.4 of an hour ago, and under 0.6 of the low end of the same two hours yesterday. On 3 to 8 tables one or two closing is enough for both.

**The fix.** The alert is now two rules with one name.

- Both ratios hold and the count is 12 tables below yesterday's low end: 15 minutes. On every minute of December 26 to January 1 in Prometheus, a healthy floor that met both ratios was 11 tables short at most.
- Both ratios hold, whatever the number: 40 minutes. The two false nights held them for 28 minutes at most.

The second is silent while the first fires, so one loss is one alert.

**What real history shows.** None of the alert's rows from December 20 to 25 was a collapse. They fell at the same hours each day, when a large event ended, with the count that hour has on other days. The one real stop in those days, December 23 from 11:50 AM to 12:25 PM, when the tables that dealt fell from 22 to 2, never raised this alert. `MttPlayStopped`, `ClusterControllerStalled` and `TableStoppedDealing` raised it. By those table counts the new rule still holds for it.

**What is heard.** Losses simulated from 148 start hours of that week: all 148 where every table is lost, and 137 where four in five are. None on the healthy floor of those days. One known exception is accepted: on December 25, before the recorded week, the dip after the morning event held both ratios for 58 minutes and would still be reported, at 11:09 AM instead of 10:43. A wait of 60 minutes would be quiet then, but would hear only 137 total losses and 115 of four in five. A loss at night is heard after 40 minutes instead of 15. A floor of any size on which no table can deal is also `HorseFleetCollapsed`, after 15 minutes.

**What keeps it fixed.** `tests/monitoring/table-count-follows-the-schedule.test.yml` replays both nights from production's readings and proves both waits. `tests/both-table-count-rules-have-the-same-guards.law.test.ts` keeps the two rules' guards the same.
