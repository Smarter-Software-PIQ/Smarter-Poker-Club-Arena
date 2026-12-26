# The replayed bet record holds a hand's speed and the long layer (2026-12-25)

Three Horse options that are off stood "needs a test: a replay with memory on" while the replay could not hold the record they read:
`omahaBetReadIsModeSplit` reads the bettor's table / Lightning rows, and the replayed learner was never told a hand's speed, so those rows were empty in every replay;
`omahaOwnRecordReadsLongWindow` and `holdemOwnRecordReadsLongWindow` read a long layer no replay could build.

Tooling only (no engine file, option, setting or migration):

- `server/src/benchmark/MemoryOnRealNodeReplay.ts` (`AsOfBetRead`): a timed export hand is learned with the speed the history gives it; an optional long window rebuilds the long layer at each engine boot from the export hands older than the boot read, through the writer's and reader's own code.
- `server/scripts/horse-memory-replay.ts`: passes the history's speeds; new flag `--betread-long-window` (the window is the `--runtime-settings` file's own).
- Law: `server/src/benchmark/theReplayedBetReadRecordHoldsSpeedAndTheLongLayer.law.test.ts` (5 of 6 cases fail on the old replay).
- Root cause: `docs/horse-root-causes.d/the-replayed-bet-read-record-had-no-speed-and-no-long-layer.md`.

A replay that turns none of these options on decides exactly as before: the pooled rows are unchanged and no layer is loaded without the flag.
