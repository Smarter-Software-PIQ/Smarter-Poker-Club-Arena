# A Keep-Serving Backup Certifies A Commit The Selector Can Ship (2026-12-10)

## What Was Seen

After the 01:00 CST seal of `a12559230`, main carried one more engine change: `4903f71c2` (#13022, `server/src/engine/HorseMind.ts`). It was prequalified, but its Backup certificate rehearsed rollback against the previous serving build `bc3357af`, so readiness disqualified it with "needs a post-cutover Backup run". The quiet next-election Backup (`Backup after keep-serving 2026-12-10T01`, run 48499387903) was the post-cutover run. It certified `a278290de75c`, main's head, which is a docs commit. Engine release prequalification runs only on server, migration and release-control pushes, so `a278290de75c` has no exact qualification, and `select-daily-engine.py` defers it as "prequalification unavailable". The 04:00 CST cycle had nothing selectable while an engine change was owed.

## Root Cause

`backup-engine.yml` planned a keep-serving or wakeup dispatch (workflow_dispatch with `after_cycle` or `wakeup_reason` and no `sha`) on `GITHUB_SHA`, main's head. A push run already retargets to main's newest server commit, and the post-seal run picks the newest server or release-control commit. The keep-serving run had neither rule.

## The Fix

The new plan step `keep` certifies the newest first-parent commit touching `server/`, `supabase/migrations` or a CONTROL_INPUTS path. That is exactly the set that triggers prequalification. The step plans nothing when that commit is the serving build or behind it. Anything unreadable certifies main's head as before. The plan binds `control_sha` to that commit, the same as a push retarget does. The test `tests/a-keep-serving-backup-certifies-a-shippable-commit.law.test.ts` runs the step on a real git history.

This is a release-control change, so it merges in a post-seal slot.
