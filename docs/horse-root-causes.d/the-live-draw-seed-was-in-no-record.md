---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/benchmark/theLiveDrawSeedIsInTheRecord.law.test.ts,
    server/src/services/aStoredDecisionRecordFitsItsRowAndCountsWhatItCut.law.test.ts,
    server/src/services/aStoredDecisionRecordKeepsEveryEntryField.law.test.ts,
  ]
---

### The live draw seed was in no record, so the guard could compare rates and never one decision (found and hardened 2026-12-25 by PLO lead-26 worker replay35)

- Symptom: the guard's self-check could say that a game's replay differs from live by +2.8% of decisions (PLO4 cash, n 5,338) and could not say WHICH decisions. Its statistic is a rate (seed-v-seed agreement minus live-v-seed agreement): it needs thousands of decisions per cell, a tournament cell of 300 decisions cannot fail it at +3%, and every input hunt of Dec 21-25 worked from splits of that rate.
- Cause: the decision worker restores its random stream to one unsigned 32-bit value before every decision (`workerRuntime` `rngBefore`: a hash of the request's sampling key) and every roll and Monte Carlo sample of the decision reads that stream. The reply carried the value (`FAST_RESULT.rngBefore`); the stored record did not. The replay drew seeds of its own (1, 7, 42).
- Fix (record only): the worker hands the value to the record it builds after the decision is final (`buildHorseDecisionRecordCore` scope `rngSeed`; the second look hands the fast look's value, which it ran on), and the entry keeps it as `rs` (an integer 1 to 2^32-1; anything else is dropped). It is no decision input: it is already a function of the decision's own request, nothing reads the record to decide, and the flag-off check is 0 differences. The guard's pull and job keep the field, and the replay decides a node whose record carries `rs` once more with the stream restored to that value, exactly as the worker starts a decision, printed apart as `exact` (never one of the replay's own seeds: their counts, receipts and carried plans are byte for byte what they were). The self-check compares such a node exactly (0 when `exact` is the live action, 1 when not) under the same bar, and prints how many decisions were compared that way.
- Row size: `rs` adds at most 18 bytes to an entry. The largest entry the record functions build prints to 4,078 bytes (4,060 before), read on the production database on 2026-12-25 (`octet_length(x::jsonb::text)`; `rs` 10, `el` 3, `ov` 83); 16 such entries still fit the 65,536-byte row and the 17th is counted by the cut marker.
- What is proven: through the real worker runtime the record's `rs` is the reply's `rngBefore` and is the stream's state at the moment the brain is entered (nothing draws in between); the replay's extra decision is entered on exactly that value. What is NOT proven until records carrying `rs` exist: how many live decisions the replay then reproduces exactly. That number is the first exact measure of the replay's remaining input gaps; a second look that changed the action, a governor scale under 1 (`gs`) and a table fallback (`fb`) are decisions the fast replay is not expected to reproduce and are already marked in the record.
- HARDENING: `theLiveDrawSeedIsInTheRecord.law.test.ts` (fails A, C and D on the old code); the two stored-row laws carry the field (a field added to the entry and not to the row list does not compile).
- After release (owed by the lead, read-only): `node scripts/ops/horse-decision-record-readback.mjs --since <boot>` must PASS and report `rs` on every decision but the table fallbacks (`select count(*) filter (where e ? 'rs'), count(*) filter (where e->>'r' = 'no_worker_record'), count(*) from ca_horse_decision_records r, jsonb_array_elements(r.decisions) e where r.played_at >= '<boot>' and e ? 'o'`: the first two add up to the third); then a guard run since that boot prints its LIVE DRAW line.
