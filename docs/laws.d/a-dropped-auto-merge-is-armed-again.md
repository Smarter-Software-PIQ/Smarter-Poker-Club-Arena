# tests/a-dropped-auto-merge-is-armed-again.law.test.ts

When another merge changes main at the second GitHub is merging an armed pull request, GitHub takes its auto-merge off (`parent_mismatch`) and tells nobody (#14380, #14397 and #14401 at 4:15 AM Chicago on 2026-12-25). It is armed again for the head that was judged; one a person disarmed (`manually_disabled`), pushed to, drafted or holds is left alone; any other reason is only reported; and one that still missed its window is recorded in Production Alerts as `PullRequestMissedItsMergeWindow`.
