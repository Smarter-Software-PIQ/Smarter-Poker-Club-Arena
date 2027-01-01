# A small floor is not a collapse (2027-01-01)

**What was wrong.** `EngineTableCountAnomaly` fired at 4:43 AM Chicago on January 1 for a floor that went from 5 tables to 2, and on December 28 at 3:47 AM for 3 tables. Both are the ordinary night floor.

**Why.** Both of its comparisons are ratios: under 0.4 of an hour ago, and under 0.6 of the low end of the same two hours yesterday. On 3 to 8 tables one or two closing is enough for both.

**The fix.** The count must also be 12 tables below yesterday's low end. On every minute of December 26 to January 1 in Prometheus, a healthy floor that met both ratios was 11 tables short at most.

**What real history shows.** None of the alert's rows from December 20 to 25 was a collapse. They fell at the same hours each day, when a large event ended, with the count that hour has on other days. The one real stop in those days, December 23 from 11:50 AM to 12:25 PM, when the tables that dealt fell from 22 to 2, never raised this alert. `MttPlayStopped`, `ClusterControllerStalled` and `TableStoppedDealing` raised it. By those table counts the new rule still holds for it.

**What is given up.** A loss of under 12 tables, which at night is most of the floor. A floor of any size on which no table can deal is `HorseFleetCollapsed`, after 15 minutes.

**What keeps it fixed.** `tests/monitoring/table-count-follows-the-schedule.test.yml` replays both nights from production's readings, and proves 12 tables short fires, 11 does not, and a floor of five that dies is heard.
