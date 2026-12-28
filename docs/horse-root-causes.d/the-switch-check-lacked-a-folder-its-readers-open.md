---
group: Process Defects Found On The Way
options: [holdemAllInOrFoldIsPricedOnMeasuredRanges]
kind: process
guards:
  [
    tests/unit/horseOptionSwitchSnapshotReaders.test.ts,
    server/src/testing/theSwitchReaderStepPassesOnTheUnchangedTree.law.test.ts,
  ]
---

### The Switch Check Lacked A Folder Its Readers Open (shm-store4, 2026-12-28)

- Symptom: from 2026-12-24 10:11 PM to 2026-12-28 the switch tool refused every switch to `on`, `shadow` or `on_shadow`, for every option, also with nothing changed: `anAllInOrFoldDecisionIsPricedOnMeasuredRanges` failed with "no such file" on `supabase/migrations`. Nothing was switched wrongly: the tool refused, as it must when a reader fails. No switch could be made either. Found by lane worker `raiseon`, confirmed by the lead.
- Why and how it got there: check 13 of the tool (#14269, 2026-12-24 11:25 AM) runs the tests that read the switch snapshot in a scratch folder that held `server/`, `scripts/`, `docs/`, `package.json` and `tsconfig.json`, a list typed into the tool from what the 30 readers of that day opened. Eleven hours later #14035 added a reader that also reads the migrations (it proves the database holds its option off). That read is right. Nothing said that a reader may open only what the tool lays out, and nothing compared the two.
- Why no check saw it for four days: (1) in every suite the reader runs in the whole repository, where the folder exists, so #14035 and every later pull request were green. (2) The tool's own tests run the step on a small made-up repository with one made-up reader; they never ran it on the real tree. (3) The step runs for real only when a person is about to switch. The last switch record before the defect merged at 9:56 PM that evening (#14374), fifteen minutes before it, and no switch was recorded after it. (4) The folder's name reaches the reader through an imported constant, so reading the reader's own text would not have shown it.
- Fix: `supabase/migrations` is laid out, so the reader runs for real. The list is now one file, `scripts/ops/horse-option-switch-readers-layout.json`, from which the tool lays out. No reader is skipped and no failure is ignored. A commit that lacks a path of the list is refused by name (`SNAPSHOT_READERS_NOT_RUN`); before, a missing path was left out in silence and only its reader's failure showed it.
- Guard: (1) `server/src/testing/everySnapshotReaderStaysInsideTheLayout.ts`, part of every server run, watches each file and folder a snapshot reader opens, however the path was built, and fails the reader on its own pull request with the reader and the folder named. Its test is red for a migrations read on the old list and green on the new one. (2) `theSwitchReaderStepPassesOnTheUnchangedTree` runs the whole step for real on the commit under test with nothing changed: it must be green, with every reader run, inside the step's budget. (3) The fixture tests still refuse an option whose switch-on breaks a law.
- Gap (open): the watch sees files opened by the test process. A file opened by a program the test starts, or a package installed only at the repository root, is seen only by guard (2).
- Gap (open): a test that reaches the snapshot without naming or declaring it is still invisible to the tool and to both guards (the open gap of `a-switch-was-written-before-the-tests-that-read-it-ran`).
