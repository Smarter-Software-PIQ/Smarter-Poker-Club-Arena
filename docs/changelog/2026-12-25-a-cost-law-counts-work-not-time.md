# A cost law counts work, not time (2026-12-25)

The cost case of `aTournamentBreakNeverEmptiesAHorsesMemory` judged a ratio of two wall times and could fail on a busy machine (1.62, then 0.97, same code). It now counts the function calls, blocks and property reads of the marked path against the paused satellite path that is live, with the new test helper `server/src/testing/countedWork.ts`; times are printed only. Tests and docs only: no engine code, no option and no switch changes. Root cause: `docs/horse-root-causes.d/a-cost-law-failed-on-a-busy-machine.md`.
