---
group: Process Defects
options: [horseTournamentUtilityBudgetIsWork]
guards:
  [
    aTournamentUtilityStopsOnWorkNotTheClock.law.test.ts,
    aHorseDecisionNeverReadsTheWallClockToDecide.law.test.ts,
  ]
---

### horseTournamentUtilityBudgetIsWork (PLO lead-21 determ21, 2026-12-17): the tournament utility arbiter's answer depended on machine load

- Symptom: the Phase 13 joint arbiter stopped on 4 ms of wall clock. Stopped share of its evaluations (production counters): 5.09% on the quiet 8-worker days Dec 10-12, 22.5-29.5% between 6 and 11 PM on 4 workers Dec 14-16; the arbiter changes 9-18 actions a day, so the same node got a different answer depending on how busy the machine was. Phase 7's joint-sample pricing on multi-board tournament hands had the same 4 ms clock (JOINT_SAMPLE_WORK_BUDGET_MS).
- Why it broke: a time budget was the cheapest bound on a variable amount of ICM and continuation work, and it was correct on the day it was measured; the decision worker count later halved (8 to 4) and the budget silently became a load switch. Nothing listed where a decision module reads the clock: the joint acquisition had already been taken off its clock (2026-10-11, "THE LIVE WORK IS THE MEASURED WORK") but its consumers kept theirs, and evidence and replay modes ran with no budget at all (`() => true`), so every replay, league and flag-off check saw the unbounded answer and none could see the load-dependent one.
- Fix: behind a new default-OFF option, a work count replaces the clock (`HorseTournamentUtilityWorkBudget.ts`): one unit per budget check, 135 units for Phase 13 and 1,173 for Phase 7 joint, each measured to stop the share the clock stopped at quiet load; a 4 s safety stop remains as the last resort with its own counter and the reference answer. With it on, replays and live decide the same.
- Guard: `aTournamentUtilityStopsOnWorkNotTheClock.law.test.ts` (identical answers under injected load of 0-25 ms per check; the 4 ms clock fails the same harness); `aHorseDecisionNeverReadsTheWallClockToDecide.law.test.ts` (every clock read in every decision module listed and classified; 7 deciding reads named, the list may only shrink).
