---
group: Process Defects
options: [observerEntryReadsTheFloorRecordWindowed]
guards: [server/src/engine/horseDecision/observerEntryReadsTheFloorRecordWindowed.law.test.ts]
---

### observerEntryReadsTheFloorRecordWindowed (PLO lead-24 styleB24 from onerecord23's audit, 2026-12-20): the observer entry reads only its own hands

- Symptom: a decision read an opponent's fold-vs-aggression rate, vpip rate and probe tally (and the rest of the readStats family, fast call-down, pairs, flop stab, winner reads) from the deciding Horse's OWN per-worker observer entry: the hands that Horse shared with the opponent in the exact dealt count since the entry was created on that shard, plus at most 64 hydrated own hands. On Dec 17: median 6 hands on the opponent, none for 12.6% of decision-opponent pairs, under 10 for 62.7%, even when the floor as a whole had seen the opponent many times (onerecord23 MAP.md section 3). Two Horses at one table read the same opponent from different records.
- Why and how: the observer entry (independent observer reads, observerReads.ts) was built so that a Horse reads only public evidence it could itself have seen, with no look-ahead; the floor memory (every hand on every worker through the mirror) exists but no decision reads it, because a decision runs inside its entry's sandbox. The first attempt to read the floor (#12717, lifetime sums) failed its grade: lifetime sums go stale and changed the estimator's scale.
- Fix (behind the option): an entry-read floor per worker (`horseDecision/entryReadFloor.ts`) holds each player's recent per-hand deltas of the engine's own observer counters for every completed hand of the floor, and three reads take a recency window of it as of the decision's own time; the window per read family was measured first (`plo-lead16-01BNteGa/styleB24/MEASURE.md`): only fold-vs-aggression, vpip and the probe tally beat today's read on a held-out half; every other entry read is unchanged. Estimators and thresholds unchanged. No identity label; no database read on the decision path; nothing loaded while off.
- Guard: the law above (invariance across 1 / 4 / 8 workers, late boot and restart; counted once; as of the decision; mutants without the mirror or the seed fail).
- Known limits: for people alone the lifetime sum still predicts better than the 24 h window (MEASURE.md); a persisted longer window is the follow-up if the grade passes. Pairs, proven-winner and shown-hand reads were not measured and stay on the entry.
