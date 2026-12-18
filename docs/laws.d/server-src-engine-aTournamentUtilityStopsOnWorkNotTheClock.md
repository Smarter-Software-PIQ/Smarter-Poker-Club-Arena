# server/src/engine/aTournamentUtilityStopsOnWorkNotTheClock.law.test.ts

With `horseTournamentUtilityBudgetIsWork` on (default OFF), the tournament utility arbiter stops on a work count, never on the clock: the meter is a pure count, its only clock read is the last-resort safety stop, 120 river spots get identical answers under injected load of 0, 1, 5 and 25 ms per budget check (the 4 ms clock changes answers under the same load, so the harness bites), the ON answer is the unbounded arbiter's whenever the node fits its budget, and the cost stays within 1.5x the clock it replaces.
