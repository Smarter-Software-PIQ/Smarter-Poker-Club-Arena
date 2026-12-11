# The grade replay can learn the bet-read record hand by hand

**2026-12-10.** The memory-on real-node replay (`server/scripts/horse-memory-replay.ts`)
fed its bet-read learner one whole UTC day at a time, two days late, so every
replayed decision read a per-player bet record 24-48 h stale. Production learns
every hand at its completion.

New opt-in flag `--betread-hand-asof`: each people-export hand whose settled time
is in `--history` is learned on its own, in settled order, strictly before the
decision, never the decided hand, with its settled time as the hand time. The
meta line says `betReadAsOf: "hand"`. Without the flag the replay is unchanged.

Replay tooling only; no engine decision code changes. Guard:
`server/src/benchmark/aReplayedDecisionNeverSeesItsOwnOrALaterHand.law.test.ts`.
Record: `docs/horse-root-causes.d/replay-betread-learns-whole-days-two-days-late.md`.
