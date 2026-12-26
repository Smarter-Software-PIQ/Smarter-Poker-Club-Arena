---
group: Process Defects Found On The Way
options: [aTournamentBreakKeepsTheHorsesMemory]
kind: process
guards:
  [
    server/src/engine/aTournamentBreakNeverEmptiesAHorsesMemory.law.test.ts,
    server/src/testing/countedWork.test.ts,
  ]
---

### A cost law failed on a busy machine (seat37, 2026-12-25)

- Symptom: the cost case of `aTournamentBreakNeverEmptiesAHorsesMemory.law.test.ts` read a ratio of 1.62 against its limit of 1.25 and failed, then read 0.97 and passed on the same code. The Mac was at a load of 60 to 79. Found by the independent reviewer of the option's evidence.
- Why: the law judged a quotient of two wall times. Each side is about 2 microseconds a call and 45 milliseconds a round, and the two sides run one after the other. When other work takes the core from one side for most of its rounds, the quotient moves by more than the 25% the law allowed. `measureRelativeCost` makes that rarer; with a limit this close to 1 it does not remove it. The real difference between the two paths is one property test.
- Why it matters: this law runs in the shared gates, so a busy machine could block any push, and a rerun that passes teaches everybody to rerun a red law.
- Fix: the verdict no longer reads time. `server/src/testing/countedWork.ts` runs the derivation under V8's precise coverage and counts what it executed: each function by name, each block (a loop counts every turn), and each property read on the request. The law requires that the marked path enters every named guard and lookup exactly as often as the paused satellite path that is live, with one named addition (the mark is asked once), and does no more blocks and no more reads in total. The times are still printed; they judge nothing.
- Proof it still fails on real work, each added to the marked path only and then removed: the provenance check run a second time (another call count), a loop of 200 turns that calls nothing (more blocks), and the whole game state copied by `JSON.stringify` (more reads). All three fail the law.
- Found while proving it: the first version of the counter passed with the loop in place. V8 puts block counters into a function when it compiles it, at its first call, and earlier cases of the file had already called this one, so only calls were counted. Counting now starts before the first case, and the counter refuses to answer for a function that has no block counters (`server/src/testing/countedWork.test.ts` holds that case).
- Not seen by the counts: a native call that reads nothing of the request. The printed time and an option's own grade are where such a cost would show.
- Open: other laws in the suite still judge a quotient of times (`measureRelativeCost`). Most have limits far above 1; none is changed here.
