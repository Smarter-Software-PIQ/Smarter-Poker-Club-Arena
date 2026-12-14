# The replayed bet-read record restarts with the engine

**2026-12-11.** The option guard's replay of `omahaFacingBetPriorIsPeopleMeasured`
showed 9 "added calls" on decisions where the live Horse, with the option on,
had folded. Proven cause: production's per-player bet record is memory only and
is rebuilt at every engine boot from the last 72 hours of people hands; the
replay's record never restarted and held 20 days. Same option, same code, a
different record: a call on the long record, a fold on the live one.

New opt-in flag `horse-memory-replay.ts --betread-boots <file>` (with
`--betread-hand-asof`): the record restarts at each engine boot from the 72 h
before it. `horse-option-guard-replay.sh` reads the boots from
`engine_lifecycle_logs` (SELECT only) and passes them, and refuses to run when
no boot is at or before `--since`. Without the flag the replay is unchanged.

Same window after the fix: 34 changed decisions, all 34 the live action; the
option priced 231 decisions and the replay's ON arm equals the live action on
231 of 231 (219 of 231 before).

Replay tooling only; no engine decision code changes. Guard:
`server/src/benchmark/aReplayedBetReadRecordRestartsWithTheEngine.law.test.ts`.
Record: `docs/horse-root-causes.d/the-replayed-bet-read-record-never-restarted-with-the-engine.md`.
