---
group: Process Defects Found On The Way
options:
  [
    holdemTournamentColdCallPricesThePlayersBehind,
    holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls,
  ]
kind: process
guards:
  [
    server/src/engine/aHoldemTournamentAllInCallPairHasOneOwnerPerSeed.law.test.ts,
    server/src/testing/optionPairPerSeed.ts,
  ]
---

### A Pair Of Options Was Judged On Three Seeds With One Seed's Owner (succ27, 2026-12-24)

- Symptom: the one grade of `holdemTournamentColdCallPricesThePlayersBehind` (lane `coldcall24`, window 2026-12-23 Chicago, graded 2026-12-24 12:34 AM) passed every value bar (removed calls -0.855 +/- 0.122 bb, n 1,178; kept calls +1.464 +/- 0.095, n 3,381) and was recorded Evidence NOT MET on one line: "B11 THE PAIR: 6 violations" of 54,461 replayed decisions, the bar that says both options on must equal `holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls` alone where that option prices the decision and this option alone elsewhere.
- What the six are: each is a decision the option-off code DRAWS. The first-caller table (`HorseLogic`, NASH CALL VS JAM, `fastRandom() < nashCall`) answered call on one or two of the seeds 1, 7, 42 and fold on the rest (five of the six), or an older priced step raised on two seeds and folded on one (the sixth). The prize price only prices an answer that is not already a fold, so it priced the decision on the seeds that drew the call and not on the seed that drew the fold. In all six the fold was drawn on seed 42.
- Why and how it got there: the lane replay driver (`coldcall24/job/replay.mts`, a copy handed down through six jobs) runs the three seeds in one call, stores the answers as a tally over the seeds, and stores each option's note once, as left by the LAST seed. The grader (`coldcall24/job/grade.py`, the B11 line) took "the prize price prices this decision" from that one note and compared the three-seed tallies of the arms. On a drawn decision whose last seed drew the fold the note says "not priced", so the grader demanded both = this option alone, while on the other seeds the prize price did price it and both = the prize price alone, as the order says. The hand-off in the engine (`coldCallGivesWay`: `owned`) was right. Replayed one seed at a time on the same decisions (same driver, same memory, same switch rows): 0 of the 18 seed runs break the order; over the whole graded set one seed at a time the count is in the lane log (`succ27/LOG.md`).
- Why nothing caught it before the grade: the option's own law (B11 in `aHoldemTournamentColdCallPricesThePlayersBehind.law.test.ts`) reads the owner from the state and runs one seed at a time, so it was right and green; the grader's own B11 line had no test, and the lane log holds no B11 count from any development run before the one grade, so its reading met a decision the table draws both ways for the first time inside the grade.
- Fix: the pair is read one seed at a time everywhere it is judged. `server/src/testing/optionPairPerSeed.ts` (`pairViolationsPerSeed`) is the one reading: per seed, both on must equal the first option alone where the first option's own note of THAT seed says it priced, else the other option alone; a seed given twice is refused. The successor grade's driver records, for every arm, one row per seed (answer and both options' notes of that seed) and its B11 counts seeds, not tallies (lane `succ27/a`). No engine source changes: with either option alone, with both, and with neither, every decision is what it was.
- Guard: `server/src/engine/aHoldemTournamentAllInCallPairHasOneOwnerPerSeed.law.test.ts`. (1) The six graded decisions, one row per seed as replayed (answers and the priced flag only; no card): the retired reading (tally plus the last seed's note) calls all six broken, the per-seed reading none. (2) Every recorded real No Limit Hold'em tournament decision of `scripts/ops/horse-flag-off-real-nodes` (1,666) and 75 built first calls, seeds 1, 7, 42, arms this option / the prize price / both, through `HorseLogic.decide`: 0 seeds where both on is not its owner; it must find seeds the prize price priced, folds of this option, and calls it stood aside for, so it cannot pass empty. (3) It bites: with the hand-off taken out (this option's fold kept where the prize price owns) the same read reports broken seeds.
- Gap (open): the other lane graders that read a note next to a multi-seed tally (copies of the same driver: shortcalls24, shortfix24, reshove20-22) were not re-read here; any bar of theirs that joins one note to a tally over seeds has the same fault on drawn decisions.
- Gap (open): the first-caller table's call is still a seeded draw with the option-off code (the deterministic options that remove the draw are their own switches); this record does not change that.
