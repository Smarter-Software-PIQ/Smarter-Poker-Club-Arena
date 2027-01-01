# docs-readers-time-laws-side-by-side (alert 466703)

- Run 53031547255, job 164208943030, commit `2d53b089b`, step "A docs change runs the tests that read it".
- The step ran 69 engine test files in one parallel run. 35 of them are timing tests by the rule in `server/src/testing/timingLaws.ts` (counted by its two measuring patterns).
- `aHoldemTournamentBigBlindCallShareIsReplicated` stopped with: "not settled after 6 blocks (the cap) ... a reading of the machine, not of the code". The same commit passed on a second run.
- The engine shards already run timing tests alone (`SERVER_TIMING_LAWS=alone`, then `apart`). This step never did.

**Time:** the step took 26 minutes. The 35 timing tests used 1,594 s while sharing the machine, the other 34 about 2,700 s. Run apart I estimate 27 to 32 minutes; the job's limit is 40. That is an estimate, not a measurement.

Checked here with one timing test and one ordinary test: each ran once, in its own pass, and an empty half exits 0.
