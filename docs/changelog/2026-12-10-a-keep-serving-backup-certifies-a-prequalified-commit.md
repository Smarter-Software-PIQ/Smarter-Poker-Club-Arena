# A Keep-Serving Backup Certifies A Prequalified Commit (2026-12-10)

## Why It Broke

The 04:00 CST cycle on December 10 kept serving even though #13022, an engine change, was waiting. Two things combined:

- The only prequalified candidate, 4903f71c27c4, was certified by a run that started before the 01:00 CST seal, so its rollback rehearsal named the old engine bc3357af7c9a and the selector deferred it ("serving rollback rehearsal unavailable").
- Stage's keep-serving Backup (run 48499387903) then certified main's head a278290de75c and passed, but that head was a docs-only commit. Engine release prequalification runs only on pushes that touch engine paths, so it had none, and the selector deferred it too ("prequalification unavailable (no exact qualification)").

## What Changed

The Backup plan step: a `workflow_dispatch` with `after_cycle` or `wakeup_reason` and no `sha` now certifies the newest main commit Engine release prequalification ran on for a push, when that commit is an ancestor of the run's commit. A person naming a commit, a manual dispatch and push runs are unchanged; any unreadable answer keeps main's head.

## Prevention

Law: `tests/a-keep-serving-backup-certifies-a-prequalified-commit.law.test.ts` runs the plan step's own block against stubbed GitHub answers.
