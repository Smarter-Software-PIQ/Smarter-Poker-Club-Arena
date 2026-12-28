---
group: Process Defects
kind: process
options: []
guards: [server/src/benchmark/aBrokenReplayNeverEndsAsAResult.law.test.ts]
---

### A broken replay ended as a result (deadbtn found it in the grade jobs, ops29 stopped it there, bbcall3 in the repository's drivers, 2026-12-28)

- Symptom: `audited-node-option-replay.ts` and `horse-memory-replay.ts` wrote their output, printed "done" and left with exit 0 when the numbers meant nothing: every tournament decision refused by the prize step, a recorded context pointing at a block nobody had put in, or decisions that ended in an error.
- Why and how: the drivers counted errors and refusals in a log line and judged nothing. That is how the missing pots stayed unseen (a-replayed-tournament-decision-had-no-pots). Pots made before the seats have their ids are worse to see: every refusal then reads `invalid_input`. A context reference left unresolved was replayed on the captured stage alone under the name `block_missing`.
- The second gap: the two guard scripts stop the replay process once its log says "done" and never read its exit code. An exit code alone would have stopped nothing there.
- Fix, replay only (`ReplayStops.ts`, one rule for both drivers): exit 70 and no "done" line when an arm or a node ended in an error, when a tournament decision reached the prize step without its pots, or when complete recorded contexts got not one answer. A job with a recorded context that is not whole is refused before anything runs. The lines written stay on disk.
- Guard: `server/src/benchmark/aBrokenReplayNeverEndsAsAResult.law.test.ts` runs both real entrypoints on recorded decisions: a sound run ends as before, each fault ends with 70 and without "done".
- Known limit: a very small job whose few tournament decisions live itself did not price is stopped too; the log line names every refusal, so the reader sees which it was. A field the record leaves out at its standard value (nobody sitting out, status complete) cannot be told from a lost one: that is the stored format.
