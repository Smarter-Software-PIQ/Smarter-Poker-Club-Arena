---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/engine/aDecisionRecordNamesTheTrialStateItRanUnder.law.test.ts,
    server/src/services/aStoredDecisionRecordKeepsEveryEntryField.law.test.ts,
    server/src/services/aStoredDecisionRecordFitsItsRowAndCountsWhatItCut.law.test.ts,
  ]
---

### A Decision Record Did Not Name The Trial State It Ran Under

- Symptom: found on 2026-12-26, before any trial ran, while making the grade jobs safe against the first randomised option trial. A treated hand runs its trial option flipped, decision by decision: a change the screen refuses, or a verdict that cannot be computed, is acted on as switched. What was acted on was kept for the hand only, as one receipt row for a hand the option changed, written after the hand and apart from it, so it can be lost. The stored decision record, the row every replay and grade reads, named no option state. A replay could therefore decide a treated hand with the flipped state only as a whole, and a lost receipt left a treated hand looking like any other.
- Why and how it got there: the decision record (2026-12-13) lists what each accepted decision read and did, and the trial (2026-12-03, a harm check since 2026-12-25) was built beside it with its own receipt, one per hand, because the trial's question is about hands. The worker's reply already carried the receipt of every decision inside a trial to the table engine; the engine kept it for the hand's receipt and did not hand it to the record. Nobody had asked the record that question, because no trial had run.
- Fix: the table engine hands the acted answer's own trial receipt (after a second look, the one that look's rule keeps) to the decision record at the one place a record is kept, and the record stores `tr`: the trial, whether the Horse acted on the flipped decision, and whether the hand was treated. A decision outside a trial stores nothing and its record is byte for byte what it was. The trial id is stored behind a two-character prefix: the row refuses any text value that begins with a rank and a suit, and a bare id can begin "7d". No migration: the row's column is the same list of entries.
- Guard: the law builds the receipts with the engine's own functions and takes them through the kept list, the row and its JSON: flipped and acted on, refused, unread, untreated, and looked at twice. It holds a record outside a trial unchanged, the stored text clear of the row's no-card rule for every id, and the engine's call site handing the receipt over. The entry-field law holds the new field through the row, the spill and both call sites.
- Found by the hosted run on the first version of this change: the law that pins the row's byte count against the database had no count for the new field. The largest entry now carries the engine's own receipt of a flipped decision, and every figure was read again whole from the production database by a select over the literal: 48 bytes for the field, 56 with its key, 56,644 for the largest entry the functions can build, inside the row's 65,536. A hand inside a trial keeps 15 of the largest possible cash decisions where 16 fit without the field, and the rest are counted, never lost; an ordinary hand of 37 keeps every one. The law now fails by name on a declared field that has no pinned count.
- Gap (open): the replay does not read the field yet. It is read by `honour` once the replay's trial list and this field are both on main; until then a grade excludes treated hands.
- Gap (open): the field is stored only while a trial runs, so the production read-back of a record field cannot see it before the first trial starts. The first hour of that trial is its read-back.
