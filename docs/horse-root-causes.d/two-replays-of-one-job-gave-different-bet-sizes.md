---
group: Process Defects Found On The Way
options: [omahaBetSizeByPublicState]
kind: process
guards: [aReplayOfOneJobAnswersTheSameEveryTime.law.test.ts]
---

### Two replays of one job gave different bet sizes (identity44, 2026-12-25)

- Symptom: the same dry control job (6,284 nodes, ten arms, seeds 1, 7 and 42) was replayed twice in one tree to compare memory. 410 nodes differed, every one in the arm `omahaBetSizeByPublicState`. In some of them the action differed, not only the size. The other nine arms and the arm with all options off were equal.
- Why: `horsePublicBetSize.ts` draws from its own stream, seeded by the operating system at load so no player can predict a size. The cross-build replay seeds it for every node. The grade replay (`replayAt`, `replayAtWithMemory`) seeded the strategy stream only.
- What it would have cost: a grade of that option was one draw of many. Run again, it could answer differently on the same hands.
- Fix: both replay paths seed the size stream from the node's own stream seed, as the cross-build replay does. Live play is unchanged: only a harness seeds it.
- Guard: `aReplayOfOneJobAnswersTheSameEveryTime.law.test.ts`; both tests fail on the code before the fix.
- Gap (open): any earlier replay of an arm that draws from the size stream is not repeatable and should not be quoted as a grade.
