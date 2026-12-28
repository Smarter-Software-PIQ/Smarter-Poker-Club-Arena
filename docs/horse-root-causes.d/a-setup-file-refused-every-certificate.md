---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/testing/theSetupFilesLoadInTheCertificateContainer.law.test.ts,
    tests/unit/horseOptionSwitchSnapshotReaders.test.ts,
  ]
---

### A Setup File Refused Every Certificate (shm-store4, 2026-12-28)

- Symptom: the Backup Engine refused `b377d2bbb613` at 8:56 AM with `tournament_freeze_qualification_failed` (run 52309904654). Every later build held the same fault, so no build after `3987c087e33b` could be certified. Live play was not touched: the fault is in the test setup.
- Why and how it got there: `b377d2bbb613` is #14870. It added `server/src/testing/everySnapshotReaderStaysInsideTheLayout.ts` to the setup files of the server suite, which every engine test loads. It read `scripts/ops/horse-option-switch-readers-layout.json` and imported `scripts/ci/run-docs-readers.mjs` when it loaded. The last step of a certificate (`server/standby/qualify-tournament-freeze-fixes.py`) runs a list of engine tests in a container that leaves out `scripts/` and `docs/`. No test loaded there. Reproduced: one test of that list in a tree without those folders passes 11 of 11 on `3987c087e33b` and stops with "no such file" on `b377d2bbb613`.
- Why nothing stopped it: no check before the merge ran the setup files in that layout. The suite, the hosted shards, the author's own runs and two readers all worked in a whole checkout, where the files exist. The certificate is the first place that runs them without, and it runs after the merge.
- Fix: the watch stands down only where the switch snapshot AND all of `scripts/` are absent, as in that container: there is no snapshot to read there. With the snapshot or `scripts/` present, a missing snapshot, list or selection stops the run as before.
- Guard: `theSetupFilesLoadInTheCertificateContainer` lays out what the certificate step really copies (its own `ARCHIVE_PATHS` and exclude lists, read from its file) and runs the step's own test list there, with the suite's own config. The next setup file that needs anything outside `server/` is red before its merge. The three ways of missing a file are tried in `horseOptionSwitchSnapshotReaders.test.ts`.
- Found on the way, in the repair's own checks: server shard 6 was stopped at its 27 minutes with no test failed. The one file that had not finished was `theSwitchReaderStepPassesOnTheUnchangedTree` (#14870): it runs all the readers of the switch snapshot when a change touches the step, needs about 13 minutes on a hosted runner, had no recorded time, and so was started last. It now carries the time of all its readers (1,330 s of test time), so it starts first and its shard is given little else; a law asks for that time.
- Gap (open): the law uses the machine's own Node and packages, not the container's image. The step's database probes are not run by it.
